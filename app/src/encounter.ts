// Sidebar facts for bossing and clearing, straight from PoB's per-skill calculation (no grades).

import { explain, h, hideExplanation } from "./dom";
import { iconUrl } from "./skills";

type Row = { name: string; gemId?: string; boss?: number; normal?: number; area?: number; projectiles?: number; pierce?: number | string; fork?: number | string; chain?: number | string };
type Call = (cmd: string, args?: Record<string, unknown>, quiet?: boolean) => Promise<unknown>;

let timer = 0;
let latest = 0;

/** The calculation takes a moment, so it waits for edits to settle; old numbers are dimmed meanwhile. */
export function scheduleEncounter(root: HTMLElement, call: Call) {
  const seq = ++latest;
  root.classList.add("stale");
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    call("encounter", undefined, true)
      .then((r) => seq === latest && draw(root, Array.isArray(r) ? (r as Row[]) : [])) // an empty Lua table arrives as {}
      .catch(() => seq === latest && (root.hidden = true));
  }, 600);
}

const number = (n = 0) => Math.round(n).toLocaleString("en-US");
const most = (rows: Row[], key: "boss" | "area" | "projectiles") =>
  rows.reduce<Row | undefined>((best, r) => ((r[key] ?? 0) > (best?.[key] ?? 0) ? r : best), undefined);

type Card = { kind: "boss" | "clear"; label: string; row: Row; value: string; unit: string; traits?: string[]; note?: string; help: string };

function fact({ kind, label, row, value, unit, traits, note, help }: Card) {
  const icon = iconUrl(row.gemId);
  const card = h(
    "article",
    { className: `fact card ${kind}` },
    h("span", { className: "fact-label card-label" }, label),
    icon ? h("img", { className: "fact-icon", src: icon, alt: "" }) : h("span", { className: "fact-icon", ariaHidden: "true" }, row.name.slice(0, 1)),
    h("strong", {}, row.name),
    h("span", { className: "fact-value" }, h("b", {}, value), ` ${unit}`),
    traits ? h("span", { className: "fact-traits" }, ...traits.map((t) => h("span", {}, t))) : null,
    note ? h("span", { className: "fact-note" }, note) : null,
  );
  explain(card, help);
  return card;
}

function draw(root: HTMLElement, rows: Row[]) {
  root.classList.remove("stale");
  root.hidden = !rows.length;
  const boss = most(rows, "boss");
  const area = most(rows, "area");
  const spread = most(rows, "projectiles");
  const traits = (r: Row) => [
    `${r.projectiles} projectile${r.projectiles === 1 ? "" : "s"}`,
    ...(["pierce", "fork", "chain"] as const).filter((k) => r[k] && r[k] !== "0").map((k) => `${k} ${r[k]}`),
  ];
  const normal = (r: Row) => `${number(r.normal)} DPS to normal monsters`;
  const none = (text: string) => h("p", { className: "muted" }, text);
  hideExplanation();
  root.replaceChildren(
    boss
      ? fact({
        kind: "boss", label: "Hardest hitter", row: boss, value: number(boss.boss), unit: "DPS vs pinnacle boss",
        help: "The most damage per second any one skill does to a Guardian or Pinnacle boss, after its defences. Higher kills bosses faster. This is one skill on its own, not your full rotation.",
      })
      : none("No damaging skill."),
    area
      ? fact({
        kind: "clear", label: "Largest area", row: area, value: area.area!.toFixed(1), unit: "m radius", note: normal(area),
        help: "Your widest skill. A bigger radius hits more of a pack at once. Check its damage too: a wide skill can be too weak to kill. Explosions on kill and pack size are not counted.",
      })
      : none("No skill with an area."),
    spread
      ? fact({
        kind: "clear", label: "Most projectiles", row: spread, value: String(spread.projectiles), unit: spread.projectiles === 1 ? "projectile" : "projectiles",
        traits: traits(spread).slice(1), note: normal(spread),
        help: "The skill firing the most projectiles. Pierce passes through enemies, fork splits on hit and chain jumps to another enemy; each helps one cast reach more of a pack.",
      })
      : none("No projectile skill."),
  );
}
