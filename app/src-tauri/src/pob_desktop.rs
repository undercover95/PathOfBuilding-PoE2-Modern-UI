//! Import through the Path of Building 2 app in the repo's submodule: launch it, let the user sign in and import
//! their character there (PoB's own, GGG-approved login), and load the build as soon as it is saved.
//! We never read PoB's settings or login token: we only watch its Builds folder for saved .xml files.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter};

// the submodule stores the spaces in the name as "{space}"
const EXE_NAME: &str = "Path{space}of{space}Building-PoE2.exe";
const WATCH_LIMIT: Duration = Duration::from_secs(30 * 60);
const POLL: Duration = Duration::from_millis(1000);

/// Set while a watch is running so a second click doesn't start a second watcher.
#[derive(Default)]
pub struct Watching(Arc<AtomicBool>);

fn repo_pob() -> PathBuf {
    crate::project_root().join("vendor/PathOfBuilding-PoE2")
}

/// The repo's PoB executable, or POB_EXE if set.
fn exe() -> Option<PathBuf> {
    let p = std::env::var_os("POB_EXE").map(PathBuf::from).unwrap_or_else(|| repo_pob().join("runtime").join(EXE_NAME));
    p.is_file().then_some(p)
}

/// PoB's default builds folder or POB_BUILDS_DIR. A copy run from the
/// repo is in PoB's dev mode, which keeps user data next to its scripts (src/Builds, git-ignored).
/// shortcut: a custom build path set inside PoB is not detected (it lives next to PoB's login token
/// in Settings.xml, which we deliberately don't read); set POB_BUILDS_DIR instead.
fn builds_dir() -> PathBuf {
    std::env::var_os("POB_BUILDS_DIR").map(PathBuf::from).unwrap_or_else(|| repo_pob().join("src").join("Builds"))
}

#[tauri::command]
pub fn pob_desktop_status() -> Value {
    json!({
        "exe": exe().map(|p| p.display().to_string()),
        "buildsDir": builds_dir().display().to_string(),
    })
}

fn start_pob() -> Result<Child, String> {
    let exe = exe().ok_or("Path of Building wasn't found in vendor/. Fetch the git submodule, or set POB_EXE to its .exe.")?;
    Command::new(&exe)
        .current_dir(exe.parent().unwrap())
        .spawn()
        .map_err(|e| format!("Couldn't start Path of Building: {e}"))
}

/// Just start PoB (for comparing against it); no build watching.
#[tauri::command]
pub fn pob_desktop_run() -> Result<(), String> {
    start_pob().map(|_| ())
}

/// Start PoB and watch for a build saved after this moment.
#[tauri::command]
pub fn pob_desktop_launch(app: AppHandle, watching: tauri::State<'_, Watching>) -> Result<(), String> {
    let dir = builds_dir();
    let child = start_pob()?;
    if watching.0.swap(true, Ordering::SeqCst) {
        return Ok(()); // already watching from an earlier click; the new PoB window saves to the same folder
    }
    let flag = watching.0.clone();
    let started = SystemTime::now();
    std::thread::spawn(move || {
        let outcome = watch(&dir, started, child);
        flag.store(false, Ordering::SeqCst);
        let _ = app.emit("pob-desktop-import", outcome);
    });
    Ok(())
}

/// Poll the builds folder until a new .xml appears and stops changing, then hand it to the UI, which loads it
/// into a build tab of its own.
/// Gives up when PoB is closed without saving, or after WATCH_LIMIT.
fn watch(dir: &Path, started: SystemTime, mut child: Child) -> Value {
    let deadline = std::time::Instant::now() + WATCH_LIMIT;
    let mut candidate: Option<(PathBuf, u64)> = None;
    while std::time::Instant::now() < deadline {
        std::thread::sleep(POLL);
        if let Some(newest) = newest_xml_since(dir, started) {
            let size = std::fs::metadata(&newest).map(|m| m.len()).unwrap_or(0);
            // same file and size on two polls in a row = PoB finished writing it
            if candidate.as_ref() == Some(&(newest.clone(), size)) && size > 0 {
                return read(&newest);
            }
            candidate = Some((newest, size));
            continue;
        }
        if matches!(child.try_wait(), Ok(Some(_))) {
            return json!({ "ok": false, "error": "Path of Building was closed without saving a build." });
        }
    }
    json!({ "ok": false, "error": "Stopped waiting for Path of Building after 30 minutes." })
}

fn newest_xml_since(dir: &Path, since: SystemTime) -> Option<PathBuf> {
    let mut best: Option<(SystemTime, PathBuf)> = None;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for entry in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() {
                stack.push(path); // PoB supports subfolders in Builds
            } else if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("xml")) {
                if let Ok(modified) = meta.modified() {
                    if modified >= since && best.as_ref().is_none_or(|(t, _)| modified > *t) {
                        best = Some((modified, path));
                    }
                }
            }
        }
    }
    best.map(|(_, p)| p)
}

fn read(path: &Path) -> Value {
    let name = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    match std::fs::read_to_string(path) {
        Ok(xml) => json!({ "ok": true, "name": name, "xml": xml }),
        Err(e) => json!({ "ok": false, "error": format!("Couldn't read {}: {e}", path.display()) }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newest_xml_since_ignores_old_and_non_xml_files_and_searches_subfolders() {
        let dir = std::env::temp_dir().join(format!("pobm-watch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("Sub")).unwrap();
        std::fs::write(dir.join("old.xml"), "<x/>").unwrap();
        std::thread::sleep(Duration::from_millis(50));
        let since = SystemTime::now();
        assert_eq!(newest_xml_since(&dir, since), None);
        std::thread::sleep(Duration::from_millis(50));
        std::fs::write(dir.join("notes.txt"), "x").unwrap();
        std::fs::write(dir.join("Sub").join("My Char.xml"), "<x/>").unwrap();
        assert_eq!(newest_xml_since(&dir, since), Some(dir.join("Sub").join("My Char.xml")));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
