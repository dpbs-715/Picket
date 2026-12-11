//! Offline shell pipelines on explicit text-file copies. No live checkout is mounted.

use crate::command_output::{CommandOutput, capture_isolated_session_output};
use std::{ffi::OsString, fs, path::Path, process::Stdio, time::Duration};
use tokio::process::Command;

const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";
const POLICY: &str = include_str!("policy.sb");
const SHELL_TIMEOUT: Duration = Duration::from_secs(12);
pub(super) const SHELL_OUTPUT_LIMIT: u64 = 64 * 1024;

pub(super) fn available() -> bool {
    Path::new(SANDBOX_EXEC).is_file() && Path::new("/bin/bash").is_file()
}

fn parameter(name: &str, path: &Path) -> OsString {
    let mut definition = OsString::from(format!("{name}="));
    definition.push(path.as_os_str());
    definition
}

pub(super) async fn execute(
    script: &str,
    stdin: Option<&str>,
    files: &[(String, String)],
) -> Result<CommandOutput, String> {
    let temp = tempfile::Builder::new()
        .prefix("picket-shell-")
        .tempdir()
        .map_err(|error| format!("Cannot prepare isolated shell: {error}"))?;
    let root = temp
        .path()
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let project_copy = root.join("project");
    let scratch = root.join("scratch");
    fs::create_dir(&project_copy).map_err(|error| error.to_string())?;
    fs::create_dir(&scratch).map_err(|error| error.to_string())?;
    for (relative, text) in files {
        let destination = project_copy.join(relative);
        fs::create_dir_all(
            destination
                .parent()
                .expect("validated project-relative file"),
        )
        .map_err(|error| format!("Cannot prepare shell input `{relative}`: {error}"))?;
        fs::write(destination, text)
            .map_err(|error| format!("Cannot copy shell input `{relative}`: {error}"))?;
    }

    let mut command = Command::new(SANDBOX_EXEC);
    command
        .env_clear()
        .env("HOME", &scratch)
        .env("TMPDIR", &scratch)
        .env("PATH", "/usr/bin:/bin")
        .env("LC_ALL", "C")
        .current_dir(&project_copy)
        .arg("-D")
        .arg(parameter("PROJECT_COPY", &project_copy))
        .arg("-D")
        .arg(parameter("SCRATCH", &scratch))
        .args([
            "-p",
            POLICY,
            "/bin/bash",
            "--noprofile",
            "--norc",
            "-o",
            "pipefail",
            "-c",
            script,
        ])
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Never retry with /bin/bash outside the system sandbox. Holding `temp` here
    // also keeps the private inputs alive only for this execution.
    capture_isolated_session_output(
        command,
        stdin.map(str::as_bytes),
        SHELL_OUTPUT_LIMIT + 1,
        SHELL_TIMEOUT,
    )
    .await
    .map_err(|error| format!("Isolated shell failed: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn runs_a_pipeline_and_blocks_access_to_live_files_and_network() {
        use std::{net::TcpListener, process::Command as StdCommand};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        // Ensure this OS/Bash can open the test listener without the sandbox;
        // a missing executable or unsupported Bash feature is not isolation.
        let connect = format!("exec 6<>/dev/tcp/127.0.0.1/{port}");
        assert!(
            StdCommand::new("/bin/bash")
                .args(["--noprofile", "--norc", "-c", &connect])
                .status()
                .unwrap()
                .success()
        );
        let (control, _) = listener.accept().unwrap();
        drop(control);
        listener.set_nonblocking(true).unwrap();
        let outside = tempfile::NamedTempFile::new().unwrap();
        fs::write(outside.path(), "untouched").unwrap();
        let script = format!(
            r#"
            IFS= read -r outside
            grep failed results.txt | wc -l > "$TMPDIR/count" || exit 10
            cat "$TMPDIR/count" || exit 11
            if cat "$outside" >/dev/null 2>&1; then exit 12; fi
            if {{ printf changed > "$outside"; }} 2>/dev/null; then exit 13; fi
            if {{ printf changed > results.txt; }} 2>/dev/null; then exit 14; fi
            if ( {connect} ) 2>/dev/null; then exit 15; fi
        "#
        );
        let input = format!("{}\n", outside.path().display());
        let output = execute(
            &script,
            Some(&input),
            &[("results.txt".into(), "passed\nfailed\n".into())],
        )
        .await
        .unwrap();
        assert!(
            output.status.success(),
            "{}: {:?}",
            output.status,
            output.stderr
        );
        assert_eq!(String::from_utf8_lossy(&output.stdout.unwrap()).trim(), "1");
        assert_eq!(fs::read_to_string(outside.path()).unwrap(), "untouched");
        assert_eq!(
            listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }

    #[tokio::test]
    async fn closes_the_shell_session_even_if_a_background_command_redirects_output() {
        let output = execute(
            "sleep 8 </dev/null >/dev/null 2>&1 & printf '%s\\n' \"$!\"",
            None,
            &[],
        )
        .await
        .unwrap();
        assert!(output.status.success(), "{:?}", output.stderr);
        let pid: libc::pid_t = String::from_utf8(output.stdout.unwrap())
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        for _ in 0..50 {
            if unsafe { libc::kill(pid, 0) } < 0
                && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
            {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("Isolated shell left a background process alive");
    }
}
