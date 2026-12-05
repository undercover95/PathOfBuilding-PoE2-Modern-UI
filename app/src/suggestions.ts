// The supports that would raise the main skill's damage most: click to compare, double-click to apply.

import { explain, h } from "./dom";
import { iconUrl } from "./skills";

export type Advice = { group: number; skill: string; replace?: { index: number; name: string }; rows?: { gemId: string; name: string; gain: number }[] };
type Call = (cmd: string, args?: Record<string, unknown>, quiet?: boolean) => Promise<unknown>;

let timer = 0;
let latest = 0;
let pending = 0; // a single click waiting to become a comparison

/** Ranking tries every support, so it waits for edits to settle. Old advice is dropped meanwhile:
 *  its socket numbers may no longer match the build. */
export function scheduleSuggestions(call: Call, changed: (advice?: Advice | "loading") => void) {
  const seq = ++latest;
  changed("loading");
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    call("supportSuggestions", undefined, true)
      .then((r) => seq === latest && changed(r as Advice))
      .catch(() => seq === latest && changed()); // no advice beats an endless spinner
  }, 700);
}

/** Suggestion cards for the main skill's card. */
export function adviceNodes(call: Call, advice: Advice, selected: Set<string>, compare: (gemId: string, group: number, replace?: number) => void, peek: (art: HTMLElement, gemId: string, name: string, icon?: string) => void): HTMLElement[] {
  const { rows = [], replace, group } = advice;
  return rows.map((r) => {
    const icon = iconUrl(r.gemId);
    const title = h("strong", {}, r.name);
    const art = icon ? h("img", { className: "fact-icon", src: icon, alt: "" }) : h("span", { className: "fact-icon" });
    peek(art, r.gemId, r.name, icon); // the gem itself, over its icon
    const card = h(
      "button",
      { type: "button", className: `suggestion card${selected.has(r.gemId) ? " selected" : ""}`, ariaPressed: String(selected.has(r.gemId)) },
      art,
      title,
      h("b", {}, `+${Math.round(r.gain)}% `, h("small", {}, "DPS")),
      h("span", { className: "muted" }, replace ? `Replaces ${replace.name}` : "Add to your main skill"),
    );
    const args = { group, gemId: r.gemId, replace: replace?.index };
    const apply = () => {
      clearTimeout(pending);
      card.disabled = true; // apply only once
      call("applySupport", args).catch(() => { }); // call() already shows the error
    };
    // comparing redraws the card, so it waits to see whether a second click follows
    card.onclick = (e) => {
      clearTimeout(pending);
      if (e.detail === 0) return e.shiftKey ? apply() : compare(r.gemId, group, replace?.index); // keyboard: Shift+Enter applies
      if (e.detail === 1) pending = window.setTimeout(() => compare(r.gemId, group, replace?.index), 300);
    };
    card.ondblclick = apply;
    card.dataset.gem = r.gemId;
    explain(card, `About ${Math.round(r.gain)}% more damage for your main skill. Costs and requirements are not counted. Click to compare (you can pick several), click again to let go, double-click (or Shift+Enter) to apply this one.`);
    return card;
  });
}
