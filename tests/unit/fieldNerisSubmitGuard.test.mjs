import { test } from "node:test";
import assert from "node:assert/strict";
import { fieldSubmitBlocker, hasUnsentCopy } from "../../src/lib/neris/submitGuard.js";

const stamp = "2027-01-01T12:00:00.000Z";
const report = { id: "synthetic", updatedAt: stamp };
test("only an online, downloaded, unchanged version with no pending copy can submit", () => {
  const base = { report, serverCopy: { ...report }, online: true, pendingOnDevice: false };
  assert.equal(fieldSubmitBlocker(base), "");
  assert.match(fieldSubmitBlocker({ ...base, online: false }), /offline/);
  assert.match(fieldSubmitBlocker({ ...base, serverCopy: null }), /server/);
  assert.match(fieldSubmitBlocker({ ...base, pendingOnDevice: true }), /waiting/);
  assert.ok(fieldSubmitBlocker({ ...base, report: { ...report, updatedAt: "" }, serverCopy: { ...report, updatedAt: "" } }));
  assert.ok(fieldSubmitBlocker({ ...base, report: { ...report, updatedAt: "different" } }));
});
test("only unsynced rows of the selected incident block sending", () => {
  assert.equal(hasUnsentCopy([{ kind: "incident", data: { id: "synthetic" }, status: "synced" }], report.id), false);
  assert.equal(hasUnsentCopy([{ kind: "incident", data: { id: "other" }, status: "queued" }], report.id), false);
  for (const status of ["draft", "queued", "syncing", "attention"]) {
    assert.equal(hasUnsentCopy([{ kind: "incident", data: { id: "synthetic" }, status }], report.id), true);
  }
});
