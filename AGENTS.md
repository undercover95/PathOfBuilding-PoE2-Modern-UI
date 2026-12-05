# AGENTS.md

Guidance for coding agents working on this repository. [app/README.md](app/README.md) covers setup for humans; this file covers how the code fits together and the rules to keep.

## What this is

A modern desktop UI (Tauri) on top of the **unmodified** Path of Building **PoE2** calculation engine. PoB runs headless in a LuaJIT sidecar process. The app targets **Path of Exile 2 only**.

The owner wants it **simpler than PoB**: fewer, clearer numbers and an in-game look, not a re-skin of PoB's dense UI. Don't add PoB features or stats unless asked.

## Architecture

```
app/src (TypeScript, no framework)  ── invoke("pob", {cmd, args}) ──▶
app/src-tauri/src (Rust)            ── one JSON line per message over stdin/stdout ──▶
sidecar/bridge.lua (LuaJIT)         ── plain Lua calls ──▶
vendor/PathOfBuilding-PoE2/src (PoB, untouched)
```

- **Frontend** (`app/src`):
  - `main.ts`: header, character sidebar, tabs, import dialog, autosave/restore.
  - `tree.ts`: canvas passive tree.
  - `skills.ts`: left half of the "Skills & items" tab.
  - `items.ts`: right half of that tab (slots, item versions, PoB preview with inline editing).
  - `dom.ts`: the `h()` element builder shared by the views.
  - `pobtext.ts`: renders PoB's `^N` / `^xRRGGBB` colour codes.
  - `call()` in `main.ts` queues engine calls one at a time, because the engine is single-threaded. Any response that carries `character` is a build summary and re-renders the UI.
- **Rust** (`app/src-tauri/src`):
  - `lib.rs`: starts the sidecar on first use and restarts it after a crash. Also saves and loads the build tabs (`builds.json` in the app data folder). Exports a build as XML into the folder chosen in Settings (Downloads by default).
- **Bridge** (`sidecar/bridge.lua`): loads PoB through `HeadlessWrapper.lua`. It replies `{id, ok, result|error}` to every request; mutating commands return `summary()`. stdout is reserved for the protocol, so redirect any logging to stderr.
- **PoB** (`vendor/PathOfBuilding-PoE2`) and **LuaJIT** (`sidecar/luajit-src`) are git submodules pinned to tested commits.

## Core rules

1. **Never edit `vendor/PathOfBuilding-PoE2`.** Updating PoB must stay a `git pull` in the submodule. If PoB lacks a hook, work around it in `bridge.lua`.
2. **Bridge commands reuse PoB's own logic.** Call the same handler PoB's UI control would call, so PoB's rules apply (level limits, locked weapon sets, item-granted skills, attribute defaults). Examples:
   - `slot.level:SetText(v, true)` and `checkbox.changeFunc(state)`
   - `spec:AllocNode(node)`
   - `control.selFunc(i, list[i])`
   - `build.controls.characterLevel:SetText(level, true)`
   
   Comment which PoB function a command mirrors. Don't reimplement calculations, and don't write to engine state when a PoB handler for it exists.
3. **Numbers are formatted by PoB.** Stats come from PoB's display-stat definitions through `Build:AddDisplayStatList`, one definition at a time (`displayStat()` in the bridge). To change which stats the app shows, edit `CHARACTER_STATS` or `MAIN_SKILL_STATS` in `bridge.lua`; don't hand-format values in TypeScript.
4. **Network and login live in Rust, not in the sidecar.** Headless PoB has no HTTP library (`lcurl` is stubbed) and no background scripts.
5. **No GGG OAuth with someone else's identity.** Account import happens in the PoB app itself, using PoB's own login; this app only imports XML files. Never reuse PoB's OAuth client id (`pob`), and never read the login token from PoB's `Settings.xml`. Direct GGG sign-in was built and then removed on purpose; GGG isn't accepting new OAuth apps right now.
6. **PoE2 data only.** The gem catalogue uses PoB's default gem-picker filter: no legacy gems, and none of the item- or tree-granted effects.
7. **Keep it simple.** Prefer the smallest change that works, reuse existing helpers (`h()` in `dom.ts`, `tooltipNodes()` in `pobtext.ts`, `el()` and `colored()` in `main.ts` and `pobtext.ts`), and avoid new dependencies. The frontend deliberately has no framework.

## Generated and downloaded files (git-ignored)

| Path | Created by | When |
|---|---|---|
| `sidecar/bin/` (`luajit.exe`, `lua51.dll`) | `msvcbuild.bat` in `sidecar/luajit-src/src` (see app/README.md, "Build and run") | after cloning |
| `app/public/tree-art/<version>/` | `tools/tree-art` (Rust; PoB's zstd DDS sprites → PNG + `manifest.json`) | after cloning and after PoB updates |
| `app/public/gem-icons/` | `node tools/gem-icons/fetch.mjs` (RePoE icons, matched through PoB's `gameId`) | after cloning and after PoB updates |

The UI must keep working without the generated art: the tree draws plain shapes and gems show two-letter tiles.

## Running and testing

Run commands from the repo root unless stated otherwise.

- **App:** `cd app && npm run tauri dev`. Close the app before rebuilding LuaJIT, because the running sidecar locks `sidecar/bin/luajit.exe`.
- **Type check:** `cd app && npx tsc --noEmit`
- **Rust tests:** `cd app/src-tauri && cargo test --lib`.
- **Bridge smoke test:** run from `vendor/PathOfBuilding-PoE2/src`:
  `../../../sidecar/bin/luajit.exe ../../../sidecar/bridge.lua < ../../../sidecar/smoke.jsonl`
  Expect one JSON reply per line, including clean errors for the deliberately bad lines.
- **Testing a new bridge command:** pipe JSON lines into the bridge the same way, then parse the replies with a small `node -e` script.
- **UI checks without the Tauri window:** the Vite page at `http://localhost:1420` can call the real engine if `window.__TAURI_INTERNALS__.invoke` is mocked to forward `{cmd, args}` to the sidecar over a small local HTTP shim, written in the scratchpad rather than the repo. Hidden browser panes pause `requestAnimationFrame`, so canvas checks need the pane visible.

## Windows gotchas

- `NoDefaultCurrentDirectoryInExePath` may be set. `msvcbuild.bat` runs `minilua` from the current directory, so clear the variable inside the build script.
- PowerShell 5.1 has no `&&`; use `;` with `if ($?)`.
- Git warns "LF will be replaced by CRLF" on most files; that's expected.

## Conventions

- **Comments** explain why, in one line. Mark a known limit as `shortcut: <limit>, <when to upgrade>`.
- **Bridge commands** are listed below. Update the list when you add one.
- **Commits** go on `main`, with the PoB and LuaJIT submodule pins updated deliberately and nothing generated committed. Commit or push only when asked.

## Bridge commands

`ping`, `summary`, `newBuild {className?, ascendancy?}`, `loadXml {xml,name}`, `exportXml`, `addItem {text}`, `addSkill {text}`, `setMainSkill {index}`, `setLevel {level}`, `tree` (static geometry), `toggleNode {id, attribute?}`, `setAscendancy {ascendClassId}`. Skills: `gems` (PoE2 gem catalogue), `addSkillGroup {gemId}`, `removeSkillGroup {group}`, `removeAllSkills`, `setSkillGroup {group, enabled?, set1?, set2?, label?}`, `addGem {group, gemId}`, `removeGem {group, gem}`, `setGem {group, gem, level?, quality?, enabled?}`, `setMainSkill {group, skill?}`, `setMainSkillOption {option, value}`, `skillDps` (each skill as if main), `supportSuggestions` (supports that raise the main skill's DPS), `jewelSuggestions {by}`, `runeSuggestions {id, slot, by}`, `passiveSuggestions {by}` and `itemSuggestions {id, slot, by}` (best passive paths / item stats for `damage` or `survival`), `previewSupport {group, gemId, replace?}`, `applySupport {group, gemId, replace?}`, `encounter` (each skill against a pinnacle boss and normal monsters, with its reach). Items: `itemTooltip {id | text, slot?}` (PoB preview incl. stat impact; `text` previews unsaved edits), `itemText {id}`, `saveItem {id, text}`, `addItemVersion {text}`, `copyItem {id}`, `equipItem {slot, id?}`, `deleteItem {id}`, `removeAllItems`, `affixOptions {id}` (stats the "add stat" list offers), `previewStats {slot, text | id}` (main skill stats with that item, build unchanged).
