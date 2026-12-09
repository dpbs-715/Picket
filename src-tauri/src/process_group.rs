//! Process-group lifecycle primitives for managed local subprocesses.

#[cfg(unix)]
unsafe extern "C" {
    fn kill(pid: i32, sig: i32) -> i32;
}

#[cfg(unix)]
pub(crate) const SIGTERM: i32 = 15;
#[cfg(unix)]
pub(crate) const SIGKILL: i32 = 9;
#[cfg(unix)]
const EPERM: i32 = 1;

/// The group must have been created with `process_group(0)` for our child.
#[cfg(unix)]
pub(crate) fn signal_process_group(pgid: u32, sig: i32) {
    if let Ok(raw) = i32::try_from(pgid)
        && raw > 0
    {
        // SAFETY: Negating the positive PID targets the owned child's process group.
        unsafe { kill(-raw, sig) };
    }
}

#[cfg(not(unix))]
pub(crate) fn signal_process_group(_pgid: u32, _sig: i32) {}

/// Call only before the direct child has been reaped.
#[cfg(unix)]
pub(crate) fn signal_pid_direct(pid: u32, sig: i32) {
    if let Ok(raw) = i32::try_from(pid)
        && raw > 0
    {
        // SAFETY: The caller guarantees that the PID belongs to its unreaped child.
        unsafe { kill(raw, sig) };
    }
}

#[cfg(not(unix))]
pub(crate) fn signal_pid_direct(_pid: u32, _sig: i32) {}

#[cfg(unix)]
pub(crate) fn is_process_group_alive(pgid: u32) -> bool {
    let Ok(raw) = i32::try_from(pgid) else {
        return false;
    };
    if raw <= 0 {
        return false;
    }
    // SAFETY: Signal 0 checks for the group without delivering a signal.
    let rc = unsafe { kill(-raw, 0) };
    rc == 0 || std::io::Error::last_os_error().raw_os_error() == Some(EPERM)
}

#[cfg(not(unix))]
pub(crate) fn is_process_group_alive(_pgid: u32) -> bool {
    false
}

pub(crate) fn terminate_process_group_hard(pgid: u32) {
    #[cfg(unix)]
    signal_process_group(pgid, SIGKILL);
    #[cfg(not(unix))]
    let _ = pgid;
}

/// Kills an owned group if its async task is aborted or times out.
pub(crate) struct ProcessGroupKillGuard(Option<u32>);

impl ProcessGroupKillGuard {
    pub(crate) fn new(pgid: Option<u32>) -> Self {
        Self(pgid)
    }

    pub(crate) fn kill(&mut self) {
        if let Some(pgid) = self.0.take() {
            terminate_process_group_hard(pgid);
        }
    }

    pub(crate) fn disarm(&mut self) {
        self.0 = None;
    }
}

impl Drop for ProcessGroupKillGuard {
    fn drop(&mut self) {
        self.kill();
    }
}
