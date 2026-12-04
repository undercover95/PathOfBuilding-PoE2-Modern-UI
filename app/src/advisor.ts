// "What would help most": a Damage / Survival pair of buttons and the answers under them.

import { h } from "./dom";

export type By = "damage" | "survival";
const BYS: [By, string][] = [["damage", "Damage"], ["survival", "Survival"]];

/** Holds one question's state, so a view that redraws can put the same block back. */
export class Advisor<R> {
  private by?: By;
  private rows?: R[];
  private seq = 0;

  constructor(private ask: (by: By) => Promise<unknown>, private redraw: () => void, private bys = BYS) { }

  /** The build or the thing asked about changed: the answers no longer hold. */
  clear() {
    this.seq++;
    this.by = this.rows = undefined;
  }

  private run(by: By) {
    const seq = ++this.seq;
    this.by = by;
    this.rows = undefined;
    this.redraw();
    const done = (rows: R[]) => seq === this.seq && ((this.rows = rows), this.redraw());
    this.ask(by)
      .then((r) => done(Array.isArray(r) ? (r as R[]) : [])) // an empty Lua table arrives as {}
      .catch(() => done([]));
  }

  block(label: string, card: (row: R) => HTMLElement) {
    const button = (by: By, text: string) =>
      h("button", { type: "button", className: `advisor-by${this.by === by ? " on" : ""}`, textContent: text, ariaPressed: String(this.by === by), onclick: () => this.run(by) });
    const answer = !this.by
      ? []
      : !this.rows
        ? [h("p", { className: "advice-loading muted", role: "status" }, "Calculating…")]
        : this.rows.length
          ? this.rows.map(card)
          : [h("p", { className: "muted" }, "Nothing found.")];
    return h("div", { className: "advisor" }, h("span", { className: "card-label" }, label), h("div", { className: "advisor-bys" }, ...this.bys.map(([by, text]) => button(by, text))), ...answer);
  }
}

export const gain = (row: { gain: number }) => h("b", {}, `+${row.gain < 10 ? row.gain.toFixed(1) : Math.round(row.gain)}%`);
