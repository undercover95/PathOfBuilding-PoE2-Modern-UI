/** Tiny element builder: h("div", { className: "x" }, child, "text"). Text is always set as textContent. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { dataset?: Record<string, string> } = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const { dataset, ...rest } = props;
  const el = Object.assign(document.createElement(tag), rest);
  if (dataset) Object.assign(el.dataset, dataset);
  for (const c of children) if (c) el.append(c);
  return el;
}

/**
 * A hover card taller than the window also scrolls with the mouse wheel over the element it belongs to,
 * so it can be read without moving onto the card.
 */
export function wheelScrolls(target: HTMLElement, card: HTMLElement) {
  target.addEventListener(
    "wheel",
    (e) => {
      if (card.hidden || card.scrollHeight <= card.clientHeight) return;
      card.scrollTop += e.deltaY;
      e.preventDefault();
    },
    { passive: false },
  );
}

/**
 * Keeps a hover card open while the pointer moves from its element onto the card (to read or scroll
 * it): leaving either one hides it after a short grace period, entering either one cancels that.
 * Returns `leave` for the element's mouseleave and `stay` for its mouseenter.
 */
export function keepOpenOnHover(card: HTMLElement, hide: () => void, graceMs = 200) {
  let timer = 0;
  const stay = () => clearTimeout(timer);
  const leave = () => {
    clearTimeout(timer);
    timer = window.setTimeout(hide, graceMs);
  };
  card.addEventListener("mouseenter", stay);
  card.addEventListener("mouseleave", leave);
  return { leave, stay };
}

// one explanation card, shown beside whatever is hovered or focused
const tip = h("div", { id: "explain-tip", className: "tooltip explain-tip", hidden: true, role: "tooltip" });
document.body.append(tip);

export const hideExplanation = () => void (tip.hidden = true);

export function explain(target: HTMLElement, text: string | Node) {
  const show = () => {
    tip.replaceChildren(text);
    tip.hidden = false;
    const box = target.getBoundingClientRect();
    const right = box.right + 8;
    tip.style.left = `${right + tip.offsetWidth <= innerWidth ? right : Math.max(8, box.left - tip.offsetWidth - 8)}px`;
    tip.style.top = `${Math.max(8, Math.min(box.top, innerHeight - tip.offsetHeight - 8))}px`;
  };
  target.tabIndex = 0;
  target.setAttribute("aria-describedby", tip.id);
  target.onmouseenter = target.onfocus = show;
  target.onmouseleave = target.onblur = hideExplanation;
}

/** A destructive button that asks for a second click instead of a dialog; resets after a few seconds. */
export function confirmButton(label: string, action: () => unknown) {
  const button = h("button", { type: "button", className: "tbtn ghost danger remove-all", textContent: label });
  const reset = () => (button.classList.remove("confirm"), (button.textContent = label));
  button.onclick = () => {
    if (button.classList.contains("confirm")) return void (reset(), action());
    button.classList.add("confirm");
    button.textContent = "Click again to remove";
    setTimeout(reset, 3000);
  };
  return button;
}
