// PoB text helpers: its strings carry SimpleGraphic colour escapes (^0-^9 and ^xRRGGBB).

// SimpleGraphic's built-in colour escapes; ^xRRGGBB is handled inline.
const BASE_COLORS = ["#000", "#f00", "#0f0", "#00f", "#ff0", "#f0f", "#0ff", "#fff", "#b3b3b3", "#666"];
const CODE = /\^(x[0-9A-Fa-f]{6}|[0-9])/g;

/** Render a PoB string as coloured spans (textContent only, no HTML injection). */
export function colored(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  let color = "";
  let last = 0;
  const push = (s: string) => {
    if (!s) return;
    const span = document.createElement("span");
    span.textContent = s;
    if (color && color !== "#fff") span.style.color = color;
    frag.append(span);
  };
  for (const m of text.matchAll(CODE)) {
    push(text.slice(last, m.index));
    color = m[1][0] === "x" ? "#" + m[1].slice(1) : BASE_COLORS[Number(m[1])];
    last = m.index! + m[0].length;
  }
  push(text.slice(last));
  return frag;
}

export const stripCodes = (s: string) => s.replace(CODE, "");

/** One line of a PoB tooltip as the bridge returns it (gemTooltip, itemTooltip). */
export type TipLine = { text?: string; title?: boolean; italic?: boolean; sep?: boolean };

/** Render PoB tooltip lines: separators as <hr>, titles and italic description lines styled. */
export function tooltipNodes(lines: TipLine[]): HTMLElement[] {
  return lines.map((l) => {
    if (l.sep) return document.createElement("hr");
    const div = document.createElement("div");
    div.className = (l.title ? "tip-title" : "") + (l.italic ? " tip-italic" : "");
    div.append(colored(l.text ?? ""));
    return div;
  });
}
