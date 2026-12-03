// PoB's warnings (Build.lua), each with what it means and what to do about it.

import { h } from "./dom";

// [part of PoB's message, heading, explanation]. First match wins; unknown messages show PoB's text alone.
const KNOWN: [RegExp, string, string][] = [
  [/do not meet the .* requirement/, "Attribute too low", "Some gems or items need more Strength, Dexterity or Intelligence than you have. Take attribute passives, use gear with that attribute, or remove gems."],
  [/unreserved Spirit is negative/, "Too much Spirit reserved", "Your persistent skills reserve more Spirit than you have, so in game some could not be switched on. Remove or disable some, or get more Spirit from gear."],
  [/unreserved .* is negative/i, "Over-reserved", "Skills reserve more of this resource than you have. Disable a reserving skill or get more of it."],
  [/too many gem groups/, "Too many skills", "You have more skill groups than the game allows. Often left over from importing without \"Delete skills\". Remove the extra ones in Skills & items."],
  [/too many gems in your/, "Too many support gems", "This skill has more gems than it can hold. Remove a support from it."],
  [/lineage support gems/, "Lineage support repeated", "A lineage support gem is used more often than allowed. Keep it in fewer skills."],
  [/too many .*passive/, "Too many passives", "More passive points are spent than a character of this level has. Remove some in the tree, or raise the level."],
  [/too many .*ascendancy points/, "Too many ascendancy points", "More ascendancy points are spent than you can earn. Remove some in the tree."],
  [/Weapon set [12] passives available/, "Unused weapon set points", "One weapon set has spent fewer passive points than the other, so you still have points to place for it."],
  [/do not have enough .* to use/, "Not enough to cast", "The listed skills cost more than you have available, so you could not use them."],
  [/exceeding jewel limit/, "Jewel limit", "This jewel can only be used a limited number of times. Remove the extra copy."],
  [/exceeding augment limit/, "Rune or augment limit", "This rune or augment is socketed more often than allowed. Replace the extra one."],
];

// the solution, shown beside a card while it is hovered or focused
const tip = h("div", { id: "warning-tip", className: "tooltip warning-tip", hidden: true, role: "tooltip" });
document.body.append(tip);

function showTip(card: HTMLElement, text: string) {
  tip.textContent = text;
  tip.hidden = false;
  const box = card.getBoundingClientRect();
  tip.style.left = `${box.right + 8}px`;
  tip.style.top = `${Math.max(8, Math.min(box.top, innerHeight - tip.offsetHeight - 8))}px`;
}

export function renderWarnings(root: HTMLElement, warnings: string[]) {
  tip.hidden = true;
  root.hidden = !warnings.length;
  root.replaceChildren(
    h("h2", {}, `Problems (${warnings.length})`),
    ...warnings.map((message) => {
      const known = KNOWN.find(([pattern]) => pattern.test(message));
      const card = h("article", { className: "warning" }, h("strong", {}, known?.[1] ?? "Warning"), h("p", {}, message));
      if (known) {
        card.tabIndex = 0;
        card.setAttribute("aria-describedby", tip.id);
        card.onmouseenter = card.onfocus = () => showTip(card, known[2]);
        card.onmouseleave = card.onblur = () => (tip.hidden = true);
      }
      return card;
    }),
  );
}
