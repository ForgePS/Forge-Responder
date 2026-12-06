/**
 * Keeping keyboard focus inside a modal that is rendered in place (not in a portal), such as the RMS full-screen
 * signature box and the FORGE FIELD signing sheet:
 *   - wrapTabTarget: where Tab / Shift+Tab should go so focus cycles inside the dialog;
 *   - inertOutside: makes everything outside the dialog inert (no focus, no clicks, hidden from screen readers)
 *     and returns a function that puts it back;
 *   - trapFocus: both, plus focusing the dialog on open and returning focus to where it was on close.
 * Works on plain element-like objects (parentElement, children, inert), so the logic is testable without a browser.
 */

export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled):not([type='hidden'])",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

/**
 * The element Tab should move to, or null to let the browser move focus normally.
 * items: the dialog's focusable elements in order; active: the focused element; container: the dialog itself.
 */
export function wrapTabTarget(items, active, { shift = false, container = null } = {}) {
  if (!items?.length) return container; // nothing to focus: stay on the dialog
  const first = items[0];
  const last = items[items.length - 1];
  const inside = items.includes(active) || active === container;
  if (!inside) return shift ? last : first; // focus somehow left the dialog: bring it back
  if (shift && (active === first || active === container)) return last;
  if (!shift && active === last) return first;
  return null;
}

/**
 * Make every element outside `element` inert, up to `root` (document.body by default): each sibling of the element
 * and of each of its ancestors. Elements that were already inert are left alone. Returns a function that undoes it.
 */
export function inertOutside(element, root = element?.ownerDocument?.body) {
  const changed = [];
  let node = element;
  while (node && node !== root && node.parentElement) {
    for (const sibling of Array.from(node.parentElement.children)) {
      if (sibling === node || sibling.inert) continue;
      sibling.inert = true;
      changed.push(sibling);
    }
    node = node.parentElement;
  }
  return () => {
    for (const el of changed) el.inert = false;
  };
}

/**
 * Trap focus in `container` while it is open. onEscape is called for Escape. Returns a cleanup function that
 * removes the trap, makes the page usable again and puts focus back where it was before.
 */
export function trapFocus(container, { onEscape } = {}) {
  const doc = container.ownerDocument;
  const before = doc.activeElement;
  const restoreInert = inertOutside(container);
  container.focus?.();
  const onKey = (event) => {
    if (event.key === "Escape" && onEscape) {
      event.preventDefault();
      onEscape();
      return;
    }
    if (event.key !== "Tab") return;
    const items = Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR));
    const target = wrapTabTarget(items, doc.activeElement, { shift: event.shiftKey, container });
    if (target) {
      event.preventDefault();
      target.focus();
    }
  };
  doc.addEventListener("keydown", onKey);
  return () => {
    doc.removeEventListener("keydown", onKey);
    restoreInert();
    if (before && typeof before.focus === "function" && doc.contains(before)) before.focus();
  };
}
