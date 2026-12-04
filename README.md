# Path of Building Modern (proof of concept)

A Tauri UI on top of the unmodified Path of Building PoE2 calculation engine, which runs headless in a LuaJIT sidecar process.

```
Tauri webview (app/src, TypeScript)
   │ invoke("pob", {cmd, args})
Rust (app/src-tauri/src/lib.rs) ── spawns, restarts on crash
   │ JSON lines over stdin/stdout
LuaJIT (sidecar/bin) running sidecar/bridge.lua
   │ dofile("HeadlessWrapper.lua")
PoB PoE2 source (vendor/PathOfBuilding-PoE2/src, untouched)
```

## Layout

- `vendor/PathOfBuilding-PoE2` – upstream PoB checkout (update with `git pull`).
- `sidecar/` – everything that runs the engine:
  - `luajit-src/` – LuaJIT at commit `2460b3ff`, the one PoB's CI uses.
  - `bin/` – `luajit.exe` + `lua51.dll` built from that source (not committed).
  - `smoke.jsonl` – sample requests for testing the bridge.
- `sidecar/bridge.lua` – the JSON protocol. Commands: `ping`, `summary`, `newBuild {className?}`, `classNames`, `loadXml {xml,name}`, `exportXml`, `addItem {text}`, `addSkill {text}`, `setMainSkill {index}`, `setLevel {level}`, `tree` (static geometry), `toggleNode {id, attribute?}`, `setAscendancy {ascendClassId}`. Skills: `gems` (PoE2 gem catalogue), `addSkillGroup {gemId}`, `removeSkillGroup {group}`, `removeAllSkills`, `setSkillGroup {group, enabled?, set1?, set2?, label?}`, `addGem {group, gemId}`, `removeGem {group, gem}`, `setGem {group, gem, level?, quality?, enabled?}`, `setMainSkill {group, skill?}`, `setMainSkillOption {option, value}`, `skillDps` (each skill as if main), `supportSuggestions` (supports that raise the main skill's DPS), `jewelSuggestions {by}`, `socketJewel {id, node}`, `runeSuggestions {id, slot, by}`, `weakestPassives` (allocated passives that give the least), `passiveSuggestions {by}` and `itemSuggestions {id, slot, by}` (best passive paths / item stats for `damage` or `survival`), `previewSupport {group, gemId, replace?}`, `applySupport {group, gemId, replace?}`, `encounter` (each skill against a pinnacle boss and normal monsters, with its reach). Items: `itemTooltip {id | text, slot?}` (PoB preview incl. stat impact; `text` previews unsaved edits), `itemText {id}`, `saveItem {id, text}`, `addItemVersion {text}`, `copyItem {id}`, `equipItem {slot, id?}`, `deleteItem {id}`, `removeAllItems`, `affixOptions {id}` (stats the "add stat" list offers), `previewStats {slot, text | id}` (main skill stats with that item, build unchanged).
- `app/src/items.ts` – Items (right half of the "Skills & items" tab): gear slots, item versions per slot, PoB preview with inline editing and live stat impact.
- `app/src/skills.ts` – Skills (left half of the "Skills & items" tab: in-game style rows with support sockets, main skill options and stats).
- `app/src/tree.ts` – canvas passive tree (drag to pan, wheel to zoom, click to allocate/deallocate; node positions come from PoB's own `PassiveTree` processing).
- `app` – the Tauri app.
- `tools/item-art/map.mjs` – writes `app/public/item-art/map.json` (which RePoE picture shows each base and unique).
- `tools/gem-icons/fetch.mjs` – downloads gem icons into `app/public/gem-icons/` (see Run).
- `tools/tree-art` – converts PoB's tree sprites into `app/public/tree-art/<version>/`.

## Run

PoB and LuaJIT are git submodules, pinned to tested commits. On a fresh clone:

```bash
git clone --recurse-submodules <this repo>
```

Then build LuaJIT into `sidecar/bin` (see "Rebuild LuaJIT" below). The built binaries and the tree art are not committed.

Next, generate the passive tree art. PoB ships it as zstd-compressed DDS texture arrays (BC1/BC7), which a webview can't load. Run this once, and again after updating PoB:

```bash
cd tools/tree-art && cargo build --release && cd ../.. && tools/tree-art/target/release/tree-art.exe vendor/PathOfBuilding-PoE2/src/TreeData app/public/tree-art
```

This writes PNGs plus a `manifest.json` per tree version: about 350 MB for all five versions, 80 MB for the current one. These files are generated, so keep them out of git. Without them the tree still works, but draws plain shapes.

Then download the gem icons (about 4 MB). They come from the RePoE data export (https://repoe-fork.github.io/poe2/) and are matched to PoB gems through the game metadata id PoB stores as `gameId`. Lineage supports use their item art. Run this again after updating PoB:

```bash
node tools/gem-icons/fetch.mjs
```

For item pictures in the Items tab, generate the name → art map once (about 360 KB). The images themselves are not downloaded in advance: the app loads each one from RePoE when an equipped item is shown, and keeps it in its cache:

```bash
node tools/item-art/map.mjs
```

The icons are written to `app/public/gem-icons/` and are not committed. Without them, gems show two-letter tiles. Hover text on gems comes from PoB's own gem tooltip, through the `gemTooltip` bridge command.

```bash
cd app && npm install && npm run tauri dev
```

## Your build is kept between sessions

About a second after every change, the app saves your build tabs (each as PoB XML) to `%APPDATA%\dev.pobmodern.app\builds.json`, and restores them on the next start. **+** in the top bar adds a build.

## Character import (through Path of Building)

**+ → Import existing character from PoB → Open Path of Building** starts the PoB 2 copy in `vendor/` (`app/src-tauri/src/pob_desktop.rs`). In PoB, sign in on its Import/Export Build tab (first time only), import your character, then save with Ctrl+S. Run this way, PoB is in its "Dev Mode": builds, settings and your login stay in `vendor/PathOfBuilding-PoE2/src` (git-ignored). The app watches `src/Builds` there (subfolders too) and loads the saved build automatically.

This app never reads PoB's settings or login token, so it can't skip opening PoB when you're already signed in there. Overrides:

| Variable | Use |
|---|---|
| `POB_EXE` | Use another PoB .exe instead of the one in `vendor/` |
| `POB_BUILDS_DIR` | Folder to watch, if that PoB saves builds elsewhere |

## Test the sidecar without the UI

Run from `vendor/PathOfBuilding-PoE2/src`. Each request line gets one response line:

```bash
../../../sidecar/bin/luajit.exe ../../../sidecar/bridge.lua < ../../../sidecar/smoke.jsonl
```

## Rebuild LuaJIT (Windows, VS 2019 Build Tools)

Run from a VS x64 developer prompt in `sidecar/luajit-src/src`. If `NoDefaultCurrentDirectoryInExePath` is set, clear it first, because `msvcbuild.bat` runs `minilua` from the current folder:

```bat
set NoDefaultCurrentDirectoryInExePath=
msvcbuild.bat
if not exist ..\..\bin mkdir ..\..\bin
copy luajit.exe ..\..\bin\ && copy lua51.dll ..\..\bin\
```

Close the app first: the running sidecar locks `bin\luajit.exe`, and the copy fails.

## Known limits

- Paths resolve from the source checkout, so there is no installer yet. LuaJIT, the bridge and the PoB source would need bundling as Tauri resources.
- PoB share codes don't decode: the headless `Inflate`/`Deflate` are stubs.
- The tree draws PoB's art: class and ascendancy backgrounds, the centre ring, icons, state frames and notable glows. Connectors are plain lines, not PoB's connector textures. Backgrounds are downscaled to 1024 px. The tree has no hover path preview, no per-node DPS/defence comparison, no search, no jewel socketing, no weapon-set allocation mode, and no keyboard control.
