/**
 * Small helpers shared by the investigation and after action review callables.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const common = require("../common");
const { ReviewRuleError } = require("./logic");

const { text } = common;

/** A member's display name from their membership record. */
function memberName(data = {}, uid = "") {
  return text(data.displayName || data.name || data.email, 120) || uid;
}

/**
 * Active members of the department for these uids, as [{ uid, name }] in the order given.
 * Throws when one isn't an active member. Pass `tx` to read inside a transaction.
 */
async function readMembers(db, departmentId, uids, { tx = null, label = "Member" } = {}) {
  const list = [...new Set((Array.isArray(uids) ? uids : []).map((u) => common.cleanDocId(u, label)))];
  if (!list.length) return [];
  const refs = list.map((uid) => db.doc(`departments/${departmentId}/users/${uid}`));
  const snaps = tx ? await Promise.all(refs.map((r) => tx.get(r))) : await Promise.all(refs.map((r) => r.get()));
  return snaps.map((snap, i) => {
    if (!snap.exists || snap.data()?.status !== "active") {
      throw new HttpsError("invalid-argument", `${label} isn't an active member of this department.`);
    }
    return { uid: list[i], name: memberName(snap.data(), list[i]) };
  });
}

/** A list of plain strings from the browser. */
function cleanStringList(values, { max = 20, len = 400 } = {}) {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values)) throw new HttpsError("invalid-argument", "Expected a list.");
  return values.map((v) => text(v, len)).filter(Boolean).slice(0, max);
}

/** A whole number of 0 or more, or null when blank. */
function cleanCount(value, label) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw new HttpsError("invalid-argument", `${label} must be a whole number.`);
  return n;
}

function cleanBool(value) {
  return value === true || value === "true" || value === "yes";
}

/** Turn a ReviewRuleError from logic.js into an HttpsError the member can read. */
function ruleError(error) {
  if (error instanceof HttpsError) return error;
  if (error instanceof ReviewRuleError) return new HttpsError("failed-precondition", error.message);
  return error;
}

/** Storage files: check an uploaded object is in `prefix`, really exists, and fits the limits. */
async function verifyUpload(bucket, path, prefix, { maxBytes, types }) {
  if (!bucket) throw new HttpsError("failed-precondition", "File storage isn't available.");
  const clean = text(path, 500);
  if (!clean.startsWith(prefix) || clean.includes("..") || clean.length <= prefix.length || clean.slice(prefix.length).includes("/")) {
    throw new HttpsError("invalid-argument", "That file isn't in this record's folder.");
  }
  const file = bucket.file(clean);
  const [exists] = await file.exists();
  if (!exists) throw new HttpsError("not-found", "The upload wasn't found. Try again.");
  const [meta] = await file.getMetadata();
  const size = Number(meta.size) || 0;
  const contentType = text(meta.contentType, 100);
  if (size > maxBytes) throw new HttpsError("invalid-argument", `Files must be under ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  if (!types.includes(contentType)) throw new HttpsError("invalid-argument", "That kind of file can't be attached here.");
  return { path: clean, size, contentType, uploadedBy: text(meta.metadata?.uploadedBy, 128) };
}

module.exports = { memberName, readMembers, cleanStringList, cleanCount, cleanBool, ruleError, verifyUpload };
