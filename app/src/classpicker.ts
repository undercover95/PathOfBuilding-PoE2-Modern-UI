// New character: a slider of classes; each slide draws the class's ascendancy trees side by side, as in game.

import { h } from "./dom";
import { TreeView, type TreeData } from "./tree";

export async function classPicker(root: HTMLElement, data: TreeData, pick: (className: string, ascendancy?: string) => void) {
  const files: Record<string, string> = await fetch(`/tree-art/${data.version}/manifest.json`).then((r) => r.json()).catch(() => ({}));
  const classes = [...data.classes].sort((a, b) => a.name.localeCompare(b.name));
  const portrait = (id: number) => {
    const file = files[data.art.classes[String(id)]?.image ?? ""];
    return file ? h("img", { src: `/tree-art/${data.version}/${file}`, alt: "", draggable: false }) : null;
  };

  const strip = h("div", { className: "class-strip", role: "tablist", ariaLabel: "Class" });
  const slide = h("div", { className: "class-slide", role: "tabpanel" });
  let at = 0;

  const show = (index: number) => {
    at = (index + classes.length) % classes.length;
    const cls = classes[at];
    const tabs = classes.map((c, i) =>
      h("button", { type: "button", role: "tab", className: "class-tab", ariaSelected: String(i === at), tabIndex: i === at ? 0 : -1, onclick: () => show(i) },
        portrait(c.id), h("span", {}, c.name)));
    strip.replaceChildren(...tabs);

    const cards = cls.ascendancies.filter((a) => a.id !== 0).map((asc) => {
      const canvas = h("canvas", {});
      const tip = h("div", { className: "tooltip", hidden: true });
      const card = h("div", { className: "asc-card" },
        h("div", { className: "asc-tree" }, canvas, tip),
        h("button", { type: "button", textContent: asc.name, ariaLabel: `New ${asc.name} (${cls.name})`, onclick: () => pick(cls.name, asc.name) }));
      const view = new TreeView(canvas, tip, () => { }, true);
      const art = data.art.ascendancies.find((a) => a.name === asc.name);
      view.setData({ ...data, art: { classes: {}, ascendancies: art ? [art] : [] } });
      view.setState({ version: data.version, classId: cls.id, ascendClassId: asc.id, ascendancyName: asc.name, alloc: [], overrides: [], used: 0, ascUsed: 0 });
      return card;
    });
    slide.replaceChildren(
      h("div", { className: "asc-cards" }, ...cards),
      h("button", { type: "button", textContent: `Start ${cls.name} without an ascendancy`, onclick: () => pick(cls.name) }));
  };

  const arrow = (step: number, text: string, label: string) =>
    h("button", { type: "button", className: "class-arrow", textContent: text, ariaLabel: label, onclick: () => show(at + step) });
  root.replaceChildren(h("div", { className: "class-bar" }, arrow(-1, "‹", "Previous class"), strip, arrow(1, "›", "Next class")), slide);
  root.onkeydown = (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    show(at + (e.key === "ArrowLeft" ? -1 : 1));
    strip.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
  };
  show(0);
}
