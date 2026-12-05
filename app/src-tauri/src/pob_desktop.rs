//! Start the Path of Building 2 app in the repo's submodule, for comparing against it.

use std::path::PathBuf;
use std::process::{Child, Command};

// the submodule stores the spaces in the name as "{space}"
const EXE_NAME: &str = "Path{space}of{space}Building-PoE2.exe";

fn repo_pob() -> PathBuf {
    crate::project_root().join("vendor/PathOfBuilding-PoE2")
}

/// The repo's PoB executable, or POB_EXE if set.
fn exe() -> Option<PathBuf> {
    let p = std::env::var_os("POB_EXE").map(PathBuf::from).unwrap_or_else(|| repo_pob().join("runtime").join(EXE_NAME));
    p.is_file().then_some(p)
}

fn start_pob() -> Result<Child, String> {
    let exe = exe().ok_or("Path of Building wasn't found in vendor/. Fetch the git submodule, or set POB_EXE to its .exe.")?;
    Command::new(&exe)
        .current_dir(exe.parent().unwrap())
        .spawn()
        .map_err(|e| format!("Couldn't start Path of Building: {e}"))
}

#[tauri::command]
pub fn pob_desktop_run() -> Result<(), String> {
    start_pob().map(|_| ())
}
