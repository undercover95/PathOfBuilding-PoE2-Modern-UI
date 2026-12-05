// Open builds, one topbar tab each. The engine holds a single build, so switching tabs exports the one it
// has and loads the other. All of that runs through one queue, so a build is never saved under another tab.

import { invoke } from "@tauri-apps/api/core";
import { h } from "./dom";
import { ask } from "./popup";

export type BuildMeta = { className: string; ascendClassName: string; warnings?: string[] };
export type Build = { id: string; name?: string; className?: string; ascendClassName?: string; xml?: string }; // no xml: not started yet
type Call = (cmd: string, args?: Record<string, unknown>, quiet?: boolean) => Promise<unknown>;
type Store = { active: string; builds: Build[] };

// PoB's own warning. An import over the limit usually means "Delete skills" was off and two characters mixed.
const TOO_MANY_GROUPS = /too many gem groups allocated[.] Max allowed is ([0-9]+)[.] You have ([0-9]+)/;

const empty = (): Build => ({ id: crypto.randomUUID() });

/** A started build is deleted for good, so it gets a trash can; a blank tab is only closed. */
function trashButton(title: string, ariaLabel: string, deletes: boolean, onclick: () => void) {
  const button = h("button", { type: "button", className: "build-close", title, ariaLabel, onclick, textContent: deletes ? "" : "✕" });
  if (deletes) button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3"/></svg>';
  return button;
}

export class Builds {
  private list: Build[] = [];
  private activeId = "";
  private engineId?: string; // the tab whose build the engine holds
  private loading = false; // renders during a load belong to the build being loaded, not to engineId
  private queue: Promise<unknown> = Promise.resolve();
  private saveTimer = 0;
  private storable = false; // stays false if the saved list can't be read, so it isn't overwritten

  constructor(
    private root: HTMLElement,
    private call: Call,
    private leave: () => Promise<boolean>, // false: the user keeps unsaved edits, don't switch
    private show: (started: boolean) => void,
    private fail: (message: string) => void,
    private nameInput: HTMLInputElement,
    private art: (className?: string, ascendClassName?: string) => string | undefined,
  ) {
    nameInput.onchange = () => void this.rename(nameInput.value);
  }

  private rename(name: string) {
    return this.run(async () => {
      const build = this.active();
      build.name = name.trim() || undefined;
      this.setDefaultName(build);
      this.nameInput.value = build.name ?? "";
      this.draw();
      await this.persist();
    });
  }

  /** "<class> build #n" for a build with no name at all; one from a PoB file keeps that name. */
  private setDefaultName(build: Build) {
    if (!build.className || build.name) return;
    let n = 1;
    while (this.list.some((b) => b !== build && b.name === `${build.className} build #${n}`)) n++;
    build.name = `${build.className} build #${n}`;
  }

  private run(task: () => Promise<unknown>) {
    const p = this.queue.then(task);
    this.queue = p.catch((e) => console.warn("build tabs:", e));
    return this.queue;
  }

  private active() {
    return this.list.find((b) => b.id === this.activeId)!;
  }

  /** Restore the saved tabs, or the single build of earlier versions. */
  init() {
    return this.run(async () => {
      let store: Store | undefined;
      try {
        const json = await invoke<string | null>("load_builds");
        if (json) store = JSON.parse(json) as Store;
        else {
          const xml = await invoke<string | null>("load_current_build");
          if (xml) store = { active: "first", builds: [{ id: "first", xml }] };
        }
        this.storable = true;
      } catch (e) {
        this.fail(`Couldn't read your saved builds, so changes won't be saved: ${e}`);
      }
      this.list = store?.builds.length ? store.builds : [empty()];
      this.activeId = this.list.some((b) => b.id === store?.active) ? store!.active : this.list[0].id;
      this.list.forEach((b) => this.setDefaultName(b));
      await this.open();
    });
  }

  /** Called after every engine result that describes a build. */
  changed(meta: BuildMeta) {
    if (this.loading) return;
    const build = this.list.find((b) => b.id === this.engineId);
    if (!build) return;
    this.describe(build, meta);
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.run(async () => (await this.snapshot(), this.persist())), 1000);
  }

  add() {
    const blank = this.list.find((b) => !b.xml);
    if (blank) return this.select(blank.id);
    const build = empty();
    this.list.push(build);
    return this.select(build.id).then(() => {
      if (this.activeId !== build.id) this.list.splice(this.list.indexOf(build), 1); // the switch was refused
      this.draw();
    });
  }

  select(id: string) {
    return this.run(async () => {
      if (id === this.activeId || !(await this.leave())) return;
      await this.snapshot();
      this.activeId = id;
      await this.open();
      await this.persist();
    });
  }

  closeActive() {
    return this.close(this.activeId);
  }

  close(id: string) {
    return this.run(async () => {
      const at = this.list.findIndex((b) => b.id === id);
      const build = this.list[at];
      if (!build || (id === this.activeId && !(await this.leave()))) return;
      if (build.xml && !(await ask("Delete build", `Delete ${this.title(build)}? This can't be undone.`, "Delete"))) return;
      if (id === this.engineId) this.engineId = undefined;
      this.list.splice(at, 1);
      if (!this.list.length) this.list.push(empty());
      if (id === this.activeId) {
        this.activeId = this.list[Math.min(at, this.list.length - 1)].id;
        await this.open();
      } else this.draw();
      await this.persist();
    });
  }

  /**
   * Start a build: from XML, or a new character of className without it. It fills the active tab if that one is
   * blank, else gets its own tab. Returns the engine's result, null if the user turned down a suspicious
   * import, or undefined if nothing was loaded.
   */
  async start(xml?: string, name?: string, className?: string, ascendancy?: string) {
    let result: unknown;
    await this.run(async () => {
      if (!(await this.leave())) return;
      await this.snapshot();
      this.engineId = undefined; // until the load succeeds, nothing may be saved from the engine
      this.loading = true;
      try {
        result = xml ? await this.call("loadXml", { xml, name: name ?? "" }) : await this.call("newBuild", { className, ascendancy });
      } catch (e) {
        await this.open(); // put the active tab's build back
        throw e;
      } finally {
        this.loading = false;
      }
      const over = xml && (result as BuildMeta).warnings?.join(" ").match(TOO_MANY_GROUPS);
      if (over && !(await ask("Too many skill groups", `This build has ${over[2]} skill groups, the maximum is ${over[1]}. It probably contains skills from another character. Re-import in Path of Building with "Delete skills" ticked. Add it anyway?`, "Add anyway", "primary"))) {
        result = null;
        await this.open();
        return;
      }
      let build = this.active();
      if (build.xml) this.list.push((build = empty()));
      this.activeId = this.engineId = build.id;
      build.name = name;
      this.describe(build, result as BuildMeta);
      await this.snapshot();
      this.draw();
      this.show(true);
      await this.persist();
    });
    return result;
  }

  /** Show the active tab, loading its build into the engine if it isn't there. */
  private async open() {
    const build = this.active();
    if (build.xml && this.engineId !== build.id) {
      this.engineId = undefined;
      this.loading = true;
      try {
        const result = await this.call("loadXml", { xml: build.xml, name: build.name ?? "" });
        this.engineId = build.id;
        this.describe(build, result as BuildMeta);
      } catch {
        // call() shows the error; the saved XML is kept untouched
      } finally {
        this.loading = false;
      }
    }
    this.draw();
    this.show(!!build.xml && this.engineId === build.id);
  }

  /** Copy the engine's build back into its tab. */
  private async snapshot() {
    clearTimeout(this.saveTimer);
    const build = this.list.find((b) => b.id === this.engineId);
    if (build) build.xml = (await this.call("exportXml", undefined, true)) as string;
  }

  private async persist() {
    if (!this.storable) return;
    await invoke("save_builds", { json: JSON.stringify({ active: this.activeId, builds: this.list }) }).catch((e) => this.fail(`Couldn't save your builds: ${e}`));
  }

  private describe(build: Build, meta: BuildMeta) {
    build.className = meta.className;
    build.ascendClassName = meta.ascendClassName === "None" ? undefined : meta.ascendClassName;
    this.setDefaultName(build);
    this.draw();
  }

  private title(build: Build) {
    return build.name || "New build";
  }

  draw() {
    const name = this.active()?.name ?? "";
    if (document.activeElement !== this.nameInput) this.nameInput.value = name;

    this.root.replaceChildren(
      ...this.list.map((b) => {
        const on = b.id === this.activeId;
        const detail = [b.className, b.ascendClassName].filter(Boolean).join(" · ");
        const art = this.art(b.className, b.ascendClassName);
        return h(
          "div",
          { className: `build-tab card${on ? " on" : ""}` },
          h(
            "button",
            { type: "button", className: "build-open", ariaCurrent: on ? "page" : null, onclick: () => void this.select(b.id) },
            art ? h("img", { className: "build-art", src: art, alt: "" }) : null,
            h("strong", {}, this.title(b)),
            h("span", { className: "muted small" }, detail || "Not started"),
          ),
          trashButton(b.xml ? "Delete this build" : "Close this tab", `${b.xml ? "Delete" : "Close"} ${this.title(b)}`, !!b.xml, () => void this.close(b.id)),
        );
      }),
      h("button", { type: "button", className: "build-add", textContent: "+", title: "New build", ariaLabel: "New build", onclick: () => void this.add() }),
    );
  }
}
