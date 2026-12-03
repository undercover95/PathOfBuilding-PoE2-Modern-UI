// Writes app/public/item-art/map.json: which RePoE art file shows each item base and each unique.
// Only the small name -> art-path map is generated here; the images themselves are loaded on demand
// by the app (and cached there). Usage, from the repo root: node tools/item-art/map.mjs
// Re-run after a game patch, when new bases or uniques appear.

import { mkdir, writeFile } from "node:fs/promises";

const REPOE = "https://repoe-fork.github.io/poe2/";
const OUT = "app/public/item-art";

async function load(file) {
  const res = await fetch(REPOE + file);
  if (!res.ok) throw new Error(`RePoE ${file}: HTTP ${res.status}`);
  return res.json();
}

// "Art/2DItems/Rings/Basetypes/IronRing.dds" -> "Art/2DItems/Rings/Basetypes/IronRing" (the app adds .webp)
const artPath = (dds) => (typeof dds === "string" && /[^/]\.dds$/i.test(dds) ? dds.replace(/\.dds$/i, "") : undefined);

async function main() {
  const [baseItems, uniques] = await Promise.all([load("base_items.json"), load("uniques.json")]);

  const bases = {};
  for (const item of Object.values(baseItems)) {
    const path = artPath(item?.visual_identity?.dds_file);
    if (item?.name && path && item.release_state !== "unreleased" && !(item.name in bases)) bases[item.name] = path;
  }
  const uniqueArt = {};
  for (const u of Array.isArray(uniques) ? uniques : Object.values(uniques)) {
    const path = artPath(u?.visual_identity?.dds_file);
    if (u?.name && path && !u.is_alternate_art && !(u.name in uniqueArt)) uniqueArt[u.name] = path;
  }
  if (!Object.keys(bases).length) throw new Error("no base art found; RePoE format may have changed");

  await mkdir(OUT, { recursive: true });
  await writeFile(`${OUT}/map.json`, JSON.stringify({ source: REPOE, bases, uniques: uniqueArt }));
  console.log(`item art map: ${Object.keys(bases).length} bases, ${Object.keys(uniqueArt).length} uniques -> ${OUT}/map.json`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
