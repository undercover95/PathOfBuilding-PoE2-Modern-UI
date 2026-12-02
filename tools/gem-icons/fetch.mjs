// Downloads PoE2 gem icons from the RePoE data export (https://repoe-fork.github.io/poe2/) into
// app/public/gem-icons/ and writes manifest.json: { "<PoB gem id>": "<file>.webp" }.
// Gems are matched through PoB's `gameId` (the game's metadata id), which RePoE uses as its key.
// Usage (from the repo root): node tools/gem-icons/fetch.mjs
// Re-run after updating PoB or after a game patch; existing icons are kept.

import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { join } from "node:path";

const REPOE = "https://repoe-fork.github.io/poe2/";
const GEMS_LUA = "vendor/PathOfBuilding-PoE2/src/Data/Gems.lua";
const OUT = "app/public/gem-icons";
const CONCURRENCY = 8;

// RePoE keys mix "Items/Gem/" and "Items/Gems/" and letter case
const norm = (id) => id.toLowerCase().replace("/items/gem/", "/items/gems/");

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  // PoB gem id -> gameId, read from PoB's generated data file
  const lua = await readFile(GEMS_LUA, "utf8");
  const pobGems = [...lua.matchAll(/^\t\["([^"]+)"\] = \{[^]*?gameId = "([^"]+)"/gm)].map(([, id, gameId]) => ({ id, gameId }));
  if (!pobGems.length) throw new Error(`no gems found in ${GEMS_LUA}`);

  const load = async (file) => {
    const res = await fetch(REPOE + file);
    if (!res.ok) throw new Error(`RePoE ${file}: HTTP ${res.status}`);
    return new Map(Object.entries(await res.json()).map(([k, v]) => [norm(k), v]));
  };
  const skillGems = await load("skill_gems.json");
  // Lineage supports have no skill icon in skill_gems.json; the game shows their item art instead
  const baseItems = await load("base_items.json");
  const iconOf = (gameId) =>
    [skillGems.get(norm(gameId))?.icon_dds_file, baseItems.get(norm(gameId))?.visual_identity?.dds_file].find(
      (p) => typeof p === "string" && /[^/]\.dds$/i.test(p), // skip empty/malformed paths like "4k/"
    );

  // "Art/2DArt/SkillIcons/4k/SorceressIceNova.dds" -> url ".../SorceressIceNova.webp", file "SkillIcons_4k_SorceressIceNova.webp"
  const manifest = {};
  const downloads = new Map();
  const missing = [];
  for (const { id, gameId } of pobGems) {
    const dds = iconOf(gameId);
    if (!dds) {
      missing.push(id);
      continue;
    }
    const path = dds.replace(/\.dds$/i, "");
    const file = path.replace(/^Art\/2DArt\//i, "").replace(/[^A-Za-z0-9_-]+/g, "_") + ".webp";
    manifest[id] = file;
    downloads.set(file, REPOE + path + ".webp");
  }

  await mkdir(OUT, { recursive: true });
  const queue = [...downloads];
  let fetched = 0;
  const failed = [];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const [file, url] = item;
        const target = join(OUT, file);
        if (await exists(target)) continue;
        const r = await fetch(url);
        if (!r.ok) {
          failed.push(`${url} (HTTP ${r.status})`);
          continue;
        }
        await writeFile(target, Buffer.from(await r.arrayBuffer()));
        fetched++;
      }
    }),
  );
  // drop manifest entries whose download failed, so the UI falls back to its lettered tile
  for (const [id, file] of Object.entries(manifest)) {
    if (!(await exists(join(OUT, file)))) delete manifest[id];
  }
  await writeFile(join(OUT, "manifest.json"), JSON.stringify(manifest));

  console.log(`PoB gems: ${pobGems.length}, with icon: ${Object.keys(manifest).length}, icon files: ${downloads.size} (${fetched} downloaded now)`);
  if (missing.length) console.log(`No RePoE icon for ${missing.length}: ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? ", …" : ""}`);
  if (failed.length) {
    console.log(`Failed downloads (${failed.length}): ${failed.slice(0, 5).join(", ")}`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
