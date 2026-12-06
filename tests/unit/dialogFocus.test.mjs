// Focus trapping for in-place modals (src/lib/dialogFocus.js): the RMS full-screen signature box and the FORGE FIELD
// signing sheet keep Tab inside, make the page behind inert, and give focus back when they close.
import test from "node:test";
import assert from "node:assert/strict";
import { inertOutside, trapFocus, wrapTabTarget } from "../../src/lib/dialogFocus.js";

/** A tiny element tree: enough of the DOM for these helpers. */
function el(name, children = [], { focusable = false } = {}) {
  const node = { name, children, parentElement: null, inert: false, focusable };
  for (const child of children) child.parentElement = node;
  return node;
}

function fakeDocument(body) {
  const listeners = new Set();
  const doc = {
    body,
    activeElement: body,
    addEventListener: (type, fn) => listeners.add(fn),
    removeEventListener: (type, fn) => listeners.delete(fn),
    contains: (node) => {
      for (let n = node; n; n = n.parentElement) if (n === body) return true;
      return false;
    },
    press(key, shiftKey = false) {
      const event = { key, shiftKey, prevented: false, preventDefault() { this.prevented = true; } };
      for (const fn of listeners) fn(event);
      return event;
    },
    listeners,
  };
  const all = [];
  const walk = (node) => {
    all.push(node);
    node.ownerDocument = doc;
    node.focus = () => { doc.activeElement = node; };
    node.children.forEach(walk);
  };
  walk(body);
  for (const node of all) {
    node.querySelectorAll = () => {
      const found = [];
      const visit = (n) => n.children.forEach((c) => { if (c.focusable) found.push(c); visit(c); });
      visit(node);
      return found;
    };
  }
  return doc;
}

test("Tab and Shift+Tab wrap around inside the dialog, and focus outside is pulled back in", () => {
  const [a, b, c] = ["a", "b", "c"];
  const dialog = "dialog";
  assert.equal(wrapTabTarget([a, b, c], c, { container: dialog }), a, "Tab on the last goes to the first");
  assert.equal(wrapTabTarget([a, b, c], a, { shift: true, container: dialog }), c, "Shift+Tab on the first goes to the last");
  assert.equal(wrapTabTarget([a, b, c], dialog, { shift: true, container: dialog }), c, "Shift+Tab from the dialog itself");
  assert.equal(wrapTabTarget([a, b, c], b, { container: dialog }), null, "in the middle: the browser moves focus");
  assert.equal(wrapTabTarget([a, b, c], "page", { container: dialog }), a, "focus outside comes back to the first");
  assert.equal(wrapTabTarget([a, b, c], "page", { shift: true, container: dialog }), c);
  assert.equal(wrapTabTarget([], "page", { container: dialog }), dialog, "nothing focusable: stay on the dialog");
});

test("everything outside the dialog is inert while it is open, and put back after", () => {
  const field = el("field", [], { focusable: true });
  const already = el("already");
  already.inert = true;
  const trigger = el("trigger", [], { focusable: true });
  const panel = el("panel", [el("done", [], { focusable: true })]);
  const wrap = el("wrap", [panel]);
  const card = el("card", [field, wrap, trigger]);
  const nav = el("nav");
  const body = el("body", [nav, card, already]);
  const restore = inertOutside(panel, body);
  assert.deepEqual([field, trigger, nav].map((n) => n.inert), [true, true, true]);
  assert.deepEqual([panel, wrap, card, body].map((n) => n.inert), [false, false, false, false], "the dialog and its ancestors stay usable");
  restore();
  assert.deepEqual([field, trigger, nav].map((n) => n.inert), [false, false, false]);
  assert.equal(already.inert, true, "something that was inert before stays inert");
});

test("trapFocus focuses the dialog, keeps Tab in it, handles Escape, and gives focus back on close", () => {
  const first = el("first", [], { focusable: true });
  const last = el("last", [], { focusable: true });
  const panel = el("panel", [first, last]);
  const trigger = el("trigger", [], { focusable: true });
  const body = el("body", [trigger, el("wrap", [panel])]);
  const doc = fakeDocument(body);
  trigger.focus();
  let escaped = 0;
  const release = trapFocus(panel, { onEscape: () => { escaped += 1; } });
  assert.equal(doc.activeElement, panel, "the dialog takes focus");
  assert.equal(trigger.inert, true, "the trigger behind is inert");
  last.focus();
  assert.equal(doc.press("Tab").prevented, true);
  assert.equal(doc.activeElement, first, "Tab wraps to the first");
  doc.press("Tab", true);
  assert.equal(doc.activeElement, last, "Shift+Tab wraps to the last");
  assert.equal(doc.press("Escape").prevented, true);
  assert.equal(escaped, 1);
  release();
  assert.equal(doc.listeners.size, 0, "the key listener is removed");
  assert.equal(trigger.inert, false);
  assert.equal(doc.activeElement, trigger, "focus goes back to the trigger");
});
