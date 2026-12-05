use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex};

/// The LuaJIT process running PoB headless + sidecar/bridge.lua.
struct Sidecar {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        let _ = self.child.kill();
    }
}

#[derive(Default)]
struct Pob(Arc<Mutex<Option<Sidecar>>>);

fn project_root() -> PathBuf {
    // shortcut: paths resolve from the source checkout, so only `tauri dev` / local builds work;
    // bundle luajit + bridge + PoB src as Tauri resources before shipping an installer.
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn spawn() -> Result<Sidecar, String> {
    let root = project_root();
    let mut cmd = Command::new(root.join("sidecar/bin/luajit.exe"));
    cmd.arg(root.join("sidecar/bridge.lua"))
        .current_dir(root.join("vendor/PathOfBuilding-PoE2/src"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit()); // PoB logs show up in the `tauri dev` terminal
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("failed to start LuaJIT sidecar: {e}"))?;
    let stdin = child.stdin.take().unwrap();
    let stdout = BufReader::new(child.stdout.take().unwrap());
    Ok(Sidecar { child, stdin, stdout, next_id: 1 })
}

fn request(sc: &mut Sidecar, cmd: &str, args: Value) -> Result<Value, String> {
    let id = sc.next_id;
    sc.next_id += 1;
    let line = json!({ "id": id, "cmd": cmd, "args": args }).to_string();
    writeln!(sc.stdin, "{line}").and_then(|_| sc.stdin.flush()).map_err(|e| format!("sidecar write failed: {e}"))?;
    // Skip anything that isn't our reply (e.g. the startup "ready" message, id 0).
    loop {
        let mut buf = String::new();
        let n = sc.stdout.read_line(&mut buf).map_err(|e| format!("sidecar read failed: {e}"))?;
        if n == 0 {
            return Err("sidecar exited".into());
        }
        let msg: Value = serde_json::from_str(&buf).map_err(|e| format!("bad sidecar output: {e}"))?;
        if msg["id"] == 0 && msg["ok"] == false {
            return Err(msg["error"].as_str().unwrap_or("sidecar failed to start").into());
        }
        if msg["id"] != id {
            continue;
        }
        return if msg["ok"] == true {
            Ok(msg["result"].clone())
        } else {
            Err(msg["error"].as_str().unwrap_or("unknown error").into())
        };
    }
}

/// Send one command to the PoB bridge. Starts the sidecar on first use and restarts it if it died.
async fn call_sidecar(state: &Pob, cmd: String, args: Value) -> Result<Value, String> {
    let slot = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = slot.lock().map_err(|_| "sidecar lock poisoned")?;
        if guard.is_none() {
            *guard = Some(spawn()?);
        }
        let result = request(guard.as_mut().unwrap(), &cmd, args);
        if let Err(e) = &result {
            // Process-level failures leave the pipe in an unknown state: drop it so the next call respawns.
            if e.starts_with("sidecar ") || e.starts_with("bad sidecar") {
                *guard = None;
            }
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A file in the app's data folder (%APPDATA%\dev.poe2modernui.app), which survives restarts.
fn data_file(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app.path().app_data_dir().map_err(|e| format!("no app data folder: {e}"))?;
    adopt_old_folder(&dir).map_err(|e| format!("can't move your saved builds to {}: {e}", dir.display()))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("can't create {}: {e}", dir.display()))?;
    Ok(dir.join(name))
}

/// The app's ID used to be dev.pobmodern.app: move that data folder over once, so builds survive the rename.
fn adopt_old_folder(dir: &std::path::Path) -> std::io::Result<()> {
    let old = dir.with_file_name("dev.pobmodern.app");
    // moved, not copied: a deleted build must not live on in the old folder
    if dir.exists() || !old.exists() { Ok(()) } else { std::fs::rename(old, dir) }
}

/// Write via a temporary file and rename, so a crash mid-write never leaves a truncated file.
fn write_atomic(path: &PathBuf, contents: &str) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, contents).map_err(|e| format!("can't write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("can't replace {}: {e}", path.display()))
}

/// The current build is kept as PoB XML so it survives restarts.
fn current_build_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    data_file(app, "current-build.xml")
}

/// App preferences (e.g. text size) as a JSON object; empty if none were saved or the file is damaged.
fn read_settings(app: &tauri::AppHandle) -> Result<serde_json::Map<String, Value>, String> {
    let path = data_file(app, "settings.json")?;
    Ok(std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default())
}

#[tauri::command]
fn load_settings(app: tauri::AppHandle) -> Result<Value, String> {
    Ok(Value::Object(read_settings(&app)?))
}

/// Set one preference, keeping the others.
#[tauri::command]
fn save_setting(app: tauri::AppHandle, key: String, value: Value) -> Result<(), String> {
    let mut settings = read_settings(&app)?;
    settings.insert(key, value);
    write_atomic(&data_file(&app, "settings.json")?, &Value::Object(settings).to_string())
}

/// The build saved by the last session, if any.
#[tauri::command]
fn load_current_build(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = current_build_path(&app)?;
    match std::fs::read_to_string(&path) {
        Ok(xml) => Ok(Some(xml)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("can't read {}: {e}", path.display())),
    }
}

/// All build tabs as JSON; None before the first save (then the UI picks up current-build.xml).
#[tauri::command]
fn load_builds(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = data_file(&app, "builds.json")?;
    match std::fs::read_to_string(&path) {
        Ok(json) => Ok(Some(json)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("can't read {}: {e}", path.display())),
    }
}

#[tauri::command]
fn save_builds(app: tauri::AppHandle, json: String) -> Result<(), String> {
    let value: Value = serde_json::from_str(&json).map_err(|e| format!("refusing to save: {e}"))?;
    if !value["builds"].is_array() {
        return Err("refusing to save: no build list".into());
    }
    write_atomic(&data_file(&app, "builds.json")?, &json)?;
    // the single build of earlier versions now lives in builds.json; its old file must not outlive a delete
    match std::fs::remove_file(current_build_path(&app)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("can't remove the old build file: {e}")),
        _ => Ok(()),
    }
}

/// Write the build into `dir` as "<name>.xml", never over an existing file.
fn write_new_xml(dir: &std::path::Path, name: &str, xml: &str) -> std::io::Result<PathBuf> {
    // characters Windows refuses in file names
    let clean: String = name.chars().map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_end_matches('.');
    let stem = if clean.is_empty() { "build" } else { clean };
    std::fs::create_dir_all(dir)?;
    for n in 1.. {
        let path = dir.join(if n == 1 { format!("{stem}.xml") } else { format!("{stem} ({n}).xml") });
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => return file.write_all(xml.as_bytes()).map(|_| path),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    unreachable!()
}

/// Ask for the folder exports go to and remember it; None if the user closes the window.
#[tauri::command]
async fn pick_export_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(folder) = app.dialog().file().blocking_pick_folder() else { return Ok(None) };
    let path = folder.into_path().map_err(|e| e.to_string())?.display().to_string();
    save_setting(app, "exportDir".into(), json!(path))?;
    Ok(Some(path))
}

/// Save a build into the chosen export folder, or Downloads. Done here rather than by the webview so the UI
/// gets the file's path and can show it.
#[tauri::command]
fn export_xml(app: tauri::AppHandle, name: String, xml: String) -> Result<String, String> {
    use tauri::Manager;
    let dir = match read_settings(&app)?.get("exportDir").and_then(Value::as_str) {
        Some(chosen) => PathBuf::from(chosen),
        None => app.path().download_dir().map_err(|e| format!("can't find your Downloads folder: {e}"))?,
    };
    write_new_xml(&dir, &name, &xml).map(|p| p.display().to_string()).map_err(|e| e.to_string())
}

/// Forward one command from the UI to the PoB bridge.
#[tauri::command]
async fn pob(state: tauri::State<'_, Pob>, cmd: String, args: Option<Value>) -> Result<Value, String> {
    call_sidecar(&state, cmd, args.unwrap_or(json!({}))).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Pob::default())
        .invoke_handler(tauri::generate_handler![
            pob,
            load_current_build,
            load_builds,
            save_builds,
            export_xml,
            pick_export_folder,
            load_settings,
            save_setting
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_data_folder_moves_once() {
        let root = std::env::temp_dir().join(format!("pobm-adopt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (old, new) = (root.join("dev.pobmodern.app"), root.join("dev.poe2modernui.app"));
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("builds.json"), "mine").unwrap();
        adopt_old_folder(&new).unwrap();
        assert_eq!(std::fs::read_to_string(new.join("builds.json")).unwrap(), "mine");
        assert!(!old.exists());
        // an existing new folder is never overwritten
        std::fs::create_dir_all(&old).unwrap();
        adopt_old_folder(&new).unwrap();
        assert!(old.exists() && new.join("builds.json").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn export_cleans_the_name_and_never_overwrites() {
        let dir = std::env::temp_dir().join(format!("pobm-export-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let first = write_new_xml(&dir, "Monk build #1: a/b", "one").unwrap();
        let second = write_new_xml(&dir, "Monk build #1: a/b", "two").unwrap();
        assert_eq!(first, dir.join("Monk build #1_ a_b.xml"));
        assert_eq!(second, dir.join("Monk build #1_ a_b (2).xml"));
        assert_eq!(std::fs::read_to_string(first).unwrap(), "one");
        assert_eq!(write_new_xml(&dir, "  ", "x").unwrap(), dir.join("build.xml"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
