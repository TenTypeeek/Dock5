//! Windows leaves a program's children running when it ends, even if it crashes or
//! an installer closes it. A left-over game server keeps its ports and database
//! files open, so the next start fails. Processes put in a job end with it.

use std::os::windows::io::AsRawHandle;
use std::process::Child;
use std::sync::OnceLock;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

struct Job(HANDLE);

// A job handle may be used from any thread.
unsafe impl Send for Job {}
unsafe impl Sync for Job {}

impl Job {
    fn new() -> Option<Job> {
        // SAFETY: plain Win32 calls; the structure is zeroed, which is valid for it,
        // and its size is passed along with it.
        unsafe {
            let job = Job(CreateJobObjectW(std::ptr::null(), std::ptr::null()));
            if job.0.is_null() {
                return None;
            }
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let size = std::mem::size_of_val(&limits) as u32;
            let set = SetInformationJobObject(job.0, JobObjectExtendedLimitInformation, (&raw const limits).cast(), size);
            (set != 0).then_some(job)
        }
    }

    fn add(&self, child: &Child) {
        // SAFETY: both handles are open for the length of the call.
        unsafe { AssignProcessToJobObject(self.0, child.as_raw_handle()) };
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        // SAFETY: the handle is ours and closed only here.
        unsafe { CloseHandle(self.0) };
    }
}

/// Ends `child`, and whatever it starts, when Dock5 itself ends.
pub fn end_with_dock5(child: &Child) {
    // Kept open for as long as Dock5 runs; Windows closes it when the process ends.
    static JOB: OnceLock<Option<Job>> = OnceLock::new();
    if let Some(job) = JOB.get_or_init(Job::new) {
        job.add(child);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::time::{Duration, Instant};

    #[test]
    fn closing_the_job_ends_what_is_in_it() {
        let job = Job::new().expect("no job");
        let mut child = Command::new("ping").args(["-n", "30", "127.0.0.1"]).stdout(std::process::Stdio::null()).spawn().unwrap();
        job.add(&child);
        assert!(child.try_wait().unwrap().is_none());
        drop(job);
        let started = Instant::now();
        while child.try_wait().unwrap().is_none() {
            assert!(started.elapsed() < Duration::from_secs(5), "it kept running");
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}
