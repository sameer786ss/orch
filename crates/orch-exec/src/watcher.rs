use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use orch_protocol::{OrchError, OrchResult, SKIP_DIRS};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::shared::lock;

const DEBOUNCE: Duration = Duration::from_millis(650);
/// Beyond this many distinct paths per batch, clients are told to rescan instead.
const MAX_BATCH_PATHS: usize = 256;

/// Called with (user id, workspace URI, changed relative paths, full rescan).
pub type FilesChangedEmitFn = Arc<dyn Fn(&str, &str, Vec<String>, bool) + Send + Sync>;

struct WatchEntry {
    users: HashMap<String, usize>,
    _watcher: RecommendedWatcher,
    flush_task: JoinHandle<()>,
}

type WatchMap = Arc<Mutex<HashMap<String, WatchEntry>>>;

/// Shares one recursive filesystem watcher per workspace across SSE subscribers.
#[derive(Clone)]
pub struct WorkspaceWatcherHub {
    watchers: WatchMap,
    emit: FilesChangedEmitFn,
}

impl std::fmt::Debug for WorkspaceWatcherHub {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WorkspaceWatcherHub").finish_non_exhaustive()
    }
}

fn relevant_rel_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?.to_string_lossy().replace('\\', "/");
    if rel.is_empty() || rel.split('/').any(|seg| SKIP_DIRS.contains(&seg)) {
        return None;
    }
    Some(rel)
}

impl WorkspaceWatcherHub {
    #[must_use]
    pub fn new(emit: FilesChangedEmitFn) -> Self {
        Self {
            watchers: Arc::new(Mutex::new(HashMap::new())),
            emit,
        }
    }

    fn add_user(entry: &mut WatchEntry, user_id: &str) {
        *entry.users.entry(user_id.to_string()).or_insert(0) += 1;
    }

    pub fn acquire(&self, user_id: &str, workspace_uri: &str, root_dir: &Path) -> OrchResult<WatcherGuard> {
        let guard = WatcherGuard {
            hub: self.clone(),
            user_id: user_id.to_string(),
            workspace_uri: workspace_uri.to_string(),
        };
        if let Some(entry) = lock(&self.watchers).get_mut(workspace_uri) {
            Self::add_user(entry, user_id);
            return Ok(guard);
        }

        // Create the watcher outside the lock: recursive registration can be slow on large trees.
        let (tx, rx) = mpsc::unbounded_channel::<String>();
        let root: PathBuf = root_dir.to_path_buf();
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
            if let Ok(event) = res {
                for path in event.paths {
                    if let Some(rel) = relevant_rel_path(&root, &path) {
                        let _ = tx.send(rel);
                    }
                }
            }
        })
        .map_err(|e| OrchError::internal(format!("Failed to create file watcher: {e}")))?;
        watcher
            .watch(root_dir, RecursiveMode::Recursive)
            .map_err(|e| OrchError::internal(format!("Failed to watch {}: {e}", root_dir.display())))?;

        let mut map = lock(&self.watchers);
        if let Some(entry) = map.get_mut(workspace_uri) {
            Self::add_user(entry, user_id);
            return Ok(guard);
        }
        let flush_task = tokio::spawn(Self::flush_loop(
            rx,
            Arc::clone(&self.watchers),
            Arc::clone(&self.emit),
            workspace_uri.to_string(),
        ));
        let mut entry = WatchEntry {
            users: HashMap::new(),
            _watcher: watcher,
            flush_task,
        };
        Self::add_user(&mut entry, user_id);
        map.insert(workspace_uri.to_string(), entry);
        Ok(guard)
    }

    async fn flush_loop(
        mut rx: mpsc::UnboundedReceiver<String>,
        watchers: WatchMap,
        emit: FilesChangedEmitFn,
        workspace_uri: String,
    ) {
        while let Some(first) = rx.recv().await {
            let mut batch = HashSet::from([first]);
            while let Ok(Some(path)) = tokio::time::timeout(DEBOUNCE, rx.recv()).await {
                batch.insert(path);
            }
            let full_rescan = batch.len() > MAX_BATCH_PATHS;
            let paths: Vec<String> = if full_rescan {
                Vec::new()
            } else {
                batch.into_iter().collect()
            };
            let users: Vec<String> = lock(&watchers)
                .get(&workspace_uri)
                .map(|e| e.users.keys().cloned().collect())
                .unwrap_or_default();
            for user in users {
                emit(&user, &workspace_uri, paths.clone(), full_rescan);
            }
        }
    }

    /// Stops watching a workspace regardless of subscribers (workspace deleted).
    pub fn remove_workspace(&self, workspace_uri: &str) {
        if let Some(entry) = lock(&self.watchers).remove(workspace_uri) {
            entry.flush_task.abort();
        }
    }

    fn release(&self, user_id: &str, workspace_uri: &str) {
        let mut map = lock(&self.watchers);
        let Some(entry) = map.get_mut(workspace_uri) else {
            return;
        };
        if let Some(count) = entry.users.get_mut(user_id) {
            *count -= 1;
            if *count == 0 {
                entry.users.remove(user_id);
            }
        }
        if entry.users.is_empty()
            && let Some(removed) = map.remove(workspace_uri)
        {
            removed.flush_task.abort();
        }
    }
}

/// Subscription to a workspace watcher; releases it on drop.
pub struct WatcherGuard {
    hub: WorkspaceWatcherHub,
    user_id: String,
    workspace_uri: String,
}

impl Drop for WatcherGuard {
    fn drop(&mut self) {
        self.hub.release(&self.user_id, &self.workspace_uri);
    }
}
