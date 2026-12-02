import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { TreeView, type TreeData, type TreeState } from "./tree";
import { colored } from "./pobtext";
import { SkillsView, renderMainSkill, type SkillGroup, type MainSkill } from "./skills";

type Summary = {
  tree: TreeState;
  className: string;
  ascendClassName: string;
  level: number;
  stats: { label: string; value?: string }[];
  warnings: string[];
  items: { slot: string; name: string; rarity: string }[];
  skills: SkillGroup[];
  mainSkill: MainSkill;
  spirit?: { total: number; unreserved: number };
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $("status");

const RARITY_CLASS: Record<string, string> = { NORMAL: "normal", MAGIC: "magic", RARE: "rare", UNIQUE: "unique", RELIC: "unique" };

let treeView: TreeView;
let skillsView: SkillsView;
let treeData: TreeData | undefined;
let treeVersion: string | undefined;
let current: Summary | undefined;

function option(value: number, label: string, selected: boolean) {
  const o = new Option(label, String(value));
  o.selected = selected;
  return o;
}

function renderClassSelects() {
  if (!treeData || !current) return;
  const t = current.tree;
  $("class").replaceChildren(...treeData.classes.map((c) => option(c.id, c.name, c.id === t.classId)));
  const cls = treeData.classes.find((c) => c.id === t.classId);
  $("ascendancy").replaceChildren(...(cls?.ascendancies ?? []).map((a) => option(a.id, a.name, a.id === t.ascendClassId)));
}

function render(s: Summary) {
  current = s;
  $<HTMLInputElement>("level").value = String(s.level);
  $("points").textContent = `${s.tree.used} passives · ${s.tree.ascUsed} ascendancy`;
  if (s.tree.version !== treeVersion) {
    // first load, or a build on another tree version was opened
    treeVersion = s.tree.version;
    call("tree").then((t) => {
      treeData = t as TreeData;
      treeView.setData(treeData);
      renderClassSelects();
    }).catch(() => {});
  }
  renderClassSelects();
  treeView.setState(s.tree);

  const stats = $("stats");
  stats.replaceChildren();
  for (const row of s.stats) {
    if (!row.label) {
      stats.append(Object.assign(document.createElement("div"), { className: "spacer" }));
      continue;
    }
    const dt = document.createElement("dt");
    dt.append(colored(row.label.replace(/:$/, "")));
    const dd = document.createElement("dd");
    dd.append(colored(row.value ?? ""));
    stats.append(dt, dd);
  }

  $("warnings").replaceChildren(
    ...s.warnings.map((w) => Object.assign(document.createElement("li"), { textContent: w })),
  );

  skillsView.render(s.skills, s.spirit);
  renderMainSkill($("main-skill"), s.skills, s.mainSkill, call);

  const items = $("items");
  items.replaceChildren();
  for (const it of s.items) {
    const li = document.createElement("li");
    li.className = "row";
    const slot = Object.assign(document.createElement("span"), { className: "muted slot", textContent: it.slot });
    const name = Object.assign(document.createElement("span"), { className: RARITY_CLASS[it.rarity] ?? "", textContent: it.name });
    li.append(slot, name);
    items.append(li);
  }
  if (!s.items.length) items.append(Object.assign(document.createElement("li"), { className: "muted", textContent: "No items equipped" }));
}

let busy = Promise.resolve();

/**
 * Serialise calls so the UI never races the single-threaded engine.
 * `quiet` calls (background refreshes like per-skill DPS) don't touch the status bar or busy state.
 */
function call(cmd: string, args?: Record<string, unknown>, quiet = false): Promise<unknown> {
  const run = async () => {
    if (!quiet) {
      document.body.classList.add("busy");
      statusEl.textContent = "Calculating…";
    }
    try {
      const t = performance.now();
      const result = await invoke("pob", { cmd, args });
      if (result && typeof result === "object" && "stats" in result) render(result as Summary);
      if (!quiet) {
        statusEl.textContent = `Ready · ${cmd} took ${Math.round(performance.now() - t)} ms`;
        statusEl.classList.remove("error");
      }
      return result;
    } catch (e) {
      statusEl.textContent = String(e).replace(/^.*?bridge\.lua:\d+: /, ""); // drop the Lua location prefix
      statusEl.classList.add("error");
      throw e;
    } finally {
      if (!quiet) document.body.classList.remove("busy");
    }
  };
  const p = busy.then(run, run);
  busy = p.then(() => undefined, () => undefined);
  return p;
}

/** Import dialog: Rust launches the official Path of Building and watches its Builds folder (pob_desktop.rs). */
function setupImport() {
  const dialog = $<HTMLDialogElement>("import-dialog");
  const pobMessage = (text: string, error = false) => {
    $("import-pob-message").textContent = text;
    $("import-pob-message").classList.toggle("error", error);
  };
  let pobWaiting = false;

  async function refreshPob() {
    const s = await invoke<{ exe?: string; buildsDir?: string }>("pob_desktop_status");
    $<HTMLButtonElement>("import-pob-open").disabled = !s.exe;
    if (!s.exe) pobMessage("Official Path of Building 2 wasn't found. Install it, or set POB_EXE (see README).", true);
    else if (!pobWaiting) pobMessage(`Builds are picked up from ${s.buildsDir}`);
  }

  $("import-pob-open").onclick = async () => {
    try {
      await invoke("pob_desktop_launch");
      pobWaiting = true;
      pobMessage("Waiting for you to save a build in Path of Building…");
    } catch (e) {
      pobMessage(String(e), true);
    }
  };

  type PobImport = { ok: boolean; name?: string; summary?: Summary; error?: string };
  listen<PobImport>("pob-desktop-import", ({ payload }) => {
    pobWaiting = false;
    if (payload.ok && payload.summary) {
      render(payload.summary);
      statusEl.textContent = `Imported “${payload.name}” from Path of Building`;
      statusEl.classList.remove("error");
      dialog.close();
    } else {
      pobMessage(payload.error ?? "Import failed.", true);
      if (!dialog.open) {
        statusEl.textContent = payload.error ?? "Import failed.";
        statusEl.classList.add("error");
      }
    }
  });

  $("import-open").onclick = () => {
    dialog.showModal();
    refreshPob().catch((e) => pobMessage(String(e), true));
  };
  $("import-close").onclick = () => dialog.close();
}

window.addEventListener("DOMContentLoaded", () => {
  setupImport();
  treeView = new TreeView($<HTMLCanvasElement>("tree"), $("tree-tooltip"), (node) => {
    const attribute = (document.querySelector('input[name="attribute"]:checked') as HTMLInputElement).value;
    call("toggleNode", { id: node.id, attribute }).catch(() => {});
  });
  $("fit-tree").onclick = () => treeView.fit();
  skillsView = new SkillsView($("skills-view"), call);

  for (const tab of document.querySelectorAll<HTMLButtonElement>("[role=tab]")) {
    tab.onclick = () => {
      for (const t of document.querySelectorAll<HTMLButtonElement>("[role=tab]")) {
        const on = t === tab;
        t.setAttribute("aria-selected", String(on));
        $(`tab-${t.dataset.tab}`).hidden = !on;
      }
      if (tab.dataset.tab === "skills") skillsView.scheduleDps();
    };
  }

  $<HTMLSelectElement>("class").onchange = (e) => {
    const classId = Number((e.target as HTMLSelectElement).value);
    if (current && current.tree.used > 0 && !confirm("Changing class resets passives not connected to the new class start. Continue?")) {
      renderClassSelects();
      return;
    }
    call("setClass", { classId }).catch(() => {});
  };
  $<HTMLSelectElement>("ascendancy").onchange = (e) =>
    call("setAscendancy", { ascendClassId: Number((e.target as HTMLSelectElement).value) }).catch(() => {});

  call("summary").catch(() => {});

  $("new-build").onclick = () => call("newBuild").catch(() => {});

  $<HTMLInputElement>("open-file").onchange = async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) call("loadXml", { xml: await file.text(), name: file.name.replace(/\.xml$/i, "") }).catch(() => {});
  };

  $("export").onclick = async () => {
    const xml = await call("exportXml").catch(() => null);
    if (typeof xml === "string") {
      await navigator.clipboard.writeText(xml);
      statusEl.textContent = "Build XML copied to clipboard";
    }
  };

  $<HTMLInputElement>("level").onchange = (e) =>
    call("setLevel", { level: Number((e.target as HTMLInputElement).value) }).catch(() => {});

  for (const [formId, cmd] of [["add-item", "addItem"]] as const) {
    const form = $<HTMLFormElement>(formId);
    form.onsubmit = (e) => {
      e.preventDefault();
      const field = form.elements.namedItem("text") as HTMLInputElement | HTMLTextAreaElement;
      if (!field.value.trim()) return;
      call(cmd, { text: field.value }).then(() => (field.value = "")).catch(() => {});
    };
  }
});
