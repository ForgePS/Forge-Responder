import test from "node:test";
import assert from "node:assert/strict";
import {
  NO_ACCOUNT,
  accountResultMessage,
  accountRoleOptions,
  needsAccountDecision,
  personnelEmail,
} from "../../src/lib/personnelAccounts.js";

test("only managers saving someone with a new email are asked about a sign-in", () => {
  const person = { id: "P-1", email: " Ryan@Example.org " };
  assert.equal(personnelEmail(person), "ryan@example.org");
  assert.equal(needsAccountDecision(person, { canManageUsers: true }), true);
  assert.equal(needsAccountDecision(person, { canManageUsers: false }), false, "editors without Manage users just save");
  assert.equal(needsAccountDecision({ ...person, email: "" }, { canManageUsers: true }), false);
  assert.equal(needsAccountDecision({ ...person, email: "not-an-email" }, { canManageUsers: true }), false);
  assert.equal(needsAccountDecision({ ...person, accountUid: "u1" }, { canManageUsers: true }), false, "already linked");
  const members = new Map([["ryan@example.org", "u1"]]);
  assert.equal(needsAccountDecision(person, { canManageUsers: true, memberEmails: members }), false, "already a member");
});

test("role options leave out the platform creator role and sort by name", () => {
  const options = accountRoleOptions({
    firefighter: { name: "Firefighter" },
    creator: { name: "Platform Creator" },
    fireChief: { name: "Fire Chief" },
    paramedic: {},
  });
  assert.deepEqual(options.map((o) => o.id), ["fireChief", "firefighter", "paramedic"]);
  assert.equal(options[2].name, "paramedic");
  assert.equal(NO_ACCOUNT, "none");
});

test("result messages say what happened and hand over the link only when the email didn't go out", () => {
  const email = "ryan@example.org";
  assert.match(accountResultMessage({ status: "created", emailStatus: "sent" }, email), /Created a sign-in .* emailed them a link to choose a password/);
  assert.match(accountResultMessage({ status: "linked", emailStatus: "sent" }, email), /Added the existing FORGE account .* emailed them\.$/);
  const failed = accountResultMessage({ status: "created", emailStatus: "failed", setupLink: "https://example.test/reset" }, email);
  assert.match(failed, /email didn't go out/);
  assert.match(failed, /https:\/\/example\.test\/reset/);
  assert.match(accountResultMessage({ status: "already_member" }, email), /already has a sign-in/);
});
