use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use orch_protocol::SKIP_DIRS;

const EXTRA_IGNORED: &[&str] = &[
    ".pnpm-store",
    "out",
    ".nuxt",
    ".cache",
    ".parcel-cache",
    ".vite",
    "coverage",
    "vendor",
    "Pods",
    "DerivedData",
    ".idea",
];

fn is_ignored_rel_path(rel: &str) -> bool {
    let mut count = 0usize;
    for seg in rel.split('/') {
        count += 1;
        if count > 6 {
            return true;
        }
        if SKIP_DIRS.contains(&seg) || EXTRA_IGNORED.contains(&seg) {
            return true;
        }
    }
    false
}

struct WatcherEntry {
    ref_count: usize,
    user_refs: HashMap<String, usize>,
    _watcher: RecommendedWatcher,
    _pending: Arc<Mutex<HashSet<String>>>,
    flush_task: Arc<Mutex<Option<tokio::task::JoinHandle<()>>>>,
}

pub type FilesChangedEmitFn = Arc<dyn Fn(&str, &str, Vec<String>) + Send + Sync>;

#[derive(Clone)]
pub struct WorkspaceWatcherHub {
    watchers: Arc<Mutex<HashMap<String, WatcherEntry>>>,
    emit: FilesChangedEmitFn,
}

impl std::fmt::Debug for WorkspaceWatcherHub {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WorkspaceWatcherHub").finish_non_exhaustive()
    }
}

impl WorkspaceWatcherHub {
    #[must_use]
    pub fn new(emit: FilesChangedEmitFn) -> Self {
        Self {
            watchers: Arc::new(Mutex::new(HashMap::new())),
            emit,
        }
    }

    pub fn acquire(&self, user_id: &str, workspace_uri: &str, root_dir: &Path) -> WatcherGuard {
        let key = workspace_uri.trim().to_string();
        if key.is_empty() || !root_dir.exists() {
            return WatcherGuard::noop();
        }

        let mut guard = match self.watchers.lock() {
            Ok(g) => g,
            Err(_) => return WatcherGuard::noop(),
        };

        if let Some(entry) = guard.get_mut(&key) {
            entry.ref_count += 1;
            *entry.user_refs.entry(user_id.to_string()).or_insert(0) += 1;
            return WatcherGuard {
                hub: Some(self.clone()),
                user_id: user_id.to_string(),
                workspace_uri: key,
                released: false,
            };
        }

        let pending = Arc::new(Mutex::new(HashSet::new()));
        let flush_task: Arc<Mutex<Option<tokio::task::JoinHandle<()>>>> = Arc::new(Mutex::new(None));

        let root_buf = root_dir.to_path_buf();
        let pending_cb = Arc::clone(&pending);
        let flush_cb = Arc::clone(&flush_task);
        let watchers_cb = Arc::clone(&self.watchers);
        let emit_cb = Arc::clone(&self.emit);
        let key_cb = key.clone();
        let handle = tokio::runtime::Handle::try_current().ok();

        let watcher_res = notify::recommended_watcher(move |res: notify::Result<Event>| {
            let Ok(ev) = res else { return };
            let mut added = false;
            if let Ok(mut p) = pending_cb.lock() {
                for path in ev.paths {
                    let Ok(rel_os) = path.strip_prefix(&root_buf) else {
                        continue;
                    };
                    let rel = rel_os.to_string_lossy().replace('\\', "/");
                    let rel = rel.trim_start_matches("./");
                    if rel.is_empty() || is_ignored_rel_path(rel) {
                        continue;
                    }
                    if p.len() < 64 {
                        p.insert(rel.to_string());
                        added = true;
                    }
                }
            }
            if !added {
                return;
            }
            if let Some(rt) = &handle
                && let Ok(mut task_slot) = flush_cb.lock()
            {
                if let Some(prev) = task_slot.take() {
                    prev.abort();
                }
                let pending_inner = Arc::clone(&pending_cb);
                let watchers_inner = Arc::clone(&watchers_cb);
                let emit_inner = Arc::clone(&emit_cb);
                let key_inner = key_cb.clone();
                *task_slot = Some(rt.spawn(async move {
                    tokio::time::sleep(Duration::from_millis(650)).await;
                    let paths: Vec<String> = pending_inner
                        .lock()
                        .map(|mut p| p.drain().collect())
                        .unwrap_or_default();
                    if paths.is_empty() {
                        return;
                    }
                    let user_ids: Vec<String> = watchers_inner
                        .lock()
                        .ok()
                        .and_then(|w| w.get(&key_inner).map(|e| e.user_refs.keys().cloned().collect()))
                        .unwrap_or_default();
                    for uid in user_ids {
                        emit_inner(&uid, &key_inner, paths.clone());
                    }
                }));
            }
        });

        let Ok(mut watcher) = watcher_res else {
            return WatcherGuard::noop();
        };
        if watcher.watch(root_dir, RecursiveMode::Recursive).is_err() {
            return WatcherGuard::noop();
        }

        let mut user_refs = HashMap::new();
        user_refs.insert(user_id.to_string(), 1);
        guard.insert(
            key.clone(),
            WatcherEntry {
                ref_count: 1,
                user_refs,
                _watcher: watcher,
                _pending: pending,
                flush_task,
            },
        );

        WatcherGuard {
            hub: Some(self.clone()),
            user_id: user_id.to_string(),
            workspace_uri: key,
            released: false,
        }
    }

    pub fn remove_workspace(&self, workspace_uri: &str) {
        if let Ok(mut guard) = self.watchers.lock()
            && let Some(entry) = guard.remove(workspace_uri.trim())
            && let Ok(mut task_slot) = entry.flush_task.lock()
            && let Some(t) = task_slot.take()
        {
            t.abort();
        }
    }

    fn release(&self, user_id: &str, workspace_uri: &str) {
        if let Ok(mut guard) = self.watchers.lock()
            && let Some(entry) = guard.get_mut(workspace_uri)
        {
            if let Some(count) = entry.user_refs.get_mut(user_id) {
                if *count <= 1 {
                    entry.user_refs.remove(user_id);
                } else {
                    *count -= 1;
                }
            }
            if entry.ref_count <= 1 {
                if let Some(removed) = guard.remove(workspace_uri)
                    && let Ok(mut task_slot) = removed.flush_task.lock()
                    && let Some(t) = task_slot.take()
                {
                    t.abort();
                }
            } else {
                entry.ref_count -= 1;
            }
        }
    }
}

pub struct WatcherGuard {
    hub: Option<WorkspaceWatcherHub>,
    user_id: String,
    workspace_uri: String,
    released: bool,
}

impl WatcherGuard {
    fn noop() -> Self {
        Self {
            hub: None,
            user_id: String::new(),
            workspace_uri: String::new(),
            released: true,
        }
    }
}

impl Drop for WatcherGuard {
    fn drop(&mut self) {
        if !self.released {
            self.released = true;
            if let Some(hub) = &self.hub {
                hub.release(&self.user_id, &self.workspace_uri);
            }
        }
    }
}
