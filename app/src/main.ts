import { itemArtUrl } from "./itemart";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { TreeView, type TreeData, type TreeState } from "./tree";
import { colored, stripCodes } from "./pobtext";
import { explain, h, keepOpenOnHover, wheelScrolls } from "./dom";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { SkillsView, Popover, type SkillGroup, type MainSkill, type StatRow } from "./skills";
import { ItemsView, type Equipment } from "./items";
import { Builds } from "./builds";
import { classPicker } from "./classpicker";
import { renderWarnings } from "./warnings";
import { popup } from "./popup";
import { scheduleEncounter } from "./encounter";
import { scheduleSuggestions } from "./suggestions";
import { Advisor, gain } from "./advisor";
import { renderFacts, renderSurvival, type Fact, type MaxHit } from "./survival";

type Summary = {
  tree: TreeState;
  className: string;
  league?: string;
  maxHits?: MaxHit[];
  facts?: Fact[];
  enemy?: string; // who PoB calculates against
  recovery?: { label: string; value: string; help: string }[];
  ascendClassName: string;
  level: number;
  character: StatRow[];
  mainSkillStats: StatRow[];
  minionStats?: StatRow[];
  treeStats: StatRow[];
  resistSources?: Record<string, { source: string; value: number }[]>;
  warnings: string[];
  equipment: Equipment;
  skills: SkillGroup[];
  mainSkill: MainSkill;
  removedDuplicates?: number; // set by loadXml when it dropped repeated skill groups

};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $("status");

let treeView: TreeView;
let skillsView: SkillsView;
let itemsView: ItemsView;
let treeData: TreeData | undefined;
let treeFiles: Record<string, string> = {}; // art name -> file in /tree-art/<version>/

/** The portrait PoB draws in the middle of the tree, for the build tabs. */
function classArtUrl(className?: string, ascendClassName?: string) {
  const cls = treeData?.classes.find((c) => c.name === className);
  const art = cls && treeData!.art.classes[String(cls.id)];
  if (!art) return;
  const asc = cls.ascendancies.find((a) => a.name === ascendClassName);
  const file = treeFiles[(asc && art.ascImages[String(asc.id)]) || art.image];
  return file && `/tree-art/${treeData!.version}/${file}`;
}
let treeVersion: string | undefined;
let current: Summary | undefined;
let builds: Builds;

/** A portrait and a name, for the places an ascendancy is chosen. */
function artChoice(label: string, art: string | undefined) {
  return [art ? h("img", { src: art, alt: "", draggable: false }) : "", h("span", {}, label)];
}

function renderClassSelects() {
  if (!treeData || !current) return;
  const t = current.tree;
  const cls = treeData.classes.find((c) => c.id === t.classId);
  const name = cls?.ascendancies.find((a) => a.id === t.ascendClassId)?.name ?? "None";
  $("ascendancy").replaceChildren(...artChoice(name, classArtUrl(cls?.name, name)));
  $("ascendancy").ariaLabel = `Ascendancy: ${name}`;
}

/** Element builder for the sidebar; text is always set as textContent or PoB-coloured spans. */
function el(tag: string, className: string, ...children: (Node | string)[]) {
  const e = document.createElement(tag);
  e.className = className;
  e.append(...children);
  return e;
}

/** Hover text for the character sidebar: what each stat means, in plain words. */
// Element glyphs for the resistance rows (static, trusted markup), coloured by the row's class.
const RES_ICONS: Record<string, string> = {
  fire: '<path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2.5 1.5-4 2.5-5 .3 1.6 1 2.6 2 3 0-3 .5-5.5.5-8z"/>',
  cold: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/><path d="M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5"/>',
  lightning: '<path d="M13 3L5 14h6l-1 7 8-11h-6l1-7z"/>',
  chaos: '<circle cx="12" cy="12" r="8"/><path d="M12 4a4 4 0 0 1 0 8 4 4 0 0 0 0 8"/><circle cx="12" cy="8" r="1"/><circle cx="12" cy="16" r="1"/>',
};

function resIcon(name: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = RES_ICONS[name] ?? "";
  return svg;
}

const CHARACTER_HELP: Record<string, string> = {
  FullDPS: "Combined damage per second of every skill counted in Full DPS.",
  Life: "Your life. You die when it reaches 0.",
  EnergyShield: "A protective layer on top of life: damage is taken from energy shield first. It recharges after a short time without taking damage.",
  Mana: "Spent to use most skills.",
  Ward: "Runic ward: an extra protective pool that absorbs damage.",
  Spirit: "Reserved by persistent skills such as auras, heralds, buffs and minions. Shown as unreserved / total.",
  FireResist: "Reduces fire damage you take by this percentage. Capped at 75% unless raised; red means below 0%.",
  ColdResist: "Reduces cold damage you take by this percentage. Capped at 75% unless raised; red means below 0%.",
  LightningResist: "Reduces lightning damage you take by this percentage. Capped at 75% unless raised; red means below 0%.",
  ChaosResist: "Reduces chaos damage you take by this percentage. Capped at 75% unless raised.",
  Evasion: "Gives a chance to evade enemy hits entirely.",
  Armour: "Reduces physical damage from hits. Works best against many small hits, less against one big hit.",
  TotalEHP: "Effective hit pool: roughly how much raw damage you can take before dying, after your defences.",
  EffectiveMovementSpeedMod: "How much faster or slower you move than normal.",
  Attributes: "Strength / Dexterity / Intelligence: needed to equip items and gems, and each grants small bonuses.",
  LifeRegenRecovery: "Life regenerated per second.",
  ManaRegenRecovery: "Mana regenerated per second.",
  EnergyShieldRegenRecovery: "Energy shield regenerated per second (separate from its recharge).",
  NetLifeRegen: "Life recovered per second after life drains and costs are subtracted.",
  "Spec:LifeInc": "Total increased maximum life from allocated passives.",
  "Spec:ManaInc": "Total increased maximum mana from allocated passives.",
  "Spec:EnergyShieldInc": "Total increased energy shield from allocated passives.",
  "Spec:EvasionInc": "Total increased evasion rating from allocated passives.",
  "Spec:ArmourInc": "Total increased armour from allocated passives.",
};

/**
 * Slim character sidebar: resources, resistances, a few defences and attributes.
 * Values are PoB-formatted (and coloured, e.g. uncapped resistances); a stat PoB hides (zero) is skipped.
 */
// One popover for the resistance rows: where the value comes from, item names in their rarity colour.
const resPop = h("div", { className: "tooltip res-pop", hidden: true, role: "tooltip" });
const resKeep = keepOpenOnHover(resPop, () => (resPop.hidden = true));
document.body.append(resPop);

function attachResPopover(tile: HTMLElement, key: string, label: string) {
  const show = () => {
    resKeep.stay();
    // flat bonuses; their sum includes any amount over the cap
    const sources = current?.resistSources?.[key] ?? [];
    const total = sources.reduce((sum, x) => sum + x.value, 0);
    const signed = (v: number) => `${v > 0 ? "+" : ""}${v}%`;
    const rarity = (name: string) => current?.equipment.items.find((i) => i.name === name)?.rarity.toLowerCase() ?? "";
    resPop.replaceChildren(
      h("strong", {}, `${label} resistance`),
      h("p", { className: "muted small" }, CHARACTER_HELP[key]),
      h(
        "table",
        {},
        ...sources.map((x) => h("tr", {}, h("td", { className: x.value < 0 ? "minus" : "" }, signed(x.value)), h("td", { className: rarity(x.source) }, x.source))),
        h("tr", { className: "total" }, h("td", {}, `${total}%`), h("td", {}, "Total")),
      ),
    );
    resPop.hidden = false;
    // right of the tile, kept inside the window
    const r = tile.getBoundingClientRect();
    resPop.style.left = `${Math.max(8, Math.min(r.right + 8, window.innerWidth - resPop.offsetWidth - 8))}px`;
    resPop.style.top = `${Math.max(8, Math.min(r.top, window.innerHeight - resPop.offsetHeight - 8))}px`;
  };
  tile.tabIndex = 0; // reachable by keyboard too
  tile.addEventListener("mouseenter", show);
  tile.addEventListener("focus", show);
  tile.addEventListener("mouseleave", resKeep.leave);
  tile.addEventListener("blur", resKeep.leave);
  wheelScrolls(tile, resPop);
}

/** A label/value pair for a <dl>, both showing the stat's explanation on hover. */
function helpRow(key: string, label: string, ...value: (Node | string)[]) {
  const dt = el("dt", "", label), dd = el("dd", "", ...value);
  dt.title = dd.title = CHARACTER_HELP[key] ?? "";
  return [dt, dd];
}

/** Full DPS heads the Performance group; hidden when PoB has none. */
function renderFullDps(rows: StatRow[]) {
  const root = $("full-dps"), dps = rows.find((r) => r.key === "FullDPS");
  root.hidden = !dps;
  if (!dps) return root.replaceChildren();
  const card = h("article", { className: "fact card" }, h("span", { className: "fact-label card-label" }, "Full DPS"), h("span", { className: "fact-value" }, h("b", {}, colored(dps.value))));
  explain(card, CHARACTER_HELP.FullDPS);
  root.replaceChildren(card);
}

function renderCharacter(rows: StatRow[], more?: Summary["recovery"]) {
  resPop.hidden = true; // its tile is about to be replaced
  const stat = (key: string) => rows.find((r) => r.key === key);
  const value = (key: string) => colored(stat(key)?.value ?? "");
  const root = $("character");
  root.replaceChildren();

  const main = el("dl", "char-list");
  for (const [key, label] of [["Life", "Life"], ["EnergyShield", "Energy shield"], ["Mana", "Mana"], ["Ward", "Runic ward"]]) {
    if (stat(key)) main.append(...helpRow(key, label, value(key)));
  }
  if (stat("Spirit")) {
    // unreserved / total; PoB hides "unreserved" when nothing is reserved
    main.append(...helpRow("Spirit", "Spirit", stat("SpiritUnreserved") ? value("SpiritUnreserved") : value("Spirit"), " / ", value("Spirit")));
  }
  root.append(main);

  const res = el("dl", "char-list");
  for (const [key, cls, label] of [["FireResist", "fire", "Fire"], ["ColdResist", "cold", "Cold"], ["LightningResist", "lightning", "Lightning"], ["ChaosResist", "chaos", "Chaos"]]) {
    const over = stat(key)?.over;
    const r = el("div", `res ${cls}`, el("dt", "res-label", resIcon(cls), label), el("dd", "", el("strong", "", value(key)), over ? el("span", "over", colored(over)) : ""));
    attachResPopover(r, key, label);
    res.append(r);
  }
  root.append(el("h3", "", "Resistances"), res);

  const list = el("dl", "char-list");
  for (const [key, label] of [["Evasion", "Evasion rating"], ["Armour", "Armour"], ["TotalEHP", "Effective HP"], ["EffectiveMovementSpeedMod", "Movement speed"]]) {
    if (stat(key)) list.append(...helpRow(key, label, value(key)));
  }
  if (stat("Str") || stat("Dex") || stat("Int")) {
    list.append(...helpRow("Attributes", "Str / Dex / Int", value("Str"), " / ", value("Dex"), " / ", value("Int")));
  }
  root.append(el("h3", "", "Defence"), list);

  // per-second recovery; PoB hides a row that is zero (e.g. ES regen without energy shield)
  const recovery = el("dl", "char-list");
  for (const [key, label] of [["LifeRegenRecovery", "Life regen"], ["ManaRegenRecovery", "Mana regen"], ["EnergyShieldRegenRecovery", "ES regen"], ["NetLifeRegen", "Net life recovery"]]) {
    if (!stat(key)) continue;
    // life and mana regen also as a share of the maximum pool per second
    const pool = key === "LifeRegenRecovery" ? "Life" : key === "ManaRegenRecovery" ? "Mana" : "";
    const num = (k: string) => Number(stripCodes(stat(k)?.value ?? "").split(",").join(""));
    const share = pool ? (num(key) / num(pool)) * 100 : NaN;
    recovery.append(...helpRow(key, label, value(key), Number.isFinite(share) ? el("span", "over", `(${share.toFixed(1)}%)`) : ""));
  }
  // an empty Lua table arrives as {}
  for (const r of Array.isArray(more) ? more : []) {
    const dt = el("dt", "", r.label), dd = el("dd", "", r.value);
    dt.title = dd.title = r.help;
    recovery.append(dt, dd);
  }
  if (recovery.childElementCount) root.append(el("h3", "", "Recovery"), recovery);
}

/** What the passive tree alone contributes, from PoB's tree-only output stats (zeros are hidden by PoB). */
function renderTreeStats(rows: StatRow[]) {
  const root = $("tree-stats");
  root.replaceChildren(
    ...(rows.length
      ? [
        el("h3", "", "Stats from the tree"),
        ...rows.map((r) =>
          Object.assign(el("div", "stat", el("span", "muted small", stripCodes(r.label).replace(/:\s*$/, "")), el("strong", "", colored(r.value))), { title: CHARACTER_HELP[r.key] ?? "" }),
        ),
      ]
      : []),
  );
}

type PassiveRow = { id: number; name: string; gain: number; points: number; path: number[] };
const passives = new Advisor<PassiveRow>((by) => call("passiveSuggestions", { by }, true), drawPassives);
type JewelRow = { name: string; gain: number; bases: string[] }; // a stat to look for on a new jewel
const jewels = new Advisor<JewelRow>((by) => call("jewelSuggestions", { by }, true), drawPassives);
let picked: PassiveRow | undefined;

function drawPassives() {
  const blocks = [passives.block("Next suggested passives", passiveCard), jewels.block("Jewel stats to look for", jewelCard, 3, true)];
  for (const block of blocks) block.classList.add("card");
  $("tree-advice").replaceChildren(...blocks);
}

function jewelCard(row: JewelRow) {
  // one picture per jewel that can roll the stat, on the left
  const art = h("span", { className: `jewel-art${row.bases.length > 1 ? " many" : ""}` });
  for (const base of row.bases) {
    const img = h("img", { alt: "", draggable: false });
    art.append(img); // in place now, so the order doesn't depend on which loads first
    itemArtUrl(base, base, false).then((url) => url && (img.src = url));
  }
  return h("div", { className: "suggestion card jewel-stat" }, art, h("strong", {}, row.name), gain(row), h("span", { className: "muted" }, row.bases.join(", ")));
}

/** Pointing at a path shows it on the tree; a double-click (or Enter twice) allocates it. */
function passiveCard(row: PassiveRow) {
  const card = h("button", { type: "button", className: `suggestion card${picked === row ? " selected" : ""}`, ariaPressed: String(picked === row) }, h("strong", {}, row.name), gain(row), h("span", { className: "muted" }, `${row.points} point${row.points === 1 ? "" : "s"} · double-click to take`));
  const show = () => treeView.highlight(row.path);
  const hide = () => treeView.highlight(picked?.path);
  const take = () => {
    card.disabled = true;
    call("toggleNode", { id: row.id }).catch(() => { });
  };
  card.onmouseenter = card.onfocus = show;
  card.onmouseleave = card.onblur = hide;
  card.onclick = (e) => {
    if (e.detail === 0 && picked === row) return take();
    if (e.detail === 2) return; // the double-click takes it
    picked = picked === row ? undefined : row; // a second click lets go
    // marked in place: redrawing would replace the card before a double-click lands
    for (const other of card.parentElement!.querySelectorAll(".suggestion")) {
      other.classList.toggle("selected", other === card && picked === row);
      other.setAttribute("aria-pressed", String(other === card && picked === row));
    }
    treeView.highlight(picked?.path);
  };
  card.ondblclick = take;
  return card;
}

declare const __POB_VERSION__: string; // set by vite.config.ts
declare const __APP_VERSION__: string;

let wantedLevel: number | undefined; // typed or stepped to, not yet calculated

function render(s: Summary) {
  picked = undefined;
  passives.clear();
  jewels.clear();
  drawPassives();
  current = s;
  builds.changed(s);
  $<HTMLInputElement>("level").value = String(wantedLevel ?? s.level); // an older answer must not rewind the field
  $("points").textContent = `${s.tree.used} passives · ${s.tree.ascUsed} ascendancy`;
  if (s.tree.version !== treeVersion) {
    // first load, or a build on another tree version was opened
    treeVersion = s.tree.version;
    call("tree").then(async (t) => {
      treeData = t as TreeData;
      treeFiles = await fetch(`/tree-art/${treeData.version}/manifest.json`).then((r) => r.json()).catch(() => ({}));
      builds.draw();
      treeView.setData(treeData);
      renderClassSelects();
    }).catch(() => { });
  }
  renderClassSelects();
  $("class-name").textContent = s.className;
  $("league").textContent = s.league ? `League: ${s.league}` : "";
  treeView.setState(s.tree);

  renderCharacter(s.character, s.recovery);
  renderFullDps(s.character);
  renderTreeStats(s.treeStats);

  renderWarnings($("warnings"), s.warnings);
  scheduleSuggestions(call, (advice) => skillsView.setAdvice(advice));
  scheduleEncounter($("encounter"), call);
  renderSurvival($("survival"), s.maxHits);
  renderFacts($("facts"), s.facts);
  const assumes = s.enemy ? `Calculated against ${s.enemy}.` : "";
  // the bossing and clearing cards pick their own enemies and say so
  $("enemy-note").textContent = assumes && `Calculated against ${s.enemy}, unless a card says otherwise.`;

  skillsView.render(s.skills, s.mainSkill, s.mainSkillStats, s.minionStats, assumes);
  itemsView.render(s.equipment);
}

/** Status text when loading a build dropped repeated skill groups (see removeDuplicateSkillGroups in the bridge). */
function duplicatesNote(result: unknown) {
  const n = (result as Summary | undefined)?.removedDuplicates;
  return n ? `Removed ${n} duplicate skill group${n === 1 ? "" : "s"} (the build was imported more than once)` : undefined;
}

let busy = Promise.resolve();

/**
 * Serialise calls so the UI never races the single-threaded engine.
 * `quiet` calls (background refreshes like per-skill DPS) don't touch the status bar or busy state.
 */
function call(cmd: string, args?: Record<string, unknown>, quiet = false): Promise<unknown> {
  const run = async () => {
    if (!quiet) {
      document.body.classList.add("busy");
      statusEl.textContent = "Calculating…";
    }
    try {
      const t = performance.now();
      const result = await invoke("pob", { cmd, args });
      if (result && typeof result === "object" && "character" in result) render(result as Summary);
      if (!quiet) {
        statusEl.textContent = duplicatesNote(result) ?? `Ready · ${cmd} took ${Math.round(performance.now() - t)} ms`;
        statusEl.classList.remove("error");
      }
      return result;
    } catch (e) {
      statusEl.textContent = String(e).replace(/^.*?bridge\.lua:\d+: /, ""); // drop the Lua location prefix
      statusEl.classList.add("error");
      throw e;
    } finally {
      if (!quiet) document.body.classList.remove("busy");
    }
  };
  const p = busy.then(run, run);
  busy = p.then(() => undefined, () => undefined);
  return p;
}

function showError(message: string) {
  statusEl.textContent = message;
  statusEl.classList.add("error");
}

async function showExported(path: string) {
  const picked = await popup("Build exported", `Saved to ${path}`, [
    { value: "", label: "Close" },
    { value: "show", label: "Show in folder", kind: "primary" },
  ]);
  if (picked === "show") await revealItemInDir(path).catch((e) => showError(`Couldn't open the folder: ${e}`));
}

// ---- Text size: the window's zoom (like Ctrl+= in a browser) scales all text and controls together,
// and canvases stay sharp. Saved in the app's settings.json (Rust load_settings / save_setting).
async function setupUiScale() {
  const select = $<HTMLSelectElement>("ui-scale");
  // a window narrower than 1440px shows everything a little smaller, down to 85%, on top of the chosen size
  let zoom = 1;
  const apply = () => {
    const width = window.innerWidth * zoom; // as it would be unzoomed
    const next = Number(select.value) * Math.max(0.85, Math.min(1, Math.round((width / 1440) * 20) / 20));
    getCurrentWebview().setZoom(next).then(() => (zoom = next), (e) => console.warn("zoom failed:", e));
  };
  let resizing = 0;
  window.addEventListener("resize", () => {
    clearTimeout(resizing);
    resizing = window.setTimeout(apply, 200);
  });
  select.onchange = () => {
    apply();
    invoke("save_setting", { key: "uiScale", value: Number(select.value) }).catch((e) => console.warn("couldn't save text size:", e));
  };
  const settings = await invoke<{ uiScale?: number }>("load_settings").catch(() => ({}) as { uiScale?: number });
  const saved = String(settings.uiScale ?? "");
  if ([...select.options].some((o) => o.value === saved)) select.value = saved;
  apply();
}

window.addEventListener("DOMContentLoaded", () => {
  setupUiScale();
  // either sidebar folds to a thin strip; remembered for next time
  for (const button of document.querySelectorAll<HTMLButtonElement>(".side-toggle")) {
    const side = button.dataset.side!;
    const name = side === "left" ? "character" : "performance";
    const set = (closed: boolean) => {
      document.querySelector("main")!.classList.toggle(`${side}-closed`, closed);
      button.textContent = closed === (side === "left") ? "»" : "«";
      button.title = `${closed ? "Show" : "Hide"} the ${name} sidebar`;
      button.ariaLabel = button.title;
      button.ariaExpanded = String(!closed);
      localStorage.setItem(`${side}Closed`, closed ? "1" : "");
    };
    button.onclick = () => set(button.ariaExpanded === "true");
    set(!!localStorage.getItem(`${side}Closed`));
  }
  const showExportDir = (dir?: string | null) => {
    $("export-dir").textContent = dir || "Downloads";
    $("export-reset").hidden = !dir;
  };
  const settingFailed = (e: unknown) => showError(`Couldn't change the setting: ${e}`);
  $("open-settings").onclick = async () => {
    const settings = await invoke<{ exportDir?: string | null }>("load_settings").catch(() => ({ exportDir: undefined }));
    showExportDir(settings.exportDir);
    $<HTMLDialogElement>("settings-dialog").showModal();
  };
  $("export-choose").onclick = () => invoke<string | null>("pick_export_folder").then((dir) => dir && showExportDir(dir), settingFailed);
  $("export-reset").onclick = () => invoke("save_setting", { key: "exportDir", value: null }).then(() => showExportDir(), settingFailed);
  // attribute nodes get PoB's default attribute (Strength), as when no attribute hotkey is held
  treeView = new TreeView($<HTMLCanvasElement>("tree"), $("tree-tooltip"), (node) => {
    call("toggleNode", { id: node.id }).catch(() => { });
  });
  $("fit-tree").onclick = () => treeView.fit();
  skillsView = new SkillsView($("skills-view"), call);
  itemsView = new ItemsView($("items-view"), call, (args) => skillsView.preview(args));

  for (const tab of document.querySelectorAll<HTMLButtonElement>("[role=tab]")) {
    tab.onclick = () => {
      for (const t of document.querySelectorAll<HTMLButtonElement>("[role=tab]")) {
        const on = t === tab;
        t.setAttribute("aria-selected", String(on));
        $(`tab-${t.dataset.tab}`).hidden = !on;
      }
      if (tab.dataset.tab === "gear") skillsView.scheduleDps();
    };
  }

  const ascPicker = new Popover();
  $("ascendancy").onclick = () => {
    const t = current?.tree;
    const cls = treeData?.classes.find((c) => c.id === t?.classId);
    if (!t || !cls) return;
    const rows = cls.ascendancies.map((a) =>
      h("button", {
        type: "button", className: `art-choice${a.id === t.ascendClassId ? " on" : ""}`, ariaPressed: String(a.id === t.ascendClassId),
        onclick: () => (ascPicker.close(), void call("setAscendancy", { ascendClassId: a.id }).catch(() => { })),
      }, ...artChoice(a.name, classArtUrl(cls.name, a.name))));
    ascPicker.open($("ascendancy"), ...rows);
    (rows.find((r) => r.classList.contains("on")) ?? rows[0])?.focus();
  };

  // a tab that isn't started yet shows the start choices instead of the tree and skills
  const show = (started: boolean) => {
    $("start").hidden = started;
    $<HTMLDialogElement>("class-dialog").close();
    $("build-bar").hidden = !started;
    document.querySelector("main")!.hidden = !started;
    if (!started && !statusEl.classList.contains("error")) statusEl.textContent = "Ready";
  };
  builds = new Builds($("builds"), call, () => itemsView.leave(), show, showError, $<HTMLInputElement>("build-name"), classArtUrl);
  builds.init();
  $("delete-build").onclick = () => void builds.closeActive();

  const classDialog = $<HTMLDialogElement>("class-dialog");
  $("class-close").onclick = () => classDialog.close();
  $("start-new").onclick = async () => {
    // shortcut: the engine's current tree, which is an old one if the last build opened was old
    const data = (await call("tree").catch(() => undefined)) as TreeData | undefined;
    if (!data) return;
    classDialog.showModal(); // before drawing, so the canvases have a size
    await classPicker($("start-classes"), data, (className, ascendancy) => (classDialog.close(), void builds.start(undefined, undefined, className, ascendancy)));
  };
  $("pob-version").textContent = `PoB v${__POB_VERSION__}`;
  $("app-version").textContent = `v${__APP_VERSION__}`;

  $<HTMLInputElement>("open-file").onchange = async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) await builds.start(await file.text(), file.name.replace(/\.xml$/i, ""));
  };

  $("export").onclick = async () => {
    const xml = await call("exportXml").catch(() => null);
    if (typeof xml !== "string") return;
    try {
      const path = await invoke<string>("export_xml", { name: $<HTMLInputElement>("build-name").value, xml });
      void showExported(path);
    } catch (e) {
      showError(`Couldn't export the build: ${e}`);
    }
  };

  // every arrow step is a change and each takes a full recalculation: send only where the steps stop
  const level = $<HTMLInputElement>("level");
  let levelTimer = 0;
  const sendLevel = () => {
    clearTimeout(levelTimer);
    levelTimer = 0;
    const sent = wantedLevel;
    call("setLevel", { level: sent })
      .catch(() => { })
      .finally(() => {
        if (wantedLevel !== sent) return; // a newer step is on its way
        wantedLevel = undefined;
        if (current) level.value = String(current.level); // what the engine accepted
      });
  };
  level.onchange = () => {
    wantedLevel = Number(level.value);
    clearTimeout(levelTimer);
    levelTimer = window.setTimeout(sendLevel, 350);
  };
  // leaving the field (say, for another build) must not apply the level there
  level.onblur = () => levelTimer && sendLevel();

});
