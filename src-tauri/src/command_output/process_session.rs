//! A short-lived macOS command gets its own session, not the app's process group.

use std::io;
use tokio::process::Command;

pub(super) fn configure(command: &mut Command) {
    // These are async-signal-safe syscalls; the closure runs after fork, before exec.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() < 0 {
                return Err(io::Error::last_os_error());
            }
            cap_resource(libc::RLIMIT_CPU, 10)?;
            cap_resource(libc::RLIMIT_FSIZE, 8 * 1024 * 1024)?;
            cap_resource(libc::RLIMIT_CORE, 0)
        });
    }
}

fn cap_resource(resource: libc::c_int, maximum: libc::rlim_t) -> io::Result<()> {
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    if unsafe { libc::getrlimit(resource, &mut limit) } < 0 {
        return Err(io::Error::last_os_error());
    }
    limit.rlim_max = limit.rlim_max.min(maximum);
    limit.rlim_cur = limit.rlim_cur.min(limit.rlim_max);
    if unsafe { libc::setrlimit(resource, &limit) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) struct ProcessSession(libc::pid_t);

impl ProcessSession {
    pub(super) fn new(pid: u32) -> Self {
        Self(pid as libc::pid_t)
    }
}

impl Drop for ProcessSession {
    fn drop(&mut self) {
        // Stop the original group first. Shell job control can create separate
        // groups in the same session, so enumerate the remaining session members.
        unsafe { libc::kill(-self.0, libc::SIGKILL) };
        let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
        if count <= 0 {
            return;
        }
        let mut pids = vec![0 as libc::pid_t; count as usize + 64];
        let bytes = (pids.len() * std::mem::size_of::<libc::pid_t>()) as libc::c_int;
        let count = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
        for pid in pids.into_iter().take(count.max(0) as usize) {
            if pid > 0 && unsafe { libc::getsid(pid) } == self.0 {
                unsafe { libc::kill(pid, libc::SIGKILL) };
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::command_output::capture_isolated_session_output;
    use std::{fs, process::Stdio, time::Duration};
    use tokio::{
        process::Command,
        time::{sleep, timeout},
    };

    #[tokio::test]
    async fn cancelling_capture_also_stops_jobs_in_other_process_groups() {
        let temp = tempfile::tempdir().unwrap();
        let pid_file = temp.path().join("child-pid");
        let mut command = Command::new("/bin/bash");
        command
            .current_dir(temp.path())
            .env_clear()
            .args([
                "--noprofile",
                "--norc",
                "-c",
                "set -m; /bin/sleep 8 & echo $! > child-pid; wait",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let task = tokio::spawn(capture_isolated_session_output(
            command,
            None,
            4096,
            Duration::from_secs(8),
        ));
        let pid: libc::pid_t = timeout(Duration::from_secs(3), async {
            loop {
                if let Ok(text) = fs::read_to_string(&pid_file)
                    && let Ok(pid) = text.trim().parse()
                {
                    break pid;
                }
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("test command did not start its background job");
        task.abort();
        assert!(task.await.err().unwrap().is_cancelled());
        timeout(Duration::from_secs(2), async {
            loop {
                if unsafe { libc::kill(pid, 0) } < 0
                    && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
                {
                    break;
                }
                sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("cancelled session left a background job running");
    }
}
