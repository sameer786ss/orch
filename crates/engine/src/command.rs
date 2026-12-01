use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

pub const OUTPUT_RING_BYTES: usize = 100 * 1024;
const TASK_MAX_AGE: Duration = Duration::from_secs(3600);
const MAX_RETAINED_COMPLETED_TASKS: usize = 32;
const MAX_RETAINED_COMPLETED_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandStatus {
    Running,
    Completed,
    Failed,
    Cancelled,
    TimedOut,
}

impl std::fmt::Display for CommandStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
            Self::TimedOut => "timed_out",
        })
    }
}

#[derive(Debug, Clone)]
pub struct CommandResult {
    pub status: CommandStatus,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub background_task_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CommandTaskStatus {
    pub task_id: String,
    pub command: String,
    pub status: CommandStatus,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub elapsed_secs: u64,
}

#[derive(Default)]
pub struct RingBuffer {
    data: VecDeque<u8>,
}

impl RingBuffer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn byte_len(&self) -> usize {
        self.data.len()
    }

    pub fn push(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        if bytes.len() >= OUTPUT_RING_BYTES {
            self.data.clear();
            let slice = &bytes[bytes.len() - OUTPUT_RING_BYTES..];
            self.data.reserve_exact(slice.len().saturating_sub(self.data.capacity()));
            self.data.extend(slice.iter().copied());
            return;
        }
        let excess = self.data.len().saturating_add(bytes.len()).saturating_sub(OUTPUT_RING_BYTES);
        if excess > 0 {
            self.data.drain(..excess);
        }
        self.data.extend(bytes.iter().copied());
    }

    pub fn as_string(&self) -> String {
        if self.data.is_empty() {
            return String::new();
        }
        let (first, second) = self.data.as_slices();
        let mut bytes = Vec::with_capacity(first.len() + second.len());
        bytes.extend_from_slice(first);
        bytes.extend_from_slice(second);
        let mut start = 0;
        while start < bytes.len() && (bytes[start] & 0b1100_0000) == 0b1000_0000 {
            start += 1;
        }
        String::from_utf8_lossy(&bytes[start..]).into_owned()
    }

    pub fn tail(&self, max_lines: usize, max_bytes: usize) -> String {
        let len = self.data.len();
        if len == 0 || max_lines == 0 || max_bytes == 0 {
            return String::new();
        }
        let byte_floor = len.saturating_sub(max_bytes);
        let mut start = len;
        let mut newlines = 0usize;
        let mut idx = len;
        if idx > byte_floor && self.data[idx - 1] == b'\n' {
            idx -= 1;
        }
        while idx > byte_floor {
            idx -= 1;
            if self.data[idx] == b'\n' {
                newlines += 1;
                if newlines >= max_lines {
                    start = idx + 1;
                    break;
                }
            }
            start = idx;
        }
        if start < byte_floor {
            start = byte_floor;
        }
        while start < len && (self.data[start] & 0b1100_0000) == 0b1000_0000 {
            start += 1;
        }
        let mut out = Vec::with_capacity(len - start);
        let (first, second) = self.data.as_slices();
        if start < first.len() {
            out.extend_from_slice(&first[start..]);
            out.extend_from_slice(second);
        } else {
            out.extend_from_slice(&second[start - first.len()..]);
        }
        String::from_utf8_lossy(&out).into_owned()
    }
}

struct ManagedTask {
    task_id: String,
    run_id: String,
    background: bool,
    command: String,
    status: CommandStatus,
    exit_code: Option<i32>,
    stdout: RingBuffer,
    stderr: RingBuffer,
    started_at: Instant,
    finished_at: Option<Instant>,
    cancel_token: CancellationToken,
}

impl ManagedTask {
    fn request_kill(&mut self) -> bool {
        if self.status != CommandStatus::Running {
            return false;
        }
        self.cancel_token.cancel();
        true
    }

    fn retained_bytes(&self) -> usize {
        self.stdout.byte_len() + self.stderr.byte_len()
    }
}

#[derive(Clone)]
pub struct CommandTaskHandle {
    inner: Arc<Mutex<ManagedTask>>,
}

impl CommandTaskHandle {
    pub fn push_stdout(&self, bytes: &[u8]) {
        self.inner.lock().stdout.push(bytes);
    }

    pub fn push_stderr(&self, bytes: &[u8]) {
        self.inner.lock().stderr.push(bytes);
    }

    pub fn is_running(&self) -> bool {
        self.inner.lock().status == CommandStatus::Running
    }

    pub fn set_completed(&self, code: i32) {
        let mut g = self.inner.lock();
        g.exit_code = Some(code);
        g.status = if code == 0 { CommandStatus::Completed } else { CommandStatus::Failed };
        g.finished_at = Some(Instant::now());
    }

    pub fn set_finished_default(&self) {
        let mut g = self.inner.lock();
        if g.status == CommandStatus::Running {
            g.status = CommandStatus::Completed;
            g.exit_code.get_or_insert(0);
            g.finished_at = Some(Instant::now());
        }
    }

    pub fn set_cancelled(&self) {
        let mut g = self.inner.lock();
        g.status = CommandStatus::Cancelled;
        g.finished_at = Some(Instant::now());
    }

    pub fn set_timed_out(&self, message: &str) {
        let mut g = self.inner.lock();
        g.status = CommandStatus::TimedOut;
        g.stderr.push(message.as_bytes());
        g.finished_at = Some(Instant::now());
    }

    pub fn set_failed(&self, message: &str) {
        let mut g = self.inner.lock();
        g.status = CommandStatus::Failed;
        g.stderr.push(message.as_bytes());
        g.finished_at = Some(Instant::now());
    }

    pub fn set_failed_if_running(&self, message: &str) {
        let mut g = self.inner.lock();
        if g.status == CommandStatus::Running {
            g.status = CommandStatus::Failed;
            g.stderr.push(message.as_bytes());
            g.finished_at = Some(Instant::now());
        }
    }
}

#[derive(Clone, Default)]
pub struct CommandRegistry {
    tasks: Arc<Mutex<HashMap<String, Arc<Mutex<ManagedTask>>>>>,
}

impl CommandRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(
        &self,
        command: &str,
        run_id: &str,
        background: bool,
    ) -> (String, CommandTaskHandle, Arc<Notify>, CancellationToken) {
        self.prune_old_tasks();
        let task_id = format!("task-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
        let done = Arc::new(Notify::new());
        let cancel_token = CancellationToken::new();
        let inner = Arc::new(Mutex::new(ManagedTask {
            task_id: task_id.clone(),
            run_id: run_id.to_string(),
            background,
            command: command.to_string(),
            status: CommandStatus::Running,
            exit_code: None,
            stdout: RingBuffer::new(),
            stderr: RingBuffer::new(),
            started_at: Instant::now(),
            finished_at: None,
            cancel_token: cancel_token.clone(),
        }));
        self.tasks.lock().insert(task_id.clone(), inner.clone());
        (task_id, CommandTaskHandle { inner }, done, cancel_token)
    }

    pub fn mark_background(&self, task_id: &str) {
        if let Some(task) = self.tasks.lock().get(task_id).cloned() {
            task.lock().background = true;
        }
    }

    pub fn get_status(&self, task_id: &str) -> Option<CommandTaskStatus> {
        let task = self.tasks.lock().get(task_id).cloned()?;
        let g = task.lock();
        Some(CommandTaskStatus {
            task_id: g.task_id.clone(),
            command: g.command.clone(),
            status: g.status,
            exit_code: g.exit_code,
            stdout: g.stdout.as_string(),
            stderr: g.stderr.as_string(),
            elapsed_secs: g.started_at.elapsed().as_secs(),
        })
    }

    pub fn get_tail(&self, task_id: &str, max_lines: usize, max_bytes: usize) -> Option<CommandTaskStatus> {
        let task = self.tasks.lock().get(task_id).cloned()?;
        let g = task.lock();
        Some(CommandTaskStatus {
            task_id: g.task_id.clone(),
            command: g.command.clone(),
            status: g.status,
            exit_code: g.exit_code,
            stdout: g.stdout.tail(max_lines, max_bytes),
            stderr: g.stderr.tail(max_lines, max_bytes),
            elapsed_secs: g.started_at.elapsed().as_secs(),
        })
    }

    pub fn kill_task(&self, task_id: &str) -> bool {
        self.tasks.lock().get(task_id).cloned().is_some_and(|t| t.lock().request_kill())
    }

    pub fn kill_for_run(&self, run_id: &str) {
        self.kill_matching(|t| t.run_id == run_id);
    }

    pub fn kill_foreground_for_run(&self, run_id: &str) {
        self.kill_matching(|t| t.run_id == run_id && !t.background);
    }

    pub fn kill_all(&self) {
        self.kill_matching(|_| true);
    }

    fn kill_matching(&self, predicate: impl Fn(&ManagedTask) -> bool) {
        for task in self.tasks.lock().values().cloned().collect::<Vec<_>>() {
            let mut g = task.lock();
            if predicate(&g) {
                g.request_kill();
            }
        }
    }

    pub fn prune_old_tasks(&self) {
        let mut guard = self.tasks.lock();
        let now = Instant::now();
        guard.retain(|_, task| {
            let g = task.lock();
            g.status == CommandStatus::Running
                || now.saturating_duration_since(g.finished_at.unwrap_or(g.started_at)) < TASK_MAX_AGE
        });
        let mut completed: Vec<(String, Instant, usize)> = guard
            .iter()
            .filter_map(|(id, task)| {
                let g = task.lock();
                (g.status != CommandStatus::Running)
                    .then(|| (id.clone(), g.finished_at.unwrap_or(g.started_at), g.retained_bytes()))
            })
            .collect();
        let mut total_bytes: usize = completed.iter().map(|(_, _, b)| *b).sum();
        if completed.len() > MAX_RETAINED_COMPLETED_TASKS || total_bytes > MAX_RETAINED_COMPLETED_BYTES {
            completed.sort_by_key(|(_, ts, _)| *ts);
            let mut remaining = completed.len();
            for (id, _, bytes) in completed {
                if remaining <= MAX_RETAINED_COMPLETED_TASKS && total_bytes <= MAX_RETAINED_COMPLETED_BYTES {
                    break;
                }
                guard.remove(&id);
                remaining = remaining.saturating_sub(1);
                total_bytes = total_bytes.saturating_sub(bytes);
            }
        }
    }
}
