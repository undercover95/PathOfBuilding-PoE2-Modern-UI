// The app's popups, in place of the browser's alert() and confirm().

import { h } from "./dom";

type Action = { value: string; label: string; kind?: "primary" | "danger" };

/**
 * Show a modal popup with a header and a body. Resolves with the clicked action's value, or "" when it is
 * dismissed (✕ or Escape). The first action gets the focus, so put the harmless one there.
 */
export function popup(header: string, body: string | Node, actions: Action[]): Promise<string> {
  const title = h("h2", { id: `popup-title-${crypto.randomUUID()}` }, header);
  const dialog = h(
    "dialog",
    { className: "popup" },
    h("form", { method: "dialog" },
      h("div", { className: "dialog-head" }, title, h("button", { value: "", textContent: "✕", ariaLabel: "Close" })),
      h("div", { className: "popup-body" }, body),
      h("div", { className: "popup-actions" }, ...actions.map((a) => h("button", { value: a.value, textContent: a.label, className: a.kind ?? "" })))),
  );
  dialog.setAttribute("aria-labelledby", title.id);
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector<HTMLButtonElement>(".popup-actions button")?.focus();
  return new Promise((resolve) => (dialog.onclose = () => (dialog.remove(), resolve(dialog.returnValue))));
}

/** "Are you sure?": true only if the user picks `ok`. */
export async function ask(header: string, body: string, ok: string, kind: "primary" | "danger" = "danger") {
  return (await popup(header, body, [{ value: "", label: "Cancel" }, { value: "ok", label: ok, kind }])) === "ok";
}
