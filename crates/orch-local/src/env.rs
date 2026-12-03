use std::collections::HashSet;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::OnceLock;

static LOGIN_SHELL_PATH: OnceLock<Option<OsString>> = OnceLock::new();

pub fn warm_login_shell_path() {
    let _ = login_shell_path();
}

pub fn login_shell_path() -> Option<&'static OsString> {
    LOGIN_SHELL_PATH
        .get_or_init(|| {
            let discovered = discover_login_shell_path();
            merge_path(discovered.as_deref(), std::env::var_os("PATH").as_deref())
        })
        .as_ref()
}

fn discover_login_shell_path() -> Option<OsString> {
    #[cfg(unix)]
    {
        envvars::get_context_envvars()
            .ok()
            .and_then(|mut map| map.remove("PATH"))
            .map(OsString::from)
    }
    #[cfg(not(unix))]
    {
        None
    }
}

fn merge_path(primary: Option<&std::ffi::OsStr>, fallback: Option<&std::ffi::OsStr>) -> Option<OsString> {
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut dirs: Vec<PathBuf> = Vec::new();
    for source in [primary, fallback].into_iter().flatten() {
        for dir in std::env::split_paths(source) {
            if !dir.as_os_str().is_empty() && seen.insert(dir.clone()) {
                dirs.push(dir);
            }
        }
    }
    if dirs.is_empty() {
        return None;
    }
    std::env::join_paths(dirs).ok()
}
