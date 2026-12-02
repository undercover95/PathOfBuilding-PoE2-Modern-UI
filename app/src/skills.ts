// Skills tab (in-game style skill rows with support sockets) and the sidebar main-skill panel.
// All edits go to bridge commands that drive PoB's own SkillsTab / sidebar controls.
// Gem icons come from /gem-icons (tools/gem-icons/fetch.mjs); hover text is PoB's own gem tooltip.

import { colored, stripCodes } from "./pobtext";

export type Attr = "str" | "dex" | "int";

export type Gem = {
  index: number;
  name: string;
  gemId?: string;
  level: number;
  quality: number;
  maxLevel?: number;
  enabled: boolean;
  support: boolean;
  attr?: Attr;
  error?: string;
};

export type SkillGroup = {
  index: number;
  label: string;
  customLabel?: string;
  enabled: boolean;
  includeInFullDPS: boolean;
  main: boolean;
  mainActiveSkill: number;
  activeSkills: string[];
  source?: string; // set when an item grants the skill
  set1: boolean;
  set2: boolean;
  gems: Gem[];
};

type Dropdown = { options: string[]; selected: number; enabled: boolean };

export type MainSkill = {
  group: number;
  statSet?: Dropdown;
  part?: Dropdown;
  stages?: number;
  mines?: number;
  minion?: Dropdown;
  minionSkill?: Dropdown;
};

type CatalogGem = { id: string; name: string; support: boolean; attr?: Attr; type?: string; tags?: string; maxLevel?: number; lineage?: boolean };
type Call = (cmd: string, args?: Record<string, unknown>, quiet?: boolean) => Promise<unknown>;

/** Tiny element builder: h("div", { className: "x" }, child, "text"). Text is always set as textContent. */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { dataset?: Record<string, string> } = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const { dataset, ...rest } = props;
  const el = Object.assign(document.createElement(tag), rest);
  if (dataset) Object.assign(el.dataset, dataset);
  for (const c of children) if (c) el.append(c);
  return el;
}

const fmt = (n: number) => (n >= 100 ? Math.round(n).toLocaleString() : n.toFixed(1));

/** Two-letter glyph for a gem tile/socket in place of game art: "Fire Attunement" -> "FA", "Pierce I" -> "PI". */
function glyph(name: string) {
  const words = name.replace(/[^A-Za-z ]/g, "").split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2)).toUpperCase();
}

/** One line of PoB's gem tooltip (bridge command gemTooltip). */
type TipLine = { text?: string; title?: boolean; italic?: boolean; sep?: boolean };
type Tip = { lines: TipLine[]; lineage?: boolean };

/** Icons downloaded by tools/gem-icons/fetch.mjs, keyed by PoB gem id. Missing icons fall back to letters. */
const gemIcons: Promise<Record<string, string>> = fetch("/gem-icons/manifest.json")
  .then((r) => (r.ok ? r.json() : {}))
  .catch(() => ({}));
let iconFiles: Record<string, string> = {};
gemIcons.then((m) => (iconFiles = m));
const iconUrl = (gemId?: string) => (gemId && iconFiles[gemId] ? `/gem-icons/${iconFiles[gemId]}` : undefined);

/** Gem art if we have it, else the two-letter glyph. */
function gemFace(gemId: string | undefined, name: string) {
  const url = iconUrl(gemId);
  return url ? h("img", { src: url, alt: "", draggable: false, className: "gem-art" }) : document.createTextNode(glyph(name));
}

/**
 * Floating caption shown on hover. Shows a quick line at once, then PoB's full gem tooltip
 * when `load` resolves (only if the pointer is still on the same element).
 */
class Caption {
  private el = h("div", { className: "tooltip skill-caption", hidden: true });
  private target?: HTMLElement;
  constructor() {
    document.body.append(this.el);
  }
  attach(target: HTMLElement, quick: string, opts: { load?: () => Promise<Tip>; icon?: string; hint?: string } = {}) {
    target.addEventListener("mouseenter", () => {
      this.target = target;
      this.show(target, [h("strong", {}, quick)], opts.icon, opts.hint);
      opts.load?.()
        .then((tip) => {
          if (this.target === target) this.show(target, this.lines(tip), opts.icon, opts.hint, tip.lineage);
        })
        .catch(() => {});
    });
    target.addEventListener("mouseleave", () => this.hide());
  }
  private lines(tip: Tip) {
    return tip.lines.map((l) =>
      l.sep ? h("hr") : h("div", { className: (l.title ? "tip-title" : "") + (l.italic ? " tip-italic" : "") }, colored(l.text ?? "")),
    );
  }
  private show(target: HTMLElement, body: Node[], icon?: string, hint?: string, lineage?: boolean) {
    this.el.className = `tooltip skill-caption${lineage ? " lineage" : ""}`;
    this.el.replaceChildren(
      ...(icon ? [h("img", { src: icon, alt: "", className: "tip-icon" })] : []),
      ...body,
      ...(hint ? [h("div", { className: "muted small tip-hint" }, hint)] : []),
    );
    this.el.hidden = false;
    // below the element, or above it when there's no room
    const r = target.getBoundingClientRect();
    const w = this.el.offsetWidth, ht = this.el.offsetHeight;
    this.el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
    this.el.style.top = `${r.bottom + ht + 8 > window.innerHeight ? Math.max(8, r.top - ht - 6) : r.bottom + 6}px`;
  }
  hide() {
    this.target = undefined;
    this.el.hidden = true;
  }
}

/** One floating panel at a time (gem editor or gem search); closes on outside click or Escape. */
class Popover {
  readonly el = h("div", { className: "popover", hidden: true });
  constructor() {
    document.body.append(this.el);
    document.addEventListener("mousedown", (e) => {
      if (!this.el.hidden && !this.el.contains(e.target as Node)) this.close();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.close();
    });
  }
  open(anchor: HTMLElement, ...content: Node[]) {
    this.el.replaceChildren(...content);
    this.el.hidden = false;
    const r = anchor.getBoundingClientRect();
    const w = this.el.offsetWidth, ht = this.el.offsetHeight;
    this.el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
    this.el.style.top = `${r.bottom + ht + 8 > window.innerHeight ? Math.max(8, r.top - ht - 6) : r.bottom + 6}px`;
  }
  close() {
    this.el.hidden = true;
  }
}

/** − value + control. */
function stepper(value: number, min: number, max: number, onChange: (v: number) => void, label: string) {
  const input = h("input", { type: "number", value: String(value), min: String(min), max: String(max), ariaLabel: label });
  const set = (v: number) => {
    const clamped = Math.max(min, Math.min(max, Math.round(v)));
    input.value = String(clamped);
    if (clamped !== value) onChange(clamped);
  };
  input.onchange = () => set(Number(input.value));
  return h(
    "div",
    { className: "stepper" },
    h("button", { type: "button", textContent: "−", ariaLabel: `Decrease ${label}`, onclick: () => set(Number(input.value) - 1) }),
    input,
    h("button", { type: "button", textContent: "+", ariaLabel: `Increase ${label}`, onclick: () => set(Number(input.value) + 1) }),
  );
}

export class SkillsView {
  private groups: SkillGroup[] = [];
  private main?: MainSkill;
  private mainStats: StatRow[] = [];
  private dps: Record<string, number> = {};
  private catalog?: CatalogGem[];
  private caption = new Caption();
  private popover = new Popover();
  private dpsTimer = 0;
  // PoB tooltips: socketed gems depend on the build, so that cache is reset on every render;
  // catalogue gems (search list) don't, so theirs is kept.
  private tips = new Map<string, Promise<Tip>>();
  private catalogTips = new Map<string, Promise<Tip>>();

  constructor(private root: HTMLElement, private call: Call) {
    gemIcons.then(() => this.groups.length && this.draw()); // swap letters for art once the manifest arrives
  }

  private tip(cache: Map<string, Promise<Tip>>, key: string, args: Record<string, unknown>) {
    let p = cache.get(key);
    if (!p) {
      p = this.call("gemTooltip", args, true) as Promise<Tip>;
      p.catch(() => cache.delete(key));
      cache.set(key, p);
    }
    return p;
  }

  render(groups: SkillGroup[], main: MainSkill, mainStats: StatRow[]) {
    this.groups = groups;
    this.main = main;
    this.mainStats = mainStats;
    this.tips.clear();
    this.draw();
    this.scheduleDps();
  }

  /** Per-skill DPS is an extra calculation per group, so only run it while the tab is visible. */
  scheduleDps() {
    clearTimeout(this.dpsTimer);
    if (this.root.offsetParent === null) return;
    this.gems().catch(() => {}); // warm the catalogue so the gem search opens instantly
    this.dpsTimer = window.setTimeout(() => {
      this.call("skillDps", undefined, true)
        .then((d) => {
          this.dps = d as Record<string, number>;
          this.draw();
        })
        .catch(() => {});
    }, 250);
  }

  private async gems(): Promise<CatalogGem[]> {
    this.catalog ??= (await this.call("gems", undefined, true)) as CatalogGem[];
    return this.catalog;
  }

  private draw() {
    this.caption.hide();
    const rows = this.groups.map((g) => this.row(g));
    const add = h("button", { type: "button", className: "add-skill", textContent: "+ Add skill" });
    add.onclick = () => this.openSearch(add, false, (gem) => this.call("addSkillGroup", { gemId: gem.id }));
    this.root.replaceChildren(
      ...(rows.length ? rows : [h("p", { className: "muted" }, "No skills yet. Add one, or import a character.")]),
      add,
    );
  }

  private row(g: SkillGroup) {
    const active = g.gems.find((x) => !x.support) ?? g.gems[0];
    const supports = g.gems.filter((x) => x !== active);
    const dps = this.dps[String(g.index)];
    const title = g.customLabel || stripCodes(g.label);

    const tile = h("button", { type: "button", className: `skill-tile ${active?.attr ?? ""}${active && !active.enabled ? " off" : ""}`, ariaLabel: title }, gemFace(active?.gemId, active?.name ?? title));
    this.captionFor(tile, active, g);
    tile.onclick = () => (active ? this.openGem(tile, g, active) : undefined);

    const sockets = h("div", { className: "sockets" });
    for (const gem of supports) {
      const s = h("button", { type: "button", className: `socket ${gem.attr ?? ""}${gem.enabled ? "" : " off"}${gem.error ? " error" : ""}`, ariaLabel: gem.name }, gemFace(gem.gemId, gem.name));
      this.captionFor(s, gem, g);
      s.onclick = () => this.openGem(s, g, gem);
      sockets.append(s);
    }
    const empty = h("button", { type: "button", className: "socket empty", ariaLabel: "Add support gem", textContent: "+" });
    this.caption.attach(empty, "Add support gem");
    empty.onclick = () => this.openSearch(empty, true, (gem) => this.call("addGem", { group: g.index, gemId: gem.id }));
    sockets.append(empty);

    const chip = (label: string, on: boolean, title: string, onclick: () => void, extra = "") =>
      h("button", { type: "button", className: `chip${on ? " on" : ""}${extra}`, textContent: label, title, ariaPressed: String(on), onclick });
    const actions = h(
      "div",
      { className: "row-actions" },
      chip(g.main ? "★ Main" : "☆ Main", g.main, "Calculate this skill in the sidebar", () => this.call("setMainSkill", { group: g.index })),
      chip(g.enabled ? "On" : "Off", g.enabled, "Enable or disable this skill", () => this.call("setSkillGroup", { group: g.index, enabled: !g.enabled })),
      chip("Set I", g.set1, "Use with weapon set I", () => this.call("setSkillGroup", { group: g.index, set1: !g.set1 })),
      chip("Set II", g.set2, "Use with weapon set II", () => this.call("setSkillGroup", { group: g.index, set2: !g.set2 })),
      chip("Full DPS", g.includeInFullDPS, "Include in Full DPS", () => this.call("setSkillGroup", { group: g.index, includeInFullDPS: !g.includeInFullDPS })),
      g.source
        ? h("span", { className: "muted small source" }, "From item")
        : chip("✕", false, "Remove skill", () => {
            if (confirm(`Remove ${title}?`)) this.call("removeSkillGroup", { group: g.index });
          }, " danger"),
    );

    return h(
      "div",
      { className: `skill-row${g.main ? " main" : ""}${g.enabled ? "" : " off"}` },
      tile,
      h(
        "div",
        { className: "skill-body" },
        h(
          "div",
          { className: "skill-head" },
          h("span", { className: "skill-name" }, active ? `Lvl ${active.level} | ${title}` : title),
          dps ? h("span", { className: "skill-dps" }, `DPS ${fmt(dps)}`) : null,
        ),
        sockets,
        actions,
        g.main && this.main ? mainDetail(g, this.main, this.mainStats, this.call) : null,
      ),
    );
  }

  private captionFor(el: HTMLElement, gem: Gem | undefined, g: SkillGroup) {
    if (!gem) return this.caption.attach(el, stripCodes(g.label));
    const notes = [!gem.enabled && "Disabled", gem.error && stripCodes(gem.error), "Click to edit"].filter(Boolean).join(" · ");
    this.caption.attach(el, gem.name, {
      icon: iconUrl(gem.gemId),
      hint: notes,
      load: () => this.tip(this.tips, `${g.index}:${gem.index}`, { group: g.index, gem: gem.index }),
    });
  }

  private openGem(anchor: HTMLElement, g: SkillGroup, gem: Gem) {
    const info = this.catalog?.find((c) => c.id === gem.gemId);
    const set = (args: Record<string, unknown>) => this.call("setGem", { group: g.index, gem: gem.index, ...args });
    const toggle = h("button", {
      type: "button",
      className: `chip${gem.enabled ? " on" : ""}`,
      textContent: gem.enabled ? "Enabled" : "Disabled",
      ariaPressed: String(gem.enabled),
      onclick: () => set({ enabled: !gem.enabled }).then(() => this.popover.close()),
    });
    const remove = h("button", {
      type: "button",
      className: "chip danger",
      textContent: "Remove",
      onclick: () => this.call("removeGem", { group: g.index, gem: gem.index }).then(() => this.popover.close()),
    });
    this.popover.open(
      anchor,
      h("div", { className: "pop-title" }, h("span", { className: `dot ${gem.attr ?? ""}` }), gem.name),
      info?.tags ? h("div", { className: "muted small" }, info.tags) : h("span"),
      h("label", { className: "pop-field" }, "Level", stepper(gem.level, 1, 40, (v) => set({ level: v }), "level")),
      h("label", { className: "pop-field" }, "Quality", stepper(gem.quality, 0, 23, (v) => set({ quality: v }), "quality")),
      h("div", { className: "pop-actions" }, toggle, remove),
    );
  }

  /** Searchable gem picker: matches name words, tags, or initials ("ctf" -> Cold to Fire). */
  private async openSearch(anchor: HTMLElement, supports: boolean, pick: (g: CatalogGem) => Promise<unknown>) {
    const pool = (await this.gems()).filter((g) => g.support === supports);
    const input = h("input", { type: "search", placeholder: supports ? "Support name or tag (projectile, fire…)" : "Skill name or tag", ariaLabel: "Search gems" });
    const list = h("ul", { className: "gem-results", role: "listbox" });
    let results: CatalogGem[] = [];
    let active = 0;
    const choose = (gem?: CatalogGem) => {
      if (!gem) return;
      this.popover.close();
      pick(gem).catch(() => {});
    };
    const update = () => {
      const q = input.value.trim().toLowerCase();
      const words = q.split(/\s+/).filter(Boolean);
      results = pool
        .filter((g) => {
          if (!q) return true;
          const hay = `${g.name} ${g.tags ?? ""}`.toLowerCase();
          const initials = g.name.split(/\s+/).map((w) => w[0]).join("").toLowerCase();
          return words.every((w) => hay.includes(w)) || initials.startsWith(q.replace(/\s/g, ""));
        })
        .slice(0, 60);
      active = 0;
      list.replaceChildren(
        ...results.map((g, i) => {
          const icon = iconUrl(g.id);
          const li = h(
            "li",
            { role: "option", className: i === active ? "active" : "", onmousedown: (e: MouseEvent) => (e.preventDefault(), choose(g)) },
            icon ? h("img", { src: icon, alt: "", className: "result-icon" }) : h("span", { className: `dot ${g.attr ?? ""}` }),
            h("span", { className: "gem-name" }, g.name, g.lineage ? h("span", { className: "lineage" }, " Lineage") : null),
            h("span", { className: "muted small gem-tags" }, g.tags ?? ""),
          );
          li.setAttribute("aria-selected", String(i === active));
          this.caption.attach(li, g.name, { icon, load: () => this.tip(this.catalogTips, g.id, { gemId: g.id }) });
          return li;
        }),
      );
      if (!results.length) list.append(h("li", { className: "muted" }, "No matching gems"));
    };
    const move = (d: number) => {
      if (!results.length) return;
      active = (active + d + results.length) % results.length;
      [...list.children].forEach((li, i) => {
        li.classList.toggle("active", i === active);
        li.setAttribute("aria-selected", String(i === active));
      });
      list.children[active]?.scrollIntoView({ block: "nearest" });
    };
    input.oninput = update;
    input.onkeydown = (e) => {
      if (e.key === "ArrowDown") (e.preventDefault(), move(1));
      else if (e.key === "ArrowUp") (e.preventDefault(), move(-1));
      else if (e.key === "Enter") (e.preventDefault(), choose(results[active]));
    };
    update();
    this.popover.open(anchor, input, list);
    input.focus();
  }
}

/** A PoB stat already formatted by PoB (label/value keep its colour codes). */
export type StatRow = { key: string; label: string; value: string; over?: string };

/**
 * Expanded part of the main skill's row: which of the group's active skills to calculate, the options
 * PoB shows for it (mode, part, stages, mines, minion), and its key numbers.
 */
function mainDetail(g: SkillGroup, main: MainSkill, stats: StatRow[], call: Call) {
  const field = (label: string, control: Node) => h("div", { className: "main-field" }, h("span", { className: "muted small" }, label), control);
  const choice = (label: string, set: (i: number) => void, d?: Dropdown) => {
    if (!d || d.options.length < 2) return null;
    if (d.options.length <= 3) {
      const seg = h("div", { className: "segmented-buttons", role: "group", ariaLabel: label });
      d.options.forEach((o, i) =>
        seg.append(h("button", { type: "button", textContent: stripCodes(o), className: i + 1 === d.selected ? "on" : "", ariaPressed: String(i + 1 === d.selected), disabled: !d.enabled, onclick: () => set(i + 1) })),
      );
      return field(label, seg);
    }
    const sel = h("select", { ariaLabel: label, disabled: !d.enabled, onchange: () => set(Number(sel.value)) });
    d.options.forEach((o, i) => sel.append(Object.assign(new Option(stripCodes(o), String(i + 1)), { selected: i + 1 === d.selected })));
    return field(label, sel);
  };
  const option = (name: string) => (i: number) => call("setMainSkillOption", { option: name, value: i });
  const count = (label: string, name: string, value?: number) =>
    value === undefined ? null : field(label, stepper(value, 0, 999, option(name), label.toLowerCase()));

  // a group can grant several active skills (e.g. item skills); PoB calculates one of them
  const skillChoice: Dropdown | undefined =
    g.activeSkills.length > 1 ? { options: g.activeSkills, selected: g.mainActiveSkill || 1, enabled: true } : undefined;

  const options = [
    choice("Skill", (i) => call("setMainSkill", { group: g.index, skill: i }), skillChoice),
    choice("Mode", option("statSet"), main.statSet),
    choice("Part", option("part"), main.part),
    count("Stages", "stages", main.stages),
    count("Active mines", "mines", main.mines),
    choice("Minion", option("minion"), main.minion),
    choice("Minion skill", option("minionSkill"), main.minionSkill),
  ].filter((x): x is HTMLDivElement => !!x);

  const grid = h("dl", { className: "main-stats" });
  for (const st of stats) {
    grid.append(h("div", {}, h("dt", {}, colored(st.label.replace(/:$/, ""))), h("dd", {}, colored(st.value))));
  }
  return h(
    "div",
    { className: "main-detail" },
    options.length ? h("div", { className: "main-options" }, ...options) : null,
    stats.length ? grid : h("p", { className: "muted small" }, "PoB calculates no damage for this skill."),
  );
}
