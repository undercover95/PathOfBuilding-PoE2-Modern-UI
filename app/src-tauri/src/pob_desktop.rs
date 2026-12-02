//! Import through the official Path of Building 2 app: launch it, let the user sign in and import
//! their character there (PoB's own, GGG-approved login), and load the build as soon as it is saved.
//! We never read PoB's settings or login token: we only watch its Builds folder for saved .xml files.

use crate::{call_sidecar, Pob};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter, Manager};

const EXE_NAME: &str = "Path of Building-PoE2.exe";
const WATCH_LIMIT: Duration = Duration::from_secs(30 * 60);
const POLL: Duration = Duration::from_millis(1000);

/// Set while a watch is running so a second click doesn't start a second watcher.
#[derive(Default)]
pub struct Watching(Arc<AtomicBool>);

/// Official PoB's executable: POB_EXE if set, else the per-user installer's default location.
fn exe() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("POB_EXE").map(PathBuf::from) {
        return p.is_file().then_some(p);
    }
    let p = PathBuf::from(std::env::var_os("APPDATA")?).join("Path of Building Community (PoE2)").join(EXE_NAME);
    p.is_file().then_some(p)
}

/// PoB's default builds folder (Documents\Path of Building (PoE2)\Builds), or POB_BUILDS_DIR.
/// shortcut: a custom build path set inside PoB is not detected (it lives next to PoB's login token
/// in Settings.xml, which we deliberately don't read); set POB_BUILDS_DIR instead.
fn builds_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(p) = std::env::var_os("POB_BUILDS_DIR") {
        return Ok(PathBuf::from(p));
    }
    let docs = app.path().document_dir().map_err(|e| format!("Can't find your Documents folder: {e}"))?;
    Ok(docs.join("Path of Building (PoE2)").join("Builds"))
}

#[tauri::command]
pub fn pob_desktop_status(app: AppHandle) -> Value {
    json!({
        "exe": exe().map(|p| p.display().to_string()),
        "buildsDir": builds_dir(&app).ok().map(|p| p.display().to_string()),
    })
}

fn start_pob() -> Result<Child, String> {
    let exe = exe().ok_or("Official Path of Building 2 wasn't found. Install it, or set POB_EXE to its .exe.")?;
    Command::new(&exe)
        .current_dir(exe.parent().unwrap())
        .spawn()
        .map_err(|e| format!("Couldn't start Path of Building: {e}"))
}

/// Just start official PoB (for comparing against it); no build watching.
#[tauri::command]
pub fn pob_desktop_run() -> Result<(), String> {
    start_pob().map(|_| ())
}

/// Start official PoB and watch for a build saved after this moment.
#[tauri::command]
pub fn pob_desktop_launch(app: AppHandle, watching: tauri::State<'_, Watching>) -> Result<(), String> {
    let dir = builds_dir(&app)?;
    let child = start_pob()?;
    if watching.0.swap(true, Ordering::SeqCst) {
        return Ok(()); // already watching from an earlier click; the new PoB window saves to the same folder
    }
    let flag = watching.0.clone();
    let started = SystemTime::now();
    std::thread::spawn(move || {
        let outcome = watch(&app, &dir, started, child);
        flag.store(false, Ordering::SeqCst);
        let _ = app.emit("pob-desktop-import", outcome);
    });
    Ok(())
}

/// Poll the builds folder until a new .xml appears and stops changing, then load it into the engine.
/// Gives up when PoB is closed without saving, or after WATCH_LIMIT.
fn watch(app: &AppHandle, dir: &Path, started: SystemTime, mut child: Child) -> Value {
    let deadline = std::time::Instant::now() + WATCH_LIMIT;
    let mut candidate: Option<(PathBuf, u64)> = None;
    while std::time::Instant::now() < deadline {
        std::thread::sleep(POLL);
        if let Some(newest) = newest_xml_since(dir, started) {
            let size = std::fs::metadata(&newest).map(|m| m.len()).unwrap_or(0);
            // same file and size on two polls in a row = PoB finished writing it
            if candidate.as_ref() == Some(&(newest.clone(), size)) && size > 0 {
                return load(app, &newest);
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

fn load(app: &AppHandle, path: &Path) -> Value {
    let name = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let xml = match std::fs::read_to_string(path) {
        Ok(x) => x,
        Err(e) => return json!({ "ok": false, "error": format!("Couldn't read {}: {e}", path.display()) }),
    };
    let pob = app.state::<Pob>();
    match tauri::async_runtime::block_on(call_sidecar(&pob, "loadXml".into(), json!({ "xml": xml, "name": name }))) {
        Ok(summary) => json!({ "ok": true, "name": name, "summary": summary }),
        Err(e) => json!({ "ok": false, "error": format!("Couldn't load '{name}': {e}") }),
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
