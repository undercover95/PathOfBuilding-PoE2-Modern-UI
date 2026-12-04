// Sidebar cards: the biggest hit of each damage type the character survives (PoB's "Max Hit" stats), and
// small label/value cards.

import { explain, h, hideExplanation } from "./dom";

export type MaxHit = { kind: string; value: number };

export type Fact = { title: string; help: string; rows: { label: string; value: string }[] };

/** The avoidance card and any like it; the engine sends only the ones that apply. */
export function renderFacts(root: HTMLElement, facts?: Fact[]) {
  hideExplanation();
  const list = Array.isArray(facts) ? facts : []; // an empty Lua table arrives as {}
  root.hidden = !list.length;
  root.replaceChildren(
    ...list.map((f) => {
      const card = h(
        "article",
        { className: "fact card stats" },
        h("span", { className: "fact-label card-label" }, f.title),
        ...f.rows.map((r) => h("div", { className: "fact-row" }, h("span", {}, r.label), h("b", {}, r.value))),
      );
      explain(card, f.help);
      return card;
    }),
  );
}

export function renderSurvival(root: HTMLElement, hits?: MaxHit[]) {
  hideExplanation();
  // an empty Lua table arrives as {}
  const list = Array.isArray(hits) ? hits : [];
  root.hidden = !list.length;
  if (!list.length) return;
  const values = list.map((x) => x.value);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const card = h(
    "article",
    { className: "fact card survive" },
    h("span", { className: "fact-label card-label" }, "Biggest hit you survive"),
    ...list.map((x) => {
      const weakest = x.value === low && low < high;
      return h(
        "div",
        { className: `hit${weakest ? " weakest" : ""}` },
        h("span", {}, x.kind),
        h("meter", { min: 0, max: high, value: x.value, ariaHidden: "true" }),
        h("b", {}, Math.round(x.value).toLocaleString("en-US")),
      );
    }),
  );
  explain(card, "The largest single hit of each damage type that would not kill you from full, after resistances, armour and other defences. The one in red is where you die first. It does not count dodging, blocking or many small hits.");
  root.replaceChildren(card);
}
