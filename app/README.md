# Technical notes

## Build and run

Windows only. Run the commands from the repository root. You need Node.js, Rust and the VS 2019 (or newer) C++ Build Tools.

```bash
git clone --recurse-submodules <this repo>
```

1. Build LuaJIT, from a VS x64 developer prompt in `sidecar/luajit-src/src`:

   ```bat
   set NoDefaultCurrentDirectoryInExePath=
   msvcbuild.bat
   if not exist ..\..\bin mkdir ..\..\bin
   copy luajit.exe ..\..\bin\ && copy lua51.dll ..\..\bin\
   ```

2. Generate the art (once, and again after updating PoB):

   ```bash
   cd tools/tree-art && cargo build --release && cd ../.. && tools/tree-art/target/release/tree-art.exe vendor/PathOfBuilding-PoE2/src/TreeData app/public/tree-art
   node tools/gem-icons/fetch.mjs
   node tools/item-art/map.mjs
   ```

3. Start the app:

   ```bash
   cd app && npm install && npm run tauri dev
   ```

## How it works

The Tauri app (this folder) talks to PoB's engine (`vendor/PathOfBuilding-PoE2`, unmodified) running headless in LuaJIT through `sidecar/bridge.lua`. See [AGENTS.md](../AGENTS.md) for the code layout and bridge commands.

Builds are saved automatically to `%APPDATA%\dev.poe2modernui.app\builds.json`.
