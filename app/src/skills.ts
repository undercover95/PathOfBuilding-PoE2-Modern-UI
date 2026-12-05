// Skills tab: in-game style skill rows with support sockets, and the main skill's options and stats.
// All edits go to bridge commands that drive PoB's own SkillsTab controls.
// Gem icons come from /gem-icons (tools/gem-icons/fetch.mjs); hover text is PoB's own gem tooltip.

import { adviceNodes, type Advice } from "./suggestions";
import { confirmButton, explain, h, hideExplanation, keepOpenOnHover, wheelScrolls } from "./dom";
import { colored, stripCodes, tooltipNodes, type TipLine } from "./pobtext";
import { ask } from "./popup";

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
  main: boolean;
  mainActiveSkill: number;
  activeSkills: string[];
  source?: string; // set when an item grants the skill
  set1: boolean;
  set2: boolean;
  set1Lock?: string; // why PoB won't let the set be changed
  set2Lock?: string;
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

// the skill search's subsections, by PoB's gem type; supports stay one list
const SKILL_SECTIONS = ["Attacks", "Spells", "Buffs", "Minions", "Other"];
const section = (type?: string) => (type === "Attack" ? 0 : type === "Spell" ? 1 : type === "Buff" || type === "Banner" ? 2 : type === "Minion" ? 3 : 4);

const fmt = (n: number) => (n >= 100 ? Math.round(n).toLocaleString() : n.toFixed(1));

/** Two-letter glyph for a gem tile/socket in place of game art: "Fire Attunement" -> "FA", "Pierce I" -> "PI". */
function glyph(name: string) {
  const words = name.replace(/[^A-Za-z ]/g, "").split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2)).toUpperCase();
}

type Tip = { lines: TipLine[]; lineage?: boolean };

/** Icons downloaded by tools/gem-icons/fetch.mjs, keyed by PoB gem id. Missing icons fall back to letters. */
const gemIcons: Promise<Record<string, string>> = fetch("/gem-icons/manifest.json")
  .then((r) => (r.ok ? r.json() : {}))
  .catch(() => ({}));
let iconFiles: Record<string, string> = {};
gemIcons.then((m) => (iconFiles = m));
export const iconUrl = (gemId?: string) => (gemId && iconFiles[gemId] ? `/gem-icons/${iconFiles[gemId]}` : undefined);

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
  private keep = keepOpenOnHover(this.el, () => this.hide());
  constructor() {
    document.body.append(this.el);
  }
  private last?: { target: HTMLElement; opts: { load?: () => Promise<Tip>; icon?: string; hint?: string } };
  private panel?: HTMLElement;
  private beside?: HTMLElement; // show next to this panel (e.g. the gem list) instead of under the target
  private pinned = false; // shown beside the open gem editor; hover elsewhere doesn't replace it
  attach(target: HTMLElement, quick: string, opts: { load?: () => Promise<Tip>; icon?: string; hint?: string; beside?: HTMLElement } = {}) {
    target.addEventListener("mouseenter", () => {
      if (this.pinned) return;
      this.keep.stay();
      this.target = target;
      this.last = { target, opts };
      this.beside = opts.beside;
      this.show(target, [h("strong", {}, quick)], opts.icon, opts.hint);
      opts.load?.()
        .then((tip) => {
          if (this.target === target) this.show(target, this.lines(tip), opts.icon, opts.hint, tip.lineage);
        })
        .catch(() => { });
    });
    target.addEventListener("mouseleave", () => this.keep.leave());
    // a list row's wheel must scroll its list; that card is beside it and can be scrolled directly
    if (!opts.beside) wheelScrolls(target, this.el);
  }
  private lines(tip: Tip) {
    return tooltipNodes(tip.lines);
  }
  private show(target: HTMLElement, body: Node[], icon?: string, hint?: string, lineage?: boolean) {
    this.el.className = `tooltip skill-caption${lineage ? " lineage" : ""}`;
    this.el.replaceChildren(
      ...(icon ? [h("img", { src: icon, alt: "", className: "tip-icon" })] : []),
      ...body,
      ...(hint ? [h("div", { className: "muted small tip-hint" }, hint)] : []),
    );
    this.el.hidden = false;
    this.el.scrollTop = 0;
    const r = target.getBoundingClientRect();
    if (this.beside && !this.pinned) {
      // the gem list: level with the hovered row, in front of the list's popover
      this.el.classList.add("beside");
      return this.placeBeside(this.beside, r.top);
    }
    Object.assign(this.el.style, { maxWidth: "", left: "0" }); // measure unsqueezed
    // below the element, or above it when there's no room
    const w = this.el.offsetWidth, ht = this.el.offsetHeight;
    this.el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
    this.el.style.top = `${r.bottom + ht + 8 > window.innerHeight ? Math.max(8, r.top - ht - 6) : r.bottom + 6}px`;
  }
  /** Right of `panel`, else left; if neither fits, the roomier side with the card narrowed, so it never covers the panel. */
  private placeBeside(panel: HTMLElement, top: number) {
    Object.assign(this.el.style, { maxWidth: "", left: "0" });
    const p = panel.getBoundingClientRect();
    const right = window.innerWidth - p.right - 16, left = p.left - 16;
    const w = this.el.offsetWidth;
    const onRight = right >= w || (left < w && right >= left);
    this.el.style.maxWidth = `${Math.min(w, onRight ? right : left)}px`;
    this.el.style.left = `${onRight ? p.right + 8 : p.left - 8 - this.el.offsetWidth}px`;
    this.el.style.top = `${Math.max(8, Math.min(top, window.innerHeight - this.el.offsetHeight - 8))}px`;
  }
  hide(force = false) {
    if (this.pinned && !force) return;
    this.pinned = false;
    this.target = undefined;
    this.el.hidden = true;
  }
  /** Reload the pinned card (after its gem was edited), keeping it beside the editor. */
  refresh() {
    const last = this.last, panel = this.panel;
    if (!this.pinned || !last?.opts.load || !panel) return;
    last.opts.load().then((tip) => {
      if (!this.pinned) return;
      const scroll = this.el.scrollTop;
      this.show(last.target, this.lines(tip), last.opts.icon, last.opts.hint, tip.lineage);
      this.pinBeside(panel);
      this.el.scrollTop = scroll;
    }).catch(() => { });
  }
  /** Keep the card open next to `panel` (the gem editor), right of it or left when there's no room. */
  pinBeside(panel: HTMLElement) {
    if (this.el.hidden) return;
    this.pinned = true;
    this.panel = panel;
    this.placeBeside(panel, panel.getBoundingClientRect().top);
  }
}

/** One floating panel at a time (gem editor or gem search); closes on outside click or Escape. */
export class Popover {
  readonly el = h("div", { className: "popover", hidden: true });
  constructor() {
    document.body.append(this.el);
    document.addEventListener("mousedown", (e) => {
      // the gem card pinned beside the editor counts as part of it (it can be scrolled)
      if (!this.el.hidden && !this.el.contains(e.target as Node) && !(e.target as Element).closest?.(".skill-caption")) this.close();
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
    const below = r.bottom + ht + 8 > window.innerHeight ? Math.max(8, r.top - ht - 6) : r.bottom + 6;
    this.el.style.top = `${Math.max(8, Math.min(below, window.innerHeight - ht - 8))}px`; // never off-screen
  }
  onClose?: () => void;
  close() {
    if (!this.el.hidden) this.onClose?.();
    this.el.hidden = true;
  }
}

/** − value + control. */
function stepper(value: number, min: number, max: number, onChange: (v: number) => void, label: string) {
  const input = h("input", { type: "number", value: String(value), min: String(min), max: String(max), ariaLabel: label });
  let current = value; // compare with the last value sent, not the one the editor opened with
  const set = (v: number) => {
    const clamped = Math.max(min, Math.min(max, Math.round(v)));
    input.value = String(clamped);
    if (clamped !== current) onChange((current = clamped));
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
  private minionStats: StatRow[] = [];
  private assumes = "";
  private dps: Record<string, number> = {};
  private catalog?: CatalogGem[];
  private caption = new Caption();
  private popover = Object.assign(new Popover(), { onClose: () => this.caption.hide(true) });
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

  private previewStats?: StatRow[]; // main skill stats with the item being looked at on the right
  private previewSeq = 0;

  private advice?: Advice | "loading"; // supports worth adding to the main skill

  private adviceShown = 3; // suggestions on screen; "Show more" adds three
  private compared = new Set<string>(); // the suggested supports whose combined stats are being shown

  /** A second click on the same support lets go of it. */
  private compare(gemId: string, group: number, replace?: number) {
    if (!this.compared.delete(gemId)) this.compared.add(gemId);
    hideExplanation();
    const focused = (document.activeElement as HTMLElement | null)?.dataset.gem;
    this.draw(); // mark it at once; the numbers follow
    this.focusSuggestion(focused);
    this.preview(this.compared.size ? { group, replace, gemIds: [...this.compared] } : undefined, "previewSupport");
  }

  /** Redrawing replaces the cards; keep the keyboard on the one it was on. */
  private focusSuggestion(gemId?: string) {
    if (gemId) this.root.querySelector<HTMLElement>(`.suggestion[data-gem="${CSS.escape(gemId)}"]`)?.focus({ preventScroll: true });
  }

  setAdvice(advice?: Advice | "loading") {
    if (!advice && !this.advice) return;
    this.advice = advice;
    this.adviceShown = 3;
    if (this.compared.size) this.compared.clear(), (this.previewStats = undefined), this.previewSeq++;
    hideExplanation(); // the card it belongs to is about to be replaced
    this.draw();
  }

  /** Show what an unsaved equipment change would do to the main skill; no args clears it. */
  preview(args?: Record<string, unknown>, cmd = "previewStats") {
    if (cmd === "previewStats") this.compared.clear();
    const seq = ++this.previewSeq;
    const show = (stats?: StatRow[]) => {
      if (seq !== this.previewSeq || (!stats && !this.previewStats)) return;
      this.previewStats = stats;
      const focused = (document.activeElement as HTMLElement | null)?.dataset.gem;
      this.draw();
      this.focusSuggestion(focused);
      // bring the changes into view, unless the columns are stacked (that would scroll away from the item)
      if (!matchMedia("(max-width: 1000px)").matches) this.root.querySelector(".main-stats .changed")?.scrollIntoView({ block: "nearest" });
    };
    if (!args) return show();
    this.call(cmd, args, true)
      .then((r) => show((r as { mainSkillStats: StatRow[] }).mainSkillStats))
      .catch(() => show()); // e.g. half-typed item text; the item panel shows the error
  }

  render(groups: SkillGroup[], main: MainSkill, mainStats: StatRow[], minionStats: StatRow[] = [], assumes = "") {
    this.assumes = assumes;
    this.previewSeq++;
    this.previewStats = undefined;
    this.compared.clear(); // the build changed; the items panel asks again if still needed
    this.groups = groups;
    this.main = main;
    this.mainStats = mainStats;
    this.minionStats = minionStats;
    this.tips.clear();
    this.draw();
    this.scheduleDps();
  }

  /** The main skill can sit far down the list: bring its card to the top of the column. */
  showMain() {
    this.root.querySelector(".skill-row.main")?.scrollIntoView({ block: "start" });
  }

  /** Per-skill DPS is an extra calculation per group, so only run it while the tab is visible. */
  scheduleDps() {
    clearTimeout(this.dpsTimer);
    if (this.root.offsetParent === null) return;
    this.gems().catch(() => { }); // warm the catalogue so the gem search opens instantly
    this.dpsTimer = window.setTimeout(() => {
      this.call("skillDps", undefined, true)
        .then((d) => {
          this.dps = d as Record<string, number>;
          this.draw();
        })
        .catch(() => { });
    }, 250);
  }

  private async gems(): Promise<CatalogGem[]> {
    this.catalog ??= (await this.call("gems", undefined, true)) as CatalogGem[];
    return this.catalog;
  }

  private draw() {
    this.caption.hide();
    const rows = this.groups.map((g) => this.row(g));
    const add = h("button", { type: "button", className: "add-skill", textContent: "Add skill" });
    add.onclick = () => this.openSearch(add, false, (gem) => this.call("addSkillGroup", { gemId: gem.id }));
    this.root.replaceChildren(
      ...(rows.length ? rows : [h("p", { className: "muted" }, "No skills yet. Add one, or import a character.")]),
      add,
      // item-granted skills stay, so offer this only when there is something else
      ...(this.groups.some((g) => !g.source) ? [confirmButton("Remove all skills", () => this.call("removeAllSkills"))] : []),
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
      // the support the suggestions would push out; lit while one of them is hovered (styles.css)
      if (g.main && typeof this.advice === "object" && this.advice.replace?.index === gem.index) s.classList.add("to-replace");
      s.onclick = () => this.openGem(s, g, gem);
      sockets.append(s);
    }
    const empty = h("button", { type: "button", className: "socket empty", ariaLabel: "Add support gem", textContent: "+" });
    this.caption.attach(empty, "Add support gem");
    empty.onclick = () => this.openSearch(empty, true, (gem) => this.call("addGem", { group: g.index, gemId: gem.id }));
    if (supports.length < 5) sockets.append(empty); // a skill takes at most 5 supports

    const chip = (label: string, on: boolean, title: string, onclick: () => void, extra = "") =>
      h("button", { type: "button", className: `chip${on ? " on" : ""}${extra}`, textContent: label, title, ariaPressed: String(on), onclick });
    const setChip = (label: string, on: boolean, title: string, lock: string | undefined, change: object) => {
      const button = chip(label, on, lock ?? title, () => this.call("setSkillGroup", { group: g.index, ...change }));
      button.disabled = !!lock;
      return button;
    };
    const edit = chip("Edit", false, "Level, quality, on/off or remove this skill", () => this.openSkill(edit, g, active, title));
    edit.removeAttribute("aria-pressed"); // opens a menu, not a toggle
    // two clusters: where the skill is equipped (sets), and the skill itself (edit)
    const actions = h(
      "div",
      { className: "row-actions" },
      h(
        "div",
        { className: "action-group" },
        setChip("Set I", g.set1, "Use with weapon set I", g.set1Lock, { set1: !g.set1 }),
        setChip("Set II", g.set2, "Use with weapon set II", g.set2Lock, { set2: !g.set2 }),
      ),
      h("div", { className: "action-group" }, edit),
    );

    // Clicking anywhere on the card (not one of its buttons) makes this the main skill.
    const row = h(
      "div",
      { className: `skill-row card${g.main ? " main" : ""}${g.enabled ? "" : " off"}`, title: g.main ? "" : "Click to make this the main skill" },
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
        h("div", { className: "skill-controls" }, sockets, actions),
        this.adviceBlock(g),
        g.main && this.main ? mainDetail(g, this.main, this.mainStats, this.minionStats, this.call, this.previewStats, this.assumes) : null,
      ),
    );
    row.onclick = (e) => {
      if (g.main || (e.target as HTMLElement).closest("button, select, input")) return;
      this.call("setMainSkill", { group: g.index });
    };
    return row;
  }

  private adviceBlock(g: SkillGroup) {
    if (!g.main || !this.advice) return null;
    const label = h("span", { className: "card-label" }, "Suggested supports");
    if (this.advice === "loading") return h("div", { className: "skill-advice" }, label, h("p", { className: "advice-loading muted", role: "status" }, "Looking for better supports…"));
    const nodes = adviceNodes(this.call, this.advice, this.compared, (gemId, group, replace) => this.compare(gemId, group, replace), (art, gemId, name, icon) => {
      this.caption.attach(art, name, { icon, load: () => this.tip(this.catalogTips, gemId, { gemId }) });
      art.addEventListener("mouseenter", hideExplanation); // one card at a time
    });
    const more = nodes.length > this.adviceShown ? h("button", { type: "button", className: "advice-more", textContent: "Show more", onclick: () => ((this.adviceShown += 3), this.draw()) }) : "";
    return nodes.length ? h("div", { className: "skill-advice" }, label, ...nodes.slice(0, this.adviceShown), more) : null;
  }

  /** The card's Edit: the skill gem's level and quality, with on/off and remove for the whole skill. */
  private openSkill(anchor: HTMLElement, g: SkillGroup, active: Gem | undefined, title: string) {
    const done = () => this.popover.close();
    const onOff = h(
      "button",
      { type: "button", role: "switch", className: "switch", ariaChecked: String(g.enabled), title: "Enable or disable this skill", onclick: () => this.call("setSkillGroup", { group: g.index, enabled: !g.enabled }).then(done) },
      h("span", { className: "track" }),
      g.enabled ? "On" : "Off",
    );
    // an item-granted skill can't be removed, so the note takes the button's place
    const remove = g.source
      ? h("span", { className: "muted small" }, "From item")
      : h("button", {
        type: "button",
        className: "chip danger",
        textContent: "Remove",
        onclick: async () => {
          if (await ask("Remove skill", `Remove ${title}?`, "Remove")) this.call("removeSkillGroup", { group: g.index }).then(done);
        },
      });
    if (active) return this.openGem(anchor, g, active, [onOff, remove]);
    this.popover.open(anchor, h("div", { className: "pop-title" }, title), h("div", { className: "pop-actions" }, onOff, remove));
  }

  private captionFor(el: HTMLElement, gem: Gem | undefined, g: SkillGroup) {
    if (!gem) return this.caption.attach(el, stripCodes(g.label));
    const notes = [!gem.enabled && "Disabled", gem.error && stripCodes(gem.error),].filter(Boolean).join(" · ");
    this.caption.attach(el, gem.name, {
      icon: iconUrl(gem.gemId),
      hint: notes,
      load: () => this.tip(this.tips, `${g.index}:${gem.index}`, { group: g.index, gem: gem.index }),
    });
  }

  /** `actions` replaces the gem's own enable/remove buttons (the card's Edit acts on the whole skill). */
  private openGem(anchor: HTMLElement, g: SkillGroup, gem: Gem, actions?: Node[]) {
    const info = this.catalog?.find((c) => c.id === gem.gemId);
    const set = (args: Record<string, unknown>) =>
      this.call("setGem", { group: g.index, gem: gem.index, ...args }).then((r) => (this.caption.refresh(), r));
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
      gem.support ? h("span") : h("div", { className: "pop-field" }, "Level", stepper(gem.level, 1, 40, (v) => set({ level: v }), "level")), // support gems have no levels
      h("div", { className: "pop-field" }, "Quality", stepper(gem.quality, 0, 23, (v) => set({ quality: v }), "quality")),
      h("div", { className: "pop-actions" }, ...(actions ?? [toggle, remove])),
    );
    // the gem's card stays readable next to its editor; from the card's Edit no gem is hovered
    if (actions) this.caption.hide(true);
    else this.caption.pinBeside(this.popover.el);
  }

  /** Searchable gem picker: matches name words, tags, or initials ("ctf" -> Cold to Fire). */
  private async openSearch(anchor: HTMLElement, supports: boolean, pick: (g: CatalogGem) => Promise<unknown>) {
    const pool = (await this.gems()).filter((g) => g.support === supports);
    const input = h("input", { type: "search", placeholder: supports ? "Support name or tag (projectile, fire…)" : "Skill name or tag", ariaLabel: "Search gems" });
    const list = h("ul", { className: "gem-results", role: "listbox" });
    let results: CatalogGem[] = [];
    let active = 0;
    let rows: HTMLLIElement[] = []; // the options, without the subsection headings
    const choose = (gem?: CatalogGem) => {
      if (!gem) return;
      this.popover.close();
      pick(gem).catch(() => { });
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
        });
      // every skill is listed, or the later subsections would be cut off
      if (supports) results = results.slice(0, 60);
      else results.sort((a, b) => section(a.type) - section(b.type)); // stable: names stay in order
      active = 0;
      rows = results.map((g, i) => {
          const icon = iconUrl(g.id);
          const li = h(
            "li",
            { role: "option", className: i === active ? "active" : "", onmousedown: (e: MouseEvent) => (e.preventDefault(), choose(g)) },
            icon ? h("img", { src: icon, alt: "", className: "result-icon", loading: "lazy" }) : h("span", { className: `dot ${g.attr ?? ""}` }),
            h("span", { className: "gem-name" }, g.name, g.lineage ? h("span", { className: "lineage" }, " Lineage") : null),
            h("span", { className: "muted small gem-tags" }, g.tags ?? ""),
          );
          li.setAttribute("aria-selected", String(i === active));
          this.caption.attach(li, g.name, { icon, beside: this.popover.el, load: () => this.tip(this.catalogTips, g.id, { gemId: g.id }) });
          return li;
      });
      list.replaceChildren(
        ...rows.flatMap((li, i) => {
          const at = section(results[i].type);
          const first = !supports && (i === 0 || section(results[i - 1].type) !== at);
          return first ? [h("li", { className: "gem-section card-label", role: "presentation" }, SKILL_SECTIONS[at]), li] : [li];
        }),
      );
      if (!results.length) list.append(h("li", { className: "muted" }, "No matching gems"));
    };
    const move = (d: number) => {
      if (!results.length) return;
      active = (active + d + results.length) % results.length;
      rows.forEach((li, i) => {
        li.classList.toggle("active", i === active);
        li.setAttribute("aria-selected", String(i === active));
      });
      rows[active]?.scrollIntoView({ block: "nearest" });
    };
    input.oninput = update;
    input.onkeydown = (e) => {
      if (e.key === "ArrowDown") (e.preventDefault(), move(1));
      else if (e.key === "ArrowUp") (e.preventDefault(), move(-1));
      else if (e.key === "Enter") (e.preventDefault(), choose(results[active]));
    };
    update();
    this.caption.hide(true); // the hover card would sit over the search
    this.popover.open(anchor, input, list);
    input.focus();
  }
}

/** A PoB stat already formatted by PoB (label/value keep its colour codes). */
export type StatRow = { key: string; label: string; value: string; over?: string };

/** Hover text for a main-skill stat tile: a one-line explanation of what the number is. */
// stats the enemy's defences change; cost, speed, area and the like don't
const VS_ENEMY = /DPS$|^(TotalDot|AverageHit|HitChance|(Ignite|Shock|Bleed|Poison)Chance)$/;

const STAT_HELP: Record<string, string> = {
  ManaSustain: "Using this skill without pause: whether your mana keeps up, or how long a full bar lasts. Counts regeneration, leech and mana on hit, not flasks or recoup.",
  IgniteDPS: "Damage per second while the enemy is ignited by this skill.",
  IgniteChance: "Chance for one hit to ignite.",
  BleedDPS: "Damage per second of the bleeding this skill applies.",
  PoisonDPS: "Damage per second of the poison this skill applies.",
  CombinedDPS: "All damage from this skill per second: hits plus damage over time.",
  TotalDPS: "Damage per second from hits.",
  TotalDot: "Damage over time per second.",
  AverageHit: "Average damage of one hit.",
  Speed: "Uses (or hits) per second.",
  PreEffectiveCritChance: "Chance for a hit to crit, before hit chance is applied.",
  CritMultiplier: "Extra damage dealt by a critical hit.",
  HitChance: "Chance for an attack to hit.",
  Cooldown: "Time before the skill can be used again.",
  AreaOfEffectRadiusMetres: "Radius of the skill's area of effect, in metres.",
  WarcryCastTime: "Time to use the warcry.",
  ChannelTime: "Time spent channelling before release.",
  TrapThrowingTime: "Time to throw a trap.",
  TrapCooldown: "Time between trap throws.",
  MineLayingTime: "Time to throw a mine.",
  TotemPlacementTime: "Time to place a totem.",
  FiringRate: "Shots fired per second.",
  ReloadTime: "Time to reload after firing.",
  SealCooldown: "Time to gain one seal.",
  SealMax: "Maximum number of seals stored.",
  TimeMaxSeals: "Time to gain the maximum number of seals.",
  ActiveMinionLimit: "How many of these minions can be active at once.",
  ManaCost: "Mana spent per use.",
  ManaPerSecondCost: "Mana spent per second at the current use rate.",
  LifeCost: "Life spent per use.",
  ESCost: "Energy shield spent per use.",
  Duration: "How long the skill or its effect lasts.",
  ProjectileCount: "Projectiles created per use.",
  ChainMaxString: "Times a projectile can chain to another enemy.",
  PierceCountString: "Enemies a projectile can pierce.",
  ForkCountString: "Times a projectile can fork.",
  SplitCountString: "Projectiles that split off on hit.",
  AverageDamage: "Average damage of one minion hit.",
  Life: "Maximum life of the minion.",
};

/** A minion row can share a key with a player stat but mean the minion's version of it. */
const MINION_HELP: Record<string, string> = {
  Speed: "How often the minion attacks or casts per second.",
  TotalDPS: "Damage per second from the minion's hits.",
  TotalDot: "The minion's damage over time per second.",
};

/**
 * Expanded part of the main skill's row: which of the group's active skills to calculate, the options
 * PoB shows for it (mode, part, stages, mines, minion), and its key numbers.
 */
function mainDetail(g: SkillGroup, main: MainSkill, stats: StatRow[], minionStats: StatRow[], call: Call, preview?: StatRow[], assumes = "") {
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
  const addStat = (st: StatRow, minion = false) => {
    const help = (minion && MINION_HELP[st.key]) || STAT_HELP[st.key];
    const next = minion || !preview ? undefined : (preview.find((p) => p.key === st.key)?.value ?? "—");
    const changed = next !== undefined && stripCodes(next) !== stripCodes(st.value);
    const mark = assumes && VS_ENEMY.test(st.key) ? h("span", { className: "vs-enemy", textContent: "i", title: "" }) : null;
    if (mark) {
      mark.setAttribute("aria-label", assumes);
      explain(mark, assumes);
    }
    grid.append(
      h(
        "div",
        { title: help ?? "", className: changed ? "changed" : "" },
        h("dt", {}, colored(st.label.replace(/:$/, "")), mark),
        changed ? h("dd", {}, h("span", { className: "was" }, stripCodes(st.value), " → "), h("span", { className: "now" }, stripCodes(next))) : h("dd", {}, colored(st.value)),
      ),
    );
  };
  // mana cost and sustain sit next to each other at the end (the sort keeps the rest in order)
  for (const st of [...stats].sort((a, b) => Number(a.key.startsWith("Mana")) - Number(b.key.startsWith("Mana")))) addStat(st);
  // stats the item would add
  for (const p of preview ?? []) if (!stats.some((st) => st.key === p.key)) addStat({ ...p, value: "—" });
  if (minionStats.length) {
    grid.append(h("div", { className: "stat-section" }, "Minion"));
    for (const st of minionStats) addStat(st, true);
  }
  return h(
    "div",
    { className: "main-detail" },
    options.length ? h("div", { className: "main-options" }, ...options) : null,
    stats.length || minionStats.length ? grid : h("p", { className: "muted small" }, "PoB calculates no damage for this skill."),
  );
}
