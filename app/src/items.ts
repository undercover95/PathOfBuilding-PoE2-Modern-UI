// Items tab: gear slots, the versions of items that fit the selected slot, and PoB's item preview
// with inline editing. Every preview is PoB's own item tooltip (bridge itemTooltip), including its
// stat comparison, so unsaved edits show their impact on the build before saving.

import { h, keepOpenOnHover, wheelScrolls } from "./dom";
import { tooltipNodes, type TipLine } from "./pobtext";
import { itemArtUrl } from "./itemart";

export type EquipSlot = { name: string; label: string; itemId?: number };
export type Item = { id: number; name: string; base?: string; rarity: string; fits: string[]; equipped: string[] };
export type Equipment = { slots: EquipSlot[]; items: Item[] };
type Call = (cmd: string, args?: Record<string, unknown>, quiet?: boolean) => Promise<unknown>;
type Preview = { lines: TipLine[]; rarity: string };
type WithAdded = { addedItemId?: number };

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

// Small line icons for the item toolbar (static, trusted markup).
const ICONS: Record<string, string> = {
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  clipboard: '<rect x="6" y="5" width="12" height="16" rx="2"/><path d="M9 5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1"/><path d="M9 11h6M9 15h4"/>',
  equip: '<path d="M12 4v11"/><path d="M8 11l4 4 4-4"/><path d="M5 20h14"/>',
  unequip: '<path d="M12 15V4"/><path d="M8 8l4-4 4 4"/><path d="M5 20h14"/>',
  trash: '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>',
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

export class ItemsView {
  private eq: Equipment = { slots: [], items: [] };
  private slot?: string;
  private itemId?: number;
  private editing?: { id: number; lines: string[] };
  private previewSeq = 0;
  private previewTimer = 0;
  private pasting = false;
  // view mode: PoB's item card floats beside the hovered tile/chip; cached until the build changes
  private hoverCard = h("div", { className: "item-card hover-card", hidden: true, role: "tooltip" });
  private hoverTarget?: HTMLElement;
  private hoverCache = new Map<string, Promise<Preview>>();
  private hoverKeep: { leave: () => void; stay: () => void };

  constructor(private root: HTMLElement, private call: Call) {
    document.body.append(this.hoverCard);
    this.hoverKeep = keepOpenOnHover(this.hoverCard, () => this.hideHover());
  }

  /**
   * Show PoB's preview of `id` (compared in `slot`) beside `target` while the pointer is on it.
   * With `compareTo` it also compares against that other version (see itemTooltip in the bridge).
   */
  private attachHover(target: HTMLElement, id: number | undefined, slot: string | undefined, compareTo?: number, compareLabel?: string) {
    if (!id) return;
    target.addEventListener("mouseenter", () => {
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

  private hideHover() {
    this.hoverTarget = undefined;
    this.hoverCard.hidden = true;
  }

  render(eq: Equipment) {
    this.eq = eq;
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

  private select(slot: string | undefined, itemId: number | undefined): void {
    if (this.editing && itemId !== this.editing.id && !confirm("Discard your unsaved item edits?")) return;
    if (itemId !== this.editing?.id) this.editing = undefined;
    this.slot = slot;
    this.itemId = itemId;
    this.draw();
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

  private draw() {
    this.hideHover(); // the hovered element is about to be replaced
    this.root.replaceChildren(this.inventory(), h("section", { className: "item-detail" }, this.versionsColumn(), this.previewColumn()));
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
    const title = `${s.label}: ${item ? item.name : "empty"}`;
    const tile = h(
      "button",
      {
        type: "button",
        className: `gear-tile ${item ? RARITY[item.rarity] ?? "" : "empty"}${s.name === this.slot ? " on" : ""}`,
        title: item ? "" : title, // filled tiles show PoB's item card on hover instead
        ariaLabel: title,
        ariaPressed: String(s.name === this.slot),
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

  private versionsColumn() {
    const slot = this.slotInfo();
    const col = h("div", { className: "versions", role: "group", ariaLabel: "Items for this slot" }, h("h3", {}, slot ? slot.label : "Items"));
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
        { type: "button", className: `version-btn${item.id === this.itemId ? " on" : ""}${here ? " equipped" : ""}`, onclick: () => this.select(this.slot, item.id) },
        h("span", { className: RARITY[item.rarity] ?? "" }, item.name, n > 1 ? h("span", { className: "muted" }, ` · v${n}`) : null),
        h("span", { className: "muted small" }, state),
      );
      // compare with the selected version (also when it's the equipped one): this section comes first in
      // the card, while PoB's own "Equipping this item…" list is often long and cut off at the bottom
      const compareTo = selected && selected.id !== item.id ? selected.id : undefined;
      this.attachHover(chip, item.id, this.slot, compareTo, compareTo ? label.get(compareTo) : undefined);
      col.append(chip);
    }
    if (!this.fitting().length) col.append(h("p", { className: "muted small" }, "No items for this slot yet."));

    const addRow = h("div", { className: "versions-add" }, h("button", { type: "button", className: `add-item-btn${this.pasting ? " on" : ""}`, title: "Paste an item copied from the game or a trade site to see if it's an upgrade", ariaExpanded: String(this.pasting), onclick: () => ((this.pasting = !this.pasting), this.draw()) }, icon("plus"), h("span", {}, "Add / evaluate item")));
    col.append(addRow);
    if (this.pasting) {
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
      };
      text.addEventListener("paste", () => setTimeout(evaluate));
      text.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") (e.preventDefault(), evaluate());
      });
      addRow.addEventListener("keydown", (e) => e.key === "Escape" && (e.preventDefault(), close()));
      addRow.append(
        h(
          "div",
          { className: "paste-box" },
          h("div", { className: "paste-head" }, icon("clipboard"), h("strong", {}, "Evaluate an item"), h("span", { className: "spacer" }), tbtn("", "close", close, "ghost icon-only", "Close (Esc)")),
          h("p", { className: "muted small" }, "In game, hover the item and press ", h("kbd", {}, "Ctrl"), " + ", h("kbd", {}, "C"), ". On the trade site, select the listing's text from the name to the last mod and copy it. Paste here to see what it changes, then add it if it's worth it."),
          text,
          result,
          status,
        ),
      );
      queueMicrotask(() => text.focus());
    }
    return col;
  }

  private previewColumn() {
    const col = h("div", { className: "item-panel", ariaLabel: "Item preview" });
    const item = this.eq.items.find((i) => i.id === this.itemId);
    if (!item) {
      col.append(h("p", { className: "muted" }, "Select an item to preview it."));
      return col;
    }
    const card = h("div", { className: `item-card ${RARITY[item.rarity] ?? ""}` }, h("p", { className: "muted small" }, "Loading preview…"));
    const status = h("p", { className: "item-status small", role: "status" });

    if (this.editing?.id === item.id) {
      const editing = this.editing;
      const editor = h("div", { className: "item-editor", role: "group", ariaLabel: "Item text" });
      const changed = () => this.schedulePreview(card, status, item.id, editing.lines.join("\n"));
      const drawLines = (focus?: number, caret?: number) => {
        editor.replaceChildren(
          ...editing.lines.map((text, i) => {
            const input = h("input", { type: "text", value: text, className: "item-line", ariaLabel: `Line ${i + 1}`, spellcheck: false });
            input.oninput = () => ((editing.lines[i] = input.value), changed());
            input.onkeydown = (e) => {
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                const r = nudgeNumber(input.value, input.selectionStart ?? 0, (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1));
                if (!r) return;
                e.preventDefault();
                input.value = editing.lines[i] = r.line;
                input.setSelectionRange(r.caret, r.caret);
                changed();
              } else if (e.key === "Enter") {
                e.preventDefault();
                editing.lines.splice(i + 1, 0, "");
                drawLines(i + 1, 0);
              } else if (e.key === "Backspace" && input.value === "" && editing.lines.length > 1) {
                e.preventDefault();
                editing.lines.splice(i, 1);
                drawLines(Math.max(0, i - 1));
                changed();
              }
            };
            return input;
          }),
          h("button", { type: "button", className: "add-line", textContent: "+ Add line", onclick: () => (editing.lines.push(""), drawLines(editing.lines.length - 1, 0)) }),
        );
        if (focus !== undefined) {
          const input = editor.querySelectorAll("input")[focus] as HTMLInputElement | undefined;
          input?.focus();
          if (input && caret !== undefined) input.setSelectionRange(caret, caret);
        }
      };
      drawLines();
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
            tbtn("Save as new version", "copy", () => this.save("addItemVersion", { text: text() }, true), "", "Keep this item and add the edit as a separate version"),
            // an unequipped version: save the edit and put it on in one step
            this.slot && !item.equipped.includes(this.slot) ? tbtn("Save and equip", "equip", () => this.saveAndEquip(item.id, text()), "", "Save this version and equip it here") : null,
          ),
          tbtn("Save", "check", saveInPlace, "primary", "Save changes to this item (Ctrl+S)"),
        ),
        status,
        // editor beside the live preview (wraps under it on narrow windows)
        h(
          "div",
          { className: "item-work" },
          h("div", { className: "item-edit-col" }, h("p", { className: "muted small" }, "Edit any line. ↑/↓ change the number under the cursor (Shift: ±10). The preview shows the impact before you save."), editor),
          card,
        ),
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
        this.slot && !here ? tbtn("Equip here", "equip", () => this.run("equipItem", { slot: this.slot, id: item.id }), "primary", "Put this version on in this slot") : null,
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

  /** Save the edit (in place, or as a new version); leave edit mode only if PoB accepted it. */
  private async save(cmd: string, args: Record<string, unknown>, selectAdded: boolean) {
    const r = await this.run(cmd, args, selectAdded);
    if (r) {
      this.editing = undefined;
      this.draw();
    }
  }

  private async saveAndEquip(id: number, text: string) {
    const slot = this.slot;
    if (!(await this.run("saveItem", { id, text }))) return; // PoB rejected the edit: stay in edit mode
    if (!(await this.run("equipItem", { slot, id }))) return;
    this.editing = undefined;
    this.draw();
  }

  private async startEdit(id: number) {
    try {
      const text = (await this.call("itemText", { id }, true)) as string;
      this.editing = { id, lines: text.replace(/\n+$/, "").split("\n") };
      this.draw();
    } catch {
      /* status bar shows the error */
    }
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

  private schedulePreview(card: HTMLElement, status: HTMLElement, id: number, text: string) {
    clearTimeout(this.previewTimer);
    this.previewTimer = window.setTimeout(() => this.loadPreview(card, status, { id, text, slot: this.slot }), 350);
  }

  /** Load PoB's tooltip into the card; ignores answers that arrive after a newer request. */
  private loadPreview(card: HTMLElement, status: HTMLElement, args: Record<string, unknown>) {
    const seq = ++this.previewSeq;
    card.classList.add("stale");
    this.call("itemTooltip", args, true)
      .then((r) => {
        if (seq !== this.previewSeq) return;
        const p = r as Preview;
        card.className = `item-card ${RARITY[p.rarity] ?? ""}`;
        card.replaceChildren(...tooltipNodes(p.lines));
        status.textContent = "";
        status.classList.remove("error");
      })
      .catch((e) => {
        if (seq !== this.previewSeq) return;
        card.classList.remove("stale");
        status.textContent = errorText(e);
        status.classList.add("error");
      });
  }
}
