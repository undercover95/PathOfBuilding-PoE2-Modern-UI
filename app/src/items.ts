// Items tab: gear slots, the versions of items that fit the selected slot, and PoB's item preview
// with inline editing. Every preview is PoB's own item tooltip (bridge itemTooltip), including its
// stat comparison, so unsaved edits show their impact on the build before saving.

import { confirmButton, explain, h, keepOpenOnHover, wheelScrolls } from "./dom";
import { ask } from "./popup";
import { stripCodes, tooltipNodes, type TipLine } from "./pobtext";
import { itemArtUrl } from "./itemart";
import { Advisor, gain } from "./advisor";
import { Popover } from "./skills";

export type EquipSlot = { name: string; label: string; itemId?: number };
type Affix = { text: string; label: string; type: string };
export type Item = { id: number; name: string; base?: string; rarity: string; fits: string[]; equipped: string[]; sockets?: number; runes?: string[]; runeEffects?: string[] };
export type Equipment = { slots: EquipSlot[]; items: Item[] };
type Call = (cmd: string, args?: Record<string, unknown>, quiet?: boolean) => Promise<unknown>;
type Preview = { lines: TipLine[]; rarity: string; skills?: TipLine[][] }; // skills: granted by the item
type Focused = { line: string; caret: number; draft?: string }; // draft: typed but not yet valid
type Decorate = (lines: TipLine[], focused?: Focused) => void;
type WithAdded = { addedItemId?: number };
type StatRow = { text: string; gain: number; item: string; detail?: string }; // item: its text with the stat added

const RARITY: Record<string, string> = { NORMAL: "normal", MAGIC: "magic", RARE: "rare", UNIQUE: "unique", RELIC: "unique" };

// In-game inventory layout on an 8×6 grid: "row-start / col-start / row-end / col-end".
// Big tiles show the item's name; 1×1 tiles (rings, amulet) show initials (full name on hover).
// oneLine: tiles only one unit high (the belt) show just the name; the base is in the hover card.
const INVENTORY_GRID: Record<string, { place: string; big: boolean; oneLine?: boolean }> = {
  "Weapon 1": { place: "1 / 1 / 5 / 3", big: true },
  Helmet: { place: "1 / 4 / 3 / 6", big: true },
  Amulet: { place: "2 / 6 / 3 / 7", big: false },
  "Weapon 2": { place: "1 / 7 / 5 / 9", big: true },
  "Ring 1": { place: "4 / 3 / 5 / 4", big: false },
  "Body Armour": { place: "3 / 4 / 6 / 6", big: true },
  "Ring 2": { place: "4 / 6 / 5 / 7", big: false },
  Gloves: { place: "5 / 1 / 7 / 3", big: true },
  Belt: { place: "6 / 4 / 7 / 6", big: true, oneLine: true },
  Boots: { place: "5 / 7 / 7 / 9", big: true },
};
// left-to-right order of the row under the inventory, as in game: life flask, the charms, mana flask
const BELT_ROW = ["Flask 1", "Charm 1", "Charm 2", "Charm 3", "Flask 2"];
// PoB only allows life flasks in Flask 1 and mana flasks in Flask 2 (ItemsTab:IsItemValidForSlot)
const SLOT_LABEL: Record<string, string> = { "Flask 1": "Life flask", "Flask 2": "Mana flask" };

/** PoB names rares/uniques "Name, Base"; the tile shows the name part (base separately). */
const shortName = (item: Item) => (item.base && item.name.endsWith(`, ${item.base}`) ? item.name.slice(0, -item.base.length - 2) : item.name);
const glyph = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
const errorText = (e: unknown) => String(e).replace(/^.*?bridge\.lua:\d+: /, "").split("\n")[0];

/**
 * ↑/↓ on a number in an item line changes it by 1 (Shift: 10), keeping a leading "+".
 * Returns the new line and caret position, or undefined when the caret isn't on a number.
 */
export function nudgeNumber(line: string, caret: number, delta: number): { line: string; caret: number } | undefined {
  for (const m of line.matchAll(/[+-]?\d+(\.\d+)?/g)) {
    const start = m.index!, end = start + m[0].length;
    if (caret < start || caret > end) continue;
    const decimals = m[1] ? m[1].length - 1 : 0;
    const value = Number(m[0]) + delta;
    const text = (m[0].startsWith("+") && value >= 0 ? "+" : "") + value.toFixed(decimals);
    return { line: line.slice(0, start) + text + line.slice(end), caret: start + text.length };
  }
}

/** A mod line without its {tags} and numbers, to find the same mod in PoB's tooltip and in the item text. */
const modKey = (line: string) => line.replace(/\{[^}]*\}/g, "").replace(/\(-?[\d.]+--?[\d.]+\)|[+-]?\d+(\.\d+)?/g, "#").trim();

// Small line icons for the item toolbar (static, trusted markup).
const ICONS: Record<string, string> = {
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  clipboard: '<rect x="6" y="5" width="12" height="16" rx="2"/><path d="M9 5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1"/><path d="M9 11h6M9 15h4"/>',
  equip: '<path d="M12 4v11"/><path d="M8 11l4 4 4-4"/><path d="M5 20h14"/>',
  unequip: '<path d="M12 15V4"/><path d="M8 8l4-4 4 4"/><path d="M5 20h14"/>',
  trash: '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>',
  swap: '<path d="M7 7h13"/><path d="M16 3l4 4-4 4"/><path d="M17 17H4"/><path d="M8 13l-4 4 4 4"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
};

function icon(name: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = ICONS[name] ?? "";
  return svg;
}

/** Toolbar button: icon + label, with a hover explanation. */
function tbtn(label: string, iconName: string, onclick: () => unknown, variant = "", title = "") {
  return h("button", { type: "button", className: `tbtn ${variant}`.trim(), title, onclick: () => void onclick() }, icon(iconName), h("span", {}, label));
}

function setLabel(button: HTMLElement, text: string) {
  const span = button.querySelector("span");
  if (span) span.textContent = text;
}

/**
 * Item text as the game copies it. Text selected on the trade site has no "Rarity:" header or
 * "--------" sections (name, base, class, "Key: value" properties, then mods), so rebuild those.
 * shortcut: every mod becomes an explicit (the site's text doesn't mark implicits/runes) and two name
 * lines count as Rare (uniques evaluate the same); revisit if trade text gains markers.
 */
export function toGameText(raw: string) {
  if (/^\s*(Item Class|Rarity):/m.test(raw)) return raw;
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("~"));
  const firstProp = lines.findIndex((l) => /^[^:]+: \S/.test(l));
  const head = firstProp > 0 ? lines.slice(0, firstProp - 1) : lines.slice(0, 1); // drop the class line ("Wand")
  let i = Math.max(firstProp, head.length);
  const props: string[] = [];
  while (i < lines.length && /^[^:]+: \S/.test(lines[i])) props.push(lines[i++]);
  const rarity = head.length > 1 ? "Rare" : "Magic";
  return [`Rarity: ${rarity}`, ...head, "--------", ...props, "--------", ...lines.slice(i)].join("\n");
}

type Rune = { name: string; label: string; level?: number; limit?: number };

/** A rune's name, and under it what it gives. */
function runeText(r: Rune) {
  const note = r.name === "None" || !r.label ? "" : `${r.label}${r.level ? ` (level ${r.level})` : ""}`;
  return h("span", { className: "rune-text" }, h("b", {}, r.name === "None" ? "Empty socket" : r.name), note ? h("small", {}, note) : null);
}

/** The item's rune sockets drawn over it, as in game: the rune's art, or an empty hole. */
function runeSockets(runes: string[], hover?: (hole: HTMLElement, index: number) => void) {
  return h(
    "span",
    { className: `tile-sockets${runes.length > 2 ? " two" : ""}`, ariaHidden: "true" },
    ...runes.map((name, i) => {
      const hole = h("span", { className: `rune-socket${name === "None" ? " empty" : ""}` });
      if (name !== "None")
        itemArtUrl(name, name, false).then((url) => (url ? hole.append(h("img", { src: url, alt: "", draggable: false })) : hole.append(name.slice(0, 1))));
      hover?.(hole, i);
      return hole;
    }),
  );
}

export class ItemsView {
  private picker = new Popover(); // search and list: runes for a socket, or stats to add
  private eq: Equipment = { slots: [], items: [] };
  private slot?: string;
  private advisor = new Advisor<StatRow>((by) => this.call("itemSuggestions", { id: this.itemId, slot: this.slot, by }, true), () => this.draw());
  private runes = new Advisor<StatRow>((by) => this.call("runeSuggestions", { id: this.itemId, slot: this.slot, by }, true), () => this.draw());
  private advised = ""; // the slot and item the advice is about
  // the advice whose impact is shown: any number of stats, and one rune (each rune row is a whole item)
  private tried = new Set<string>();
  private rune?: StatRow;
  private itemId?: number;
  // `off`: stats switched off to see their impact (line index → shown text); saving keeps them
  private editing?: { id: number; lines: string[]; saved: string; off: Map<number, string> };
  private starting?: number; // item whose text is being fetched to edit it
  private previewSeq = 0;
  private previewTimer = 0;
  private pasting = false;
  private open = false; // the bottom sheet with the slot's items
  // view mode: PoB's item card floats beside the hovered tile/chip; cached until the build changes
  private hoverCard = h("div", { className: "item-card hover-card", hidden: true, role: "tooltip" });
  private hoverTarget?: HTMLElement;
  // as in PoB: hold Shift over an item card to see the skill the item grants
  private skillCard = h("div", { className: "item-card hover-card skill-peek", hidden: true, role: "tooltip" });
  private skillTips = new WeakMap<Element, TipLine[][]>();
  private hoverCache = new Map<string, Promise<Preview>>();
  private hoverKeep: { leave: () => void; stay: () => void };

  constructor(private root: HTMLElement, private call: Call, private impact: (args?: Record<string, unknown>) => void) {
    document.body.append(this.hoverCard, this.skillCard);
    const hide = () => (this.skillCard.hidden = true);
    document.addEventListener("keydown", (e) => e.key === "Shift" && !e.repeat && this.showSkills());
    document.addEventListener("keyup", (e) => e.key === "Shift" && hide());
    window.addEventListener("blur", hide);
    this.hoverKeep = keepOpenOnHover(this.hoverCard, () => this.hideHover());
  }

  /**
   * Show PoB's preview of `id` (compared in `slot`) beside `target` while the pointer is on it.
   * With `compareTo` it also compares against that other version (see itemTooltip in the bridge).
   */
  private attachHover(target: HTMLElement, id: number | undefined, slot: string | undefined, compareTo?: number, compareLabel?: string) {
    if (!id) return;
    target.addEventListener("mouseenter", () => {
      // the item open in the editor is already on screen: no popover over it
      if (this.open && id === this.itemId) return this.hideHover();
      this.hoverKeep.stay();
      this.hoverTarget = target;
      const key = `${id}|${slot ?? ""}|${compareTo ?? ""}`;
      let p = this.hoverCache.get(key);
      if (!p) {
        p = this.call("itemTooltip", { id, slot, compareTo, compareLabel }, true) as Promise<Preview>;
        p.catch(() => this.hoverCache.delete(key));
        this.hoverCache.set(key, p);
      }
      p.then((preview) => {
        if (this.hoverTarget !== target) return; // pointer already moved on
        this.hoverCard.className = `item-card hover-card ${RARITY[preview.rarity] ?? ""}`;
        this.hoverCard.replaceChildren(...tooltipNodes(preview.lines));
        this.setSkills(this.hoverCard, preview);
        this.hoverCard.hidden = false;
        this.hoverCard.scrollTop = 0;
        // right of the element, or left of it when there's no room; kept inside the window
        const r = target.getBoundingClientRect();
        const w = this.hoverCard.offsetWidth, ht = this.hoverCard.offsetHeight;
        const left = r.right + 10 + w <= window.innerWidth ? r.right + 10 : Math.max(8, r.left - w - 10);
        this.hoverCard.style.left = `${left}px`;
        this.hoverCard.style.top = `${Math.max(8, Math.min(r.top, window.innerHeight - ht - 8))}px`;
      }).catch(() => { });
    });
    target.addEventListener("mouseleave", () => this.hoverKeep.leave());
    wheelScrolls(target, this.hoverCard);
  }

  private showSkills() {
    // only over a card, so Shift while typing elsewhere shows nothing
    const card = this.hoverCard.hidden ? this.root.querySelector(".item-card:hover") : this.hoverCard;
    const skills = card && this.skillTips.get(card);
    if (!card || !skills) return;
    this.skillCard.replaceChildren(...skills.flatMap((lines, i) => [...(i ? [h("hr")] : []), ...tooltipNodes(lines)]));
    this.skillCard.style.left = "0px"; // measure at full width, not squeezed at its last position
    this.skillCard.hidden = false;
    const r = card.getBoundingClientRect();
    const w = this.skillCard.offsetWidth, ht = this.skillCard.offsetHeight;
    const left = r.left - w - 10 >= 8 ? r.left - w - 10 : Math.min(r.right + 10, window.innerWidth - w - 8);
    this.skillCard.style.left = `${left}px`;
    this.skillCard.style.top = `${Math.max(8, Math.min(r.top, window.innerHeight - ht - 8))}px`;
  }

  private setSkills(card: Element, preview: Preview) {
    if (preview.skills) this.skillTips.set(card, preview.skills);
    else this.skillTips.delete(card);
  }

  private hideHover() {
    this.skillCard.hidden = true;
    this.hoverTarget = undefined;
    this.hoverCard.hidden = true;
  }

  render(eq: Equipment) {
    this.eq = eq;
    this.advisor.clear();
    this.runes.clear();
    this.hoverCache.clear(); // stats may have changed
    // keep the selection when it still makes sense, else fall back to the slot's equipped item
    if (!eq.slots.some((s) => s.name === this.slot)) this.slot = (eq.slots.find((s) => s.itemId) ?? eq.slots[0])?.name;
    const fitting = this.fitting();
    if (!fitting.some((i) => i.id === this.itemId)) this.itemId = this.slotInfo()?.itemId ?? fitting[0]?.id;
    if (this.editing && !eq.items.some((i) => i.id === this.editing!.id)) this.editing = undefined;
    this.draw();
  }

  private slotInfo() {
    return this.eq.slots.find((s) => s.name === this.slot);
  }

  private fitting() {
    return this.slot ? this.versionsFor(this.slot) : [];
  }

  /** A slot's versions: items that fit it and are equipped there or nowhere (not e.g. Weapon 2's item under Weapon 1). */
  private versionsFor(slot: string) {
    return this.eq.items.filter((i) => i.fits.includes(slot) && (i.equipped.length === 0 || i.equipped.includes(slot)));
  }

  private async select(slot: string | undefined, itemId: number | undefined): Promise<void> {
    const dirty = this.editing && this.editing.lines.join("\n") !== this.editing.saved;
    if (dirty && itemId !== this.editing!.id && !(await ask("Unsaved changes", "Discard your unsaved item edits?", "Discard"))) return;
    if (itemId !== this.editing?.id) this.editing = undefined;
    this.open = true;
    this.slot = slot;
    this.itemId = itemId;
    // clicking an item goes straight to editing it
    if (!this.editing && itemId) void this.startEdit(itemId);
    else this.draw();
  }

  /** Run an engine command; on success select the item it added (if any). */
  private run(cmd: string, args: Record<string, unknown>, selectAdded = false) {
    return this.call(cmd, args)
      .then((r) => {
        const added = (r as WithAdded | undefined)?.addedItemId;
        if (selectAdded && added) {
          const item = this.eq.items.find((i) => i.id === added);
          this.slot = item?.equipped[0] ?? (item && this.slot && item.fits.includes(this.slot) ? this.slot : item?.fits[0]) ?? this.slot;
          this.itemId = added;
          this.draw();
        }
        return r;
      })
      .catch(() => { }); // call() already shows the error in the status bar
  }

  /** Close the sheet before another build is shown; false if the user keeps their unsaved edits. */
  async leave() {
    if (this.open) await this.close();
    if (this.open) return false;
    this.slot = this.itemId = undefined;
    return true;
  }

  private async close() {
    const dirty = this.editing && this.editing.lines.join(String.fromCharCode(10)) !== this.editing.saved;
    if (dirty && !(await ask("Unsaved changes", "Discard your unsaved item edits?", "Discard"))) return;
    this.editing = undefined;
    this.open = this.pasting = false;
    this.draw();
  }

  private draw() {
    this.hideHover(); // the hovered element is about to be replaced
    // list and detail scroll on their own; keep both positions across redraws
    const scrolled = [...(this.root.querySelector(".sheet-body")?.children ?? [])].map((c) => c.scrollTop);
    const height = this.root.querySelector<HTMLElement>(".item-sheet")?.offsetHeight;
    // the sheet lies over the equipment view, so what's under it never moves
    const under = [this.inventory(), h("p", { className: "muted small sheet-hint" }, "Click a slot to see its items, edit them or evaluate a new one.")];
    if (this.eq.items.some((i) => i.fits.length)) under.push(confirmButton("Remove all items", () => this.run("removeAllItems", {})));
    if (!this.open) {
      this.root.replaceChildren(...under);
      this.impact(undefined);
      return;
    }
    const body = h("div", { className: "sheet-body" }, this.versionsColumn(), this.pasting ? this.pasteBox() : this.previewColumn());
    const sheet = h(
      "section",
      { className: "item-sheet", ariaLabel: "Item editor" },
      h("header", { className: "sheet-head" }, h("strong", {}, ["Item editor", this.slotInfo()?.label].filter(Boolean).join(" · ")), h("span", { className: "spacer" }), tbtn("Close", "close", () => this.close(), "ghost", "Close (Esc)")),
      body,
    );
    // Esc closes the sheet, unless the editor or paste box already used it
    sheet.addEventListener("keydown", (e) => e.key === "Escape" && !e.defaultPrevented && (e.preventDefault(), void this.close()));
    this.root.replaceChildren(...under, sheet);
    // the sheet keeps its size (full height if just opened) until the preview is in
    if (sheet.querySelector(".item-panel .loading")) sheet.style.height = height ? `${height}px` : "70%";
    this.syncDirty();
    [...body.children].forEach((c, i) => (c.scrollTop = scrolled[i] ?? 0));
    // a selected version that isn't equipped: show what equipping it would do (edits report themselves)
    const item = this.eq.items.find((i) => i.id === this.itemId);
    if (!this.editing) this.impact(this.slot && item && !item.equipped.includes(this.slot) ? { id: item.id, slot: this.slot } : undefined);
  }

  /** Gear laid out like the in-game inventory; flasks and charms in a row below, other slots after. */
  private inventory() {
    const doll = h("div", { className: "doll" });
    const belt = h("div", { className: "doll-row" });
    const other = h("div", { className: "doll-row" });
    for (const s of this.eq.slots) {
      const area = INVENTORY_GRID[s.name];
      const tile = this.tile(s, !!area && area.big, !!area?.oneLine);
      if (area) {
        tile.style.gridArea = area.place;
        doll.append(tile);
      } else if (BELT_ROW.includes(s.name)) {
        if (s.name.startsWith("Flask")) tile.classList.add("tall");
        tile.style.order = String(BELT_ROW.indexOf(s.name)); // PoB lists charms before flasks
        belt.append(tile);
      } else {
        other.append(tile);
      }
    }
    return h(
      "section",
      { className: "inventory", ariaLabel: "Equipment" },
      doll,
      belt.childElementCount ? belt : null,
      other.childElementCount ? h("div", { className: "doll-other" }, h("span", { className: "muted small" }, "Other slots"), other) : null,
    );
  }

  private tile(s: EquipSlot, big: boolean, oneLine = false) {
    const item = this.eq.items.find((i) => i.id === s.itemId);
    const name = item ? shortName(item) : "";
    const runes = item?.runes ?? [];
    const held = runes.map((r) => (r === "None" ? "empty" : r)).join(", ");
    const title = `${s.label}: ${item ? item.name : "empty"}${held ? `. Rune sockets: ${held}` : ""}`;
    const tile = h(
      "button",
      {
        type: "button",
        className: `gear-tile ${item ? RARITY[item.rarity] ?? "" : "empty"}${this.open && s.name === this.slot ? " on" : ""}`,
        title: item ? "" : title, // filled tiles show PoB's item card on hover instead
        ariaLabel: title,
        ariaPressed: String(this.open && s.name === this.slot),
        onclick: () => this.select(s.name, s.itemId ?? this.versionsFor(s.name)[0]?.id),
      },
      !item
        ? h("span", { className: "tile-label" }, SLOT_LABEL[s.name] ?? s.label)
        : oneLine
          ? h("span", { className: "tile-name one-line" }, name)
          : big
            ? h("span", { className: "tile-name" }, name, item.base && item.base !== name ? h("span", { className: "tile-base" }, item.base) : null)
            : h("span", { className: "tile-glyph" }, glyph(name)),
    );
    // a socket under the pointer shows its rune instead of the item's card
    const effects = item?.runeEffects ?? [];
    const socketHover = (hole: HTMLElement, i: number) => {
      explain(hole, runeText({ name: runes[i], label: effects[i] ?? "" }));
      hole.removeAttribute("tabindex"); // inside the tile's button; its label lists the runes
      hole.addEventListener("mouseenter", () => this.hideHover());
      hole.addEventListener("mouseleave", (e) => tile.contains(e.relatedTarget as Node | null) && tile.dispatchEvent(new MouseEvent("mouseenter")));
    };
    if (runes.length) tile.append(runeSockets(runes, socketHover));
    if (item) {
      // the item's picture replaces the text once it has loaded (on demand, cached by itemart.ts)
      itemArtUrl(shortName(item), item.base, item.rarity === "UNIQUE" || item.rarity === "RELIC").then((url) => {
        if (!url) return;
        tile.append(h("img", { src: url, alt: "", className: "tile-art", draggable: false }));
        tile.classList.add("has-art");
      });
    }
    this.attachHover(tile, item?.id, s.name);
    return tile;
  }

  /** Which stats to look for on the next item in this slot, judged on the selected one. */
  private statAdvice() {
    const about = `${this.slot}|${this.itemId}`;
    if (about !== this.advised) (this.advisor.clear(), this.runes.clear(), this.tried.clear(), (this.rune = undefined));
    this.advised = about;
    if (!this.slot || !this.itemId) return [];
    const stats = this.advisor.block("Stats to look for", (row) => this.statCard(row));
    if (!this.eq.items.find((i) => i.id === this.itemId)?.sockets) return [stats];
    return [stats, this.runes.block("Best runes and soul cores", (row) => this.statCard(row))];
  }

  /** Click adds this stat to those shown on the main skill, on top of the saved item; click again to take it out. */
  private statCard(row: StatRow) {
    const on = row.detail ? this.rune?.text === row.text : this.tried.has(row.text);
    const card = h("button", { type: "button", className: `stat-advice card${on ? " selected" : ""}`, ariaPressed: String(on), title: "Click to see the effect on your main skill; you can pick several" }, h("span", {}, row.text, ...(row.detail ? [h("small", { className: "muted" }, row.detail)] : [])), gain(row));
    if (row.detail) {
      // a rune or soul core: its art, which the game files under the same name as a base item
      const art = h("span", { className: "rune-art" });
      card.prepend(art);
      itemArtUrl(row.text, row.text, false).then((url) => url && art.append(h("img", { src: url, alt: "", draggable: false })));
    }
    // marked in place: redrawing the sheet would let the editor's own preview replace this one
    const mark = (el: Element, selected: boolean) => (el.classList.toggle("selected", selected), el.setAttribute("aria-pressed", String(selected)));
    if (row.detail) card.classList.add("rune");
    card.onclick = () => {
      const selected = !card.classList.contains("selected");
      if (row.detail) {
        this.rune = selected ? row : undefined;
        for (const other of this.root.querySelectorAll(".stat-advice.rune")) mark(other, false);
      } else if (selected) this.tried.add(row.text);
      else this.tried.delete(row.text);
      mark(card, selected);
      const any = this.rune || this.tried.size;
      this.impact(any && this.slot ? { id: this.itemId, text: this.rune?.item, add: [...this.tried], slot: this.slot } : undefined);
    };
    return card;
  }

  private versionsColumn() {
    const col = h("div", { className: "versions", role: "group", ariaLabel: "Versions" });
    // number versions that share a name, so copies are told apart
    const seen = new Map<string, number>();
    const label = new Map<number, string>(); // "v2" etc., for copies that share a name
    for (const item of this.fitting()) {
      const n = (seen.get(item.name) ?? 0) + 1;
      seen.set(item.name, n);
      if (n > 1) label.set(item.id, `v${n}`);
    }
    const selected = this.eq.items.find((i) => i.id === this.itemId);
    for (const item of this.fitting()) {
      const n = Number(label.get(item.id)?.slice(1) ?? 1);
      const here = item.equipped.includes(this.slot!);
      const state = here ? "Equipped" : "Not equipped";
      const chip = h(
        "button",
        { type: "button", className: `version-btn${item.id === this.itemId && !this.pasting ? " on" : ""}${here ? " equipped" : ""}`, onclick: () => ((this.pasting = false), this.select(this.slot, item.id)) },
        h("span", { className: RARITY[item.rarity] ?? "" }, shortName(item), n > 1 ? h("span", { className: "muted" }, ` · v${n}`) : null),
        h("span", { className: "muted small" }, state),
      );
      // compare with the selected version (also when it's the equipped one): this section comes first in
      // the card, while PoB's own "Equipping this item…" list is often long and cut off at the bottom
      const compareTo = selected && selected.id !== item.id ? selected.id : undefined;
      itemArtUrl(shortName(item), item.base, item.rarity === "UNIQUE" || item.rarity === "RELIC").then((url) => {
        if (!url) return;
        chip.prepend(h("img", { src: url, alt: "", className: "version-art", draggable: false }));
        chip.classList.add("has-art");
      });
      this.attachHover(chip, item.id, this.slot, compareTo, compareTo ? label.get(compareTo) : undefined);
      const equip = !here && this.slot ? tbtn("Equip", "swap", () => this.run("equipItem", { slot: this.slot, id: item.id }), "version-equip", "Equip") : null;
      equip?.setAttribute("aria-label", `Equip ${item.name}`);
      const remove = tbtn("", "trash", () => this.run("deleteItem", { id: item.id }), "icon-only version-remove", "Delete");
      remove.setAttribute("aria-label", `Delete ${item.name}`);
      col.append(h("div", { className: "version-row card" }, chip, equip, remove));
    }
    col.append(
      h(
        "button",
        { type: "button", className: `version-btn add${this.pasting ? " on" : ""}`, title: "Paste an item copied from the game or a trade site to see if it's an upgrade", ariaExpanded: String(this.pasting), onclick: () => ((this.pasting = !this.pasting), this.draw()) },
        h("span", {}, "+ Add item"),
        h("span", { className: "muted small" }, "Paste and evaluate"),
      ),
    );
    const advice = this.statAdvice();
    col.append(...advice);
    return col;
  }

  private pasteBox() {
      const text = h("textarea", { rows: 7, spellcheck: false, placeholder: "Item Class: Wands\nRarity: Rare\n…", ariaLabel: "Item text" });
      const close = () => ((this.pasting = false), this.draw());
      const card = h("div", { className: "item-card" });
      const status = h("p", { className: "item-status small" });
      const keep = tbtn("Add item", "check", () => {
        this.pasting = false;
        this.run("addItem", { text: toGameText(text.value) }, true);
      }, "primary", "Add it to this slot's versions");
      const result: HTMLElement = h("div", { className: "paste-result", hidden: true }, card, h("div", { className: "item-toolbar plain" }, tbtn("Try another", "clipboard", () => ((result.hidden = true), (text.hidden = false), (text.value = ""), text.focus()), "ghost"), h("span", { className: "spacer" }), keep));
      // evaluate first: show PoB's tooltip with the stat changes against what's equipped, nothing is added yet
      const evaluate = () => {
        if (!text.value.trim()) return text.focus();
        text.hidden = true;
        result.hidden = false;
        this.loadPreview(card, status, { text: toGameText(text.value), slot: this.slot });
        if (this.slot) this.impact({ text: toGameText(text.value), slot: this.slot });
      };
      text.addEventListener("paste", () => setTimeout(evaluate));
      text.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") (e.preventDefault(), evaluate());
      });
      const box = h(
          "div",
          { className: "paste-box" },
          h("div", { className: "paste-head" }, icon("clipboard"), h("strong", {}, "Evaluate an item"), h("span", { className: "spacer" }), tbtn("", "close", close, "ghost icon-only", "Close (Esc)")),
          h("p", { className: "muted small" }, "In game, hover the item and press ", h("kbd", {}, "Ctrl"), " + ", h("kbd", {}, "C"), ". On the trade site, select the listing's text from the name to the last mod and copy it. Paste here to see what it changes, then add it if it's worth it."),
          text,
          result,
          status,
        );
    box.addEventListener("keydown", (e) => e.key === "Escape" && (e.preventDefault(), close()));
    queueMicrotask(() => text.focus());
    return box;
  }

  private previewColumn() {
    const col = h("div", { className: "item-panel", ariaLabel: "Item preview" });
    const item = this.eq.items.find((i) => i.id === this.itemId);
    if (!item) {
      col.append(h("p", { className: "muted" }, "Select an item to preview it."));
      return col;
    }
    const card = h("div", { className: `item-card loading ${RARITY[item.rarity] ?? ""}`, role: "status", ariaLabel: "Loading preview" });
    const status = h("p", { className: "item-status small", role: "status" });

    if (this.starting === item.id && !this.editing) {
      col.append(card);
      return col;
    }

    if (this.editing?.id === item.id) {
      const editing = this.editing;
      // the card's stat lines are the editor: they write back to the item text
      const adder = this.statAdder(item.id, (mod) => {
        // PoB writes flags such as "Corrupted" after the mods
        const flag = editing.lines.findIndex((l) => l === "Corrupted" || l === "Mirrored");
        editing.lines.splice(flag < 0 ? editing.lines.length : flag, 0, mod);
        changed();
      });
      const toggle = (i: number, checked: boolean, shown: string) => {
        const box = h("input", { type: "checkbox", className: "tip-toggle", checked, title: checked ? "Switch off to see what this stat gives" : "Switch back on", ariaLabel: `Use ${shown}` });
        box.onchange = () => {
          if (box.checked) editing.off.delete(i);
          else editing.off.set(i, shown);
          status.textContent = "";
          changed();
        };
        return box;
      };
      const editInCard = (lines: TipLine[], focused?: Focused) => {
        const mods = editing.lines.findIndex((l) => l.startsWith("Implicits:")) + 1;
        if (!mods) return;
        const used = new Set<number>();
        lines.forEach((tip, n) => {
          const shown = stripCodes(tip.text ?? "");
          const i = editing.lines.findIndex((l, j) => j >= mods && !used.has(j) && !editing.off.has(j) && !!l && modKey(l) === modKey(shown));
          if (i < 0 || tip.title || tip.sep) return;
          used.add(i);
          // PoB rebuilds these from the socketed runes, so editing or blanking one has no effect
          if (editing.lines[i].includes("{rune}")) return;
          let tags = editing.lines[i].match(/^(\{[^}]*\})*/)![0];
          let value = editing.lines[i].slice(tags.length);
          // a rolled range: edit the number PoB shows, which then replaces the range
          if (/\(-?[\d.]+--?[\d.]+\)/.test(value)) (value = shown), (tags = tags.replace(/\{range:[^}]*\}/, ""));
          const input = h("textarea", { className: "tip-edit-line", rows: 1, value, spellcheck: false, ariaLabel: "Edit stat" });
          input.dataset.line = String(i);
          input.style.color = (card.children[n].querySelector("span") as HTMLElement | null)?.style.color ?? "";
          // only the numbers may change: anything else is kept in the box, marked, and dropped on leaving it
          let valid = value;
          const mark = () => {
            const bad = modKey(input.value) !== modKey(valid);
            input.setAttribute("aria-invalid", String(bad));
            status.textContent = bad ? "Only the numbers can be changed. To change a stat, remove it and add a new one." : "";
            status.classList.toggle("error", bad);
            return bad;
          };
          input.onblur = () => {
            if (input.isConnected && input.getAttribute("aria-invalid") === "true") (input.value = valid), mark();
          };
          const write = () => {
            if (mark()) return;
            editing.lines[i] = tags + (valid = input.value);
            changed();
          };
          input.oninput = write;
          input.onkeydown = (e) => {
            if (e.key === "Enter") return e.preventDefault();
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            const r = nudgeNumber(input.value, input.selectionStart ?? 0, (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1));
            if (!r) return;
            e.preventDefault();
            input.value = r.line;
            input.setSelectionRange(r.caret, r.caret);
            write();
          };
          // an empty line is ignored by PoB, so removing a stat keeps the other line numbers stable
          const remove = h("button", { type: "button", className: "tip-remove", textContent: "✕", title: "Remove this stat", ariaLabel: `Remove ${value}`, onclick: () => ((editing.lines[i] = ""), ((card.children[n] as HTMLElement).hidden = true), (status.textContent = ""), changed()) });
          const on = toggle(i, true, input.value);
          card.children[n].classList.add("tip-stat");
          (card.children[n] as HTMLElement).dataset.line = String(i);
          card.children[n].replaceChildren(on, input, remove);
          if (focused?.line !== input.dataset.line) return;
          if (focused.draft !== undefined) (input.value = focused.draft), mark();
          input.focus();
          input.setSelectionRange(focused.caret, focused.caret);
        });
        card.append(adder);
        // PoB's preview leaves out the switched-off stats: list them where they were
        for (const [i, shown] of [...editing.off].sort(([a], [b]) => a - b)) {
          const remove = h("button", { type: "button", className: "tip-remove", textContent: "✕", title: "Remove this stat", ariaLabel: `Remove ${shown}`, onclick: () => ((editing.lines[i] = ""), editing.off.delete(i), row.remove(), changed()) });
          const row: HTMLElement = h("div", { className: "tip-stat off" }, toggle(i, false, shown), h("span", { className: "tip-off-text" }, shown), remove);
          row.dataset.line = String(i);
          const stats = [...card.querySelectorAll<HTMLElement>(":scope > .tip-stat")];
          const next = stats.find((s) => Number(s.dataset.line) > i);
          if (next) next.before(row);
          else (stats[stats.length - 1] ?? adder.previousElementSibling)?.after(row);
          if (!row.isConnected) adder.before(row);
        }
      };
      const changed = (): void => {
        this.syncDirty();
        // switched-off stats are blanked for the preview only
        this.schedulePreview(card, status, item.id, editing.lines.map((l, i) => (editing.off.has(i) ? "" : l)).join("\n"), editInCard);
      };
      const text = () => editing.lines.join("\n");
      const cancel = () => ((this.editing = undefined), this.draw());
      const saveInPlace = () => this.save("saveItem", { id: item.id, text: text() }, false);
      // Ctrl+S saves, Esc cancels while editing
      col.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") (e.preventDefault(), saveInPlace());
        else if (e.key === "Escape") (e.preventDefault(), cancel());
      });
      col.append(
        h(
          "div",
          { className: "item-toolbar" },
          tbtn("Cancel", "close", cancel, "ghost", "Discard edits (Esc)"),
          h("span", { className: "spacer" }),
          h(
            "div",
            { className: "tgroup" },
            tbtn("Save as new", "copy", () => this.save("addItemVersion", { text: text() }, true), "", "Keep this item and add the edit as a separate version"),
          ),
          tbtn("Save", "check", saveInPlace, "primary", "Save changes to this item (Ctrl+S)"),
          h("p", { className: "dirty-warning", role: "alert", hidden: true }, "Unsaved changes. Save or cancel them before equipping."),
        ),
        status,
        item.sockets ? this.socketRows(editing, status, changed) : "",
        h("p", { className: "edit-hint small" }, "✎ Click a boxed stat to edit its number. ↑/↓ change it by 1 (Shift: 10). Untick a stat to see what it gives; saving keeps it."),
        card,
      );
      changed();
      return col;
    }

    const here = this.slot ? item.equipped.includes(this.slot) : false;
    const copyBtn = tbtn("Copy text", "clipboard", () => this.copyText(item.id, copyBtn, status), "", "Copy the item in game text format");
    // delete asks for a second click instead of a dialog; resets after a few seconds
    const deleteBtn = tbtn("Delete", "trash", () => {
      if (deleteBtn.classList.contains("confirm")) return this.run("deleteItem", { id: item.id });
      deleteBtn.classList.add("confirm");
      setLabel(deleteBtn, "Click again to delete");
      setTimeout(() => (deleteBtn.classList.remove("confirm"), setLabel(deleteBtn, "Delete")), 3000);
    }, "ghost danger", "Delete this item version");
    col.append(
      h(
        "div",
        { className: "item-toolbar" },
        tbtn("Edit", "edit", () => this.startEdit(item.id), "primary", "Edit the item's lines and see the stat impact before saving"),
        h(
          "div",
          { className: "tgroup" },
          tbtn("Duplicate", "copy", () => this.run("copyItem", { id: item.id }, true), "", "Make a copy to experiment with"),
          copyBtn,
          this.slot && here ? tbtn("Unequip", "unequip", () => this.run("equipItem", { slot: this.slot }), "", "Take this item off") : null,
        ),
        h("span", { className: "spacer" }),
        deleteBtn,
      ),
      h("p", { className: "muted small" }, "Hover an item to see its details and stat impact."),
      status,
    );
    return col;
  }

  /** A picker per rune socket. A change rewrites the edited text, so it is previewed and saved like any edit. */
  private socketRows(editing: { lines: string[]; off: Map<number, string> }, status: HTMLElement, changed: () => void) {
    const box = h("div", { className: "socket-rows", role: "group", ariaLabel: "Rune sockets" });
    const text = () => editing.lines.join(String.fromCharCode(10));
    type Options = { sockets: string[]; runes: Rune[] };
    const choose = (socket: number, rune: string) => {
      this.picker.close();
      for (const b of box.querySelectorAll("button")) b.disabled = true;
      this.call("setRune", { text: text(), socket: socket + 1, rune }, true)
        .then((next) => {
          editing.lines = String(next).trimEnd().split(String.fromCharCode(10));
          editing.off.clear(); // line numbers have moved
          changed();
        })
        .catch((e) => ((status.textContent = errorText(e)), status.classList.add("error")))
        .finally(() => fill(socket));
    };
    const fill = (focus?: number) =>
      this.call("socketOptions", { text: text() }, true)
        .then((r) => {
          const { sockets, runes } = r as Options;
          this.picker.close();
          box.replaceChildren(
            ...(Array.isArray(sockets) ? sockets : []).map((held, i) => {
              const button = h("button", { type: "button", className: "rune-pick", ariaHasPopup: "listbox", ariaLabel: `Rune socket ${i + 1}: ${held === "None" ? "empty" : held}` },
                runeText(runes.find((x) => x.name === held) ?? { name: held, label: "" }), h("span", { ariaHidden: "true" }, "▾"));
              button.onclick = () => this.openRunes(button, runes, held, (name) => sockets.filter((s, j) => j !== i && s === name).length, (name) => choose(i, name));
              return h("div", { className: "socket-row" }, runeSockets([held]), button);
            }),
          );
          if (focus !== undefined) box.querySelectorAll("button")[focus]?.focus({ preventScroll: true });
        })
        .catch((e) => ((status.textContent = errorText(e)), status.classList.add("error")));
    fill();
    return box;
  }

  /** The runes that fit a socket, with a search box; arrows and Enter work as in the gem search. */
  private openRunes(anchor: HTMLElement, runes: Rune[], held: string, used: (name: string) => number, pick: (name: string) => void) {
    const input = h("input", { type: "search", placeholder: "Rune name or effect (fire, life…)", ariaLabel: "Search runes and soul cores" });
    const list = h("ul", { className: "gem-results rune-results", role: "listbox" });
    const full = (r: Rune) => !!r.limit && used(r.name) >= r.limit;
    let results: Rune[] = [];
    let rows: HTMLLIElement[] = [];
    let active = 0;
    const mark = () => rows.forEach((li, i) => (li.classList.toggle("active", i === active), li.setAttribute("aria-selected", String(i === active))));
    const choose = (r?: Rune) => r && !full(r) && pick(r.name);
    const update = () => {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      results = runes.filter((r) => words.every((w) => `${r.name === "None" ? "empty socket" : r.name} ${r.label}`.toLowerCase().includes(w)));
      active = Math.max(0, input.value ? 0 : results.findIndex((r) => r.name === held));
      rows = results.map((r) => {
        const art = h("span", { className: "rune-art" });
        if (r.name === "None") art.append(h("span", { className: "rune-socket empty" }));
        else itemArtUrl(r.name, r.name, false).then((url) => url && art.append(h("img", { src: url, alt: "", draggable: false, loading: "lazy" })));
        const li = h("li", { role: "option", className: full(r) ? "full" : "", ariaDisabled: String(full(r)), onmousedown: (e: MouseEvent) => (e.preventDefault(), choose(r)) }, art, runeText(r));
        return li;
      });
      list.replaceChildren(...(rows.length ? rows : [h("li", { className: "muted" }, "No matching runes")]));
      mark();
    };
    input.oninput = update;
    input.onkeydown = (e) => {
      if (e.key === "Enter") return e.preventDefault(), void choose(results[active]);
      if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || !rows.length) return;
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
      mark();
      rows[active].scrollIntoView({ block: "nearest" });
    };
    update();
    this.picker.open(anchor, input, list);
    input.focus();
    rows[active]?.scrollIntoView({ block: "center" });
  }

  /** The card's "add stat" button: search the affixes that can roll on this base, picking one adds it. */
  private statAdder(id: number, add: (mod: string) => void) {
    const button = h("button", { type: "button", textContent: "+ Add stat", ariaHasPopup: "listbox", disabled: true });
    this.call("affixOptions", { id }, true)
      .then((r) => {
        // an empty Lua table arrives as {}, not []
        const options = Array.isArray(r) ? (r as Affix[]) : [];
        button.disabled = !options.length;
        button.onclick = () => this.openStats(button, options, add);
      })
      .catch(() => {});
    return h("div", { className: "tip-add" }, button);
  }

  private openStats(anchor: HTMLElement, options: Affix[], add: (mod: string) => void) {
    const input = h("input", { type: "search", placeholder: "Stat name (life, fire res…)", ariaLabel: "Search stats" });
    const list = h("ul", { className: "gem-results stat-results", role: "listbox" });
    let results: Affix[] = [];
    let rows: HTMLLIElement[] = [];
    let active = 0;
    const mark = () => rows.forEach((li, i) => (li.classList.toggle("active", i === active), li.setAttribute("aria-selected", String(i === active))));
    const choose = (o?: Affix) => o && (this.picker.close(), add(o.text));
    const update = () => {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      results = [];
      rows = [];
      const nodes: HTMLLIElement[] = [];
      for (const [type, label] of [["Prefix", "Prefixes"], ["Suffix", "Suffixes"]]) {
        const group = options.filter((o) => o.type === type && words.every((w) => o.label.toLowerCase().includes(w)));
        if (group.length) nodes.push(h("li", { className: "gem-section muted" }, label));
        for (const o of group) {
          const li = h("li", { role: "option", onmousedown: (e: MouseEvent) => (e.preventDefault(), void choose(o)) }, o.label);
          results.push(o);
          rows.push(li);
          nodes.push(li);
        }
      }
      active = 0;
      list.replaceChildren(...(nodes.length ? nodes : [h("li", { className: "muted" }, "No matching stats")]));
      mark();
    };
    input.oninput = update;
    input.onkeydown = (e) => {
      if (e.key === "Enter") return e.preventDefault(), void choose(results[active]);
      if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || !rows.length) return;
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
      mark();
      rows[active].scrollIntoView({ block: "nearest" });
    };
    update();
    this.picker.open(anchor, input, list);
    input.focus();
  }

  /** Save the edit (in place, or as a new version); leave edit mode only if PoB accepted it. */
  private async save(cmd: string, args: Record<string, unknown>, selectAdded: boolean) {
    const r = await this.run(cmd, args, selectAdded);
    if (r) {
      this.editing = undefined;
      this.draw();
    }
  }

  /** Unsaved edits block equipping (it would leave them behind): disable the buttons and say why. */
  private syncDirty() {
    const dirty = !!this.editing && this.editing.lines.join(String.fromCharCode(10)) !== this.editing.saved;
    for (const button of this.root.querySelectorAll<HTMLButtonElement>(".version-equip, .version-remove")) {
      button.disabled = dirty;
      const what = `Equip: put this item in ${this.slotInfo()?.label ?? "this slot"}, replacing the equipped one`;
      const title = button.classList.contains("version-remove") ? "Delete" : what;
      button.title = dirty ? `${title}. Save or cancel your changes first.` : title;
    }
    const warning = this.root.querySelector<HTMLElement>(".dirty-warning");
    if (warning) warning.hidden = !dirty;
  }

  private async startEdit(id: number) {
    this.starting = id;
    this.draw();
    try {
      const text = (await this.call("itemText", { id }, true)) as string;
      if (this.itemId !== id) return; // another item was clicked meanwhile
      const saved = text.replace(/\n+$/, "");
      this.editing = { id, lines: saved.split("\n"), saved, off: new Map() };
    } catch {
      /* status bar shows the error */
    }
    if (this.starting !== id) return;
    this.starting = undefined;
    this.draw();
  }

  private async copyText(id: number, button: HTMLButtonElement, status: HTMLElement) {
    try {
      await navigator.clipboard.writeText((await this.call("itemText", { id }, true)) as string);
      button.classList.add("done");
      setLabel(button, "Copied");
      setTimeout(() => (button.classList.remove("done"), setLabel(button, "Copy text")), 1500);
    } catch (e) {
      status.textContent = errorText(e);
    }
  }

  private schedulePreview(card: HTMLElement, status: HTMLElement, id: number, text: string, decorate?: Decorate) {
    clearTimeout(this.previewTimer);
    this.previewTimer = window.setTimeout(() => {
      this.loadPreview(card, status, { id, text, slot: this.slot }, decorate);
      if (this.slot) this.impact({ text, slot: this.slot });
    }, 350);
  }

  /** Load PoB's tooltip into the card; ignores answers that arrive after a newer request. */
  private loadPreview(card: HTMLElement, status: HTMLElement, args: Record<string, unknown>, decorate?: Decorate) {
    const seq = ++this.previewSeq;
    card.classList.add("stale");
    this.call("itemTooltip", args, true)
      .then((r) => {
        if (seq !== this.previewSeq) return;
        const p = r as Preview;
        card.className = `item-card ${RARITY[p.rarity] ?? ""}`;
        card.removeAttribute("role"); // it only announced the loading
        card.removeAttribute("aria-label");
        // re-rendering drops the focused card input: remember it and put the caret back
        const a = document.activeElement;
        const focused = a instanceof HTMLTextAreaElement && card.contains(a)
          ? { line: a.dataset.line!, caret: a.selectionStart, draft: a.getAttribute("aria-invalid") === "true" ? a.value : undefined }
          : undefined;
        card.replaceChildren(...tooltipNodes(p.lines));
        this.setSkills(card, p);
        decorate?.(p.lines, focused);
        if (focused?.draft === undefined) {
          status.textContent = "";
          status.classList.remove("error");
        }
        this.releaseSheet();
      })
      .catch((e) => {
        if (seq !== this.previewSeq) return;
        card.classList.remove("stale", "loading");
        status.textContent = errorText(e);
        status.classList.add("error");
        this.releaseSheet();
      });
  }

  private releaseSheet() {
    this.root.querySelector<HTMLElement>(".item-sheet")?.style.removeProperty("height");
  }
}
