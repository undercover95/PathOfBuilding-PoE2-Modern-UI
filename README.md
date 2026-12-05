# Path of Building PoE2 Modern UI

A simpler, in-game-looking desktop interface for planning **Path of Exile 2** characters. All numbers come from [Path of Building PoE2](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2): the app runs its unmodified calculation engine in the background and puts a new UI on top, aimed at players who find PoB overwhelming.

An unofficial fan project, not affiliated with Grinding Gear Games or the Path of Building community. Game art belongs to Grinding Gear Games.

![Passive tree with suggestions](docs/screenshots/passive-tree.jpg)

## Pros and cons

| Pros | Cons |
|---|---|
| Same calculations as Path of Building, which stays untouched | No installer yet: you build it from source |
| Much less to learn: one screen for stats, tree, skills and items | Only built and run on Windows |
| Says what to do next: passives, supports, stats, runes and jewels | Far fewer options than PoB, including most calculation settings |
| Looks like the game: ascendancy art, gem icons, equipment layout | Path of Exile 2 only |
| Works with PoB build files, both import and export | No share codes and no direct account import |
| Never reads your account login | The tree has no search or jewel socketing |

## Features

### Start a build

Create a new character or import a PoB XML file. Several builds stay open as tabs and are saved automatically.

![Start screen](docs/screenshots/start.jpg)

Pick a class and see both of its ascendancy trees side by side.

![New character screen](docs/screenshots/new-character.jpg)

### Passive tree and performance

- Click nodes to allocate them; drag to pan and scroll to zoom.
- **Next suggested passives** and **Jewel stats to look for**, ranked for damage or survival.
- Character stats, resistances, defence and recovery on the left.
- **Performance** on the right: full DPS, hardest hitting skill, largest area, most projectiles and the biggest hit you survive.

See the picture at the top.

### Skills and items

- Skills and support gems laid out as in game, with DPS per skill and per weapon set.
- Suggested supports for your main skill: click to compare, double-click to apply.
- Equipment slots with item art and rune sockets.

![Skills and items](docs/screenshots/skills-and-items.jpg)

### Item editor

- Keep several versions of an item per slot, and paste an item from the game or a trade site to see if it is an upgrade.
- Edit stat values, add stats from a searchable list and change runes, with the effect shown before saving.
- Suggestions for the stats and runes that would help most.

![Item editor](docs/screenshots/item-editor.jpg)

### Settings and export

Choose the text size and the folder **Export to XML file** saves to. The status bar shows which PoB version does the calculations; the app's own version is in the top bar.

![Settings](docs/screenshots/settings.jpg)

## Credits

- [Path of Building PoE2](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2) by the Path of Building Community (MIT): the calculation engine, game data and passive tree art.
- [RePoE](https://repoe-fork.github.io/poe2/): gem icons and item pictures.
- [LuaJIT](https://luajit.org/) (MIT): runs the engine.
- [Tauri](https://tauri.app/): the desktop shell.

Game art and data belong to Grinding Gear Games.

## Build and run

Windows only. You need Node.js, Rust and the VS 2019 (or newer) C++ Build Tools.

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

The Tauri app (`app/`) talks to PoB's engine (`vendor/PathOfBuilding-PoE2`, unmodified) running headless in LuaJIT through `sidecar/bridge.lua`. See [AGENTS.md](AGENTS.md) for the code layout and bridge commands.

Builds are saved automatically to `%APPDATA%\dev.poe2modernui.app\builds.json`.
