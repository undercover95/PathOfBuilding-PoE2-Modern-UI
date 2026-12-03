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
