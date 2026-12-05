// "What would help most": a Damage / Survival pair of buttons and the answers under them.

import { h } from "./dom";

export type By = "damage" | "survival";
type Row = { gain: number; by?: By };

/** Holds one question's state, so a view that redraws can put the same block back. */
export class Advisor<R extends Row> {
  private by?: By;
  private rows?: R[];
  private seq = 0;
  private shown = 0; // how many answers are on screen, when they come a page at a time

  private collapsed = false;

  constructor(private ask: (by: By) => Promise<unknown>, private redraw: () => void) { }

  /** The build or the thing asked about changed: the answers no longer hold. */
  clear() {
    this.seq++;
    this.by = this.rows = undefined;
  }

  private run(by: By) {
    const seq = ++this.seq;
    this.by = by;
    this.rows = undefined;
    this.shown = 0;
    this.collapsed = false;
    this.redraw();
    const done = (rows: R[]) => seq === this.seq && ((this.rows = rows.map((r) => ({ ...r, by }))), this.redraw());
    this.ask(by)
      .then((r) => done(Array.isArray(r) ? (r as R[]) : [])) // an empty Lua table arrives as {}
      .catch(() => done([]));
  }

  /** `page` shows that many answers, with a button for the next ones. `collapsible` lets the heading fold them away. */
  block(label: string, card: (row: R) => HTMLElement, page = Infinity, collapsible = false) {
    const shown = this.shown || page;
    const more = () => ((this.shown = shown + page), this.redraw());
    const button = (by: By, text: string) =>
      h("button", { type: "button", className: `advisor-by${this.by === by ? " on" : ""}`, textContent: text, ariaPressed: String(this.by === by), onclick: () => this.run(by) });
    const answer = !this.by
      ? []
      : !this.rows
        ? [h("p", { className: "advice-loading muted", role: "status" }, "Calculating…")]
        : this.rows.length
          ? [...this.rows.slice(0, shown).map(card), ...(this.rows.length > shown ? [h("button", { type: "button", className: "advisor-by", textContent: "Show more", onclick: more })] : [])]
          : [h("p", { className: "muted" }, "Nothing found that would help.")];
    const folds = collapsible && !!this.rows?.length;
    const heading = folds
      ? h("button", { type: "button", className: "card-label advisor-fold", ariaExpanded: String(!this.collapsed), title: this.collapsed ? "Show the list" : "Hide the list", onclick: () => ((this.collapsed = !this.collapsed), this.redraw()) }, label, h("span", { ariaHidden: "true" }, this.collapsed ? "▼" : "▲"))
      : h("span", { className: "card-label" }, label);
    return h("div", { className: "advisor" }, heading, h("div", { className: "advisor-bys" }, button("damage", "Damage"), button("survival", "Survival")), ...(folds && this.collapsed ? [] : answer));
  }
}

/** A percentage with the stat it raises: damage is the main skill's DPS, survival is effective HP. */
export const gain = (row: Row) =>
  h("b", {}, `+${row.gain < 10 ? row.gain.toFixed(1) : Math.round(row.gain)}% `, h("small", {}, row.by === "survival" ? "effective HP" : "DPS"));
