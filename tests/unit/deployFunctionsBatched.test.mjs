// Run: npm run test:unit
// The batched Cloud Functions deploy (scripts/deploy-functions-batched.mjs).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULTS,
  chunk,
  functionsChangedSince,
  onlyArgument,
  parseArgs,
  resolveProjectId,
} from "../../scripts/deploy-functions-batched.mjs";

describe("deploy-functions-batched", () => {
  it("parses options and keeps the defaults", () => {
    assert.deepEqual(parseArgs(["--project", "staging"]), { ...DEFAULTS, project: "staging", dryRun: false, since: "", startAt: 1 });
    const resume = parseArgs(["--project", "staging", "--since", "abc1234", "--start-at", "12"]);
    assert.equal(resume.since, "abc1234");
    assert.equal(resume.startAt, 12);
    const custom = parseArgs(["--project", "prod", "--batch-size", "5", "--pause", "0", "--retry-pause", "30", "--dry-run"]);
    assert.equal(custom.batchSize, 5);
    assert.equal(custom.pauseSeconds, 0);
    assert.equal(custom.retryPauseSeconds, 30);
    assert.equal(custom.dryRun, true);
  });

  it("rejects missing or bad options", () => {
    assert.throws(() => parseArgs([]), /--project is required/);
    assert.throws(() => parseArgs(["--project"]), /needs a value/);
    assert.throws(() => parseArgs(["--project", "staging", "--batch-size", "0"]), /1 or more/);
    assert.throws(() => parseArgs(["--project", "staging", "--pause", "-1"]), /0 or more/);
    assert.throws(() => parseArgs(["--project", "staging", "--force"]), /Unknown option/);
    assert.throws(() => parseArgs(["--project", "staging", "--since", "a;rm -rf /"]), /git commit/);
    assert.throws(() => parseArgs(["--project", "staging", "--start-at", "0"]), /1 or more/);
  });

  it("resolves .firebaserc aliases to project ids", () => {
    const firebaserc = JSON.parse(readFileSync(new URL("../../.firebaserc", import.meta.url), "utf8"));
    assert.equal(resolveProjectId("staging", firebaserc), "forge-rms-staging");
    assert.equal(resolveProjectId("prod", firebaserc), "rms-dashboard-7562e");
    assert.equal(resolveProjectId("some-project-id", firebaserc), "some-project-id");
  });

  it("splits names into batches without losing any", () => {
    const names = Array.from({ length: 23 }, (_, i) => `fn${i}`);
    const batches = chunk(names, 10);
    assert.deepEqual(batches.map((b) => b.length), [10, 10, 3]);
    assert.deepEqual(batches.flat(), names);
  });

  it("builds the --only argument", () => {
    assert.equal(onlyArgument(["a", "b"]), "functions:a,functions:b");
  });

  it("deploys only when functions/ changed, and treats unknown commits as changed", () => {
    const fakeGit = (known, diffStatus) => (cmd, args) =>
      ({ status: args[0] === "cat-file" ? (known ? 0 : 128) : diffStatus });
    assert.equal(functionsChangedSince("abc", fakeGit(true, 0)).changed, false);
    assert.equal(functionsChangedSince("abc", fakeGit(true, 1)).changed, true);
    assert.equal(functionsChangedSince("abc", fakeGit(true, 128)).changed, true);
    assert.equal(functionsChangedSince("abc", fakeGit(false, 0)).changed, true);
  });
});
