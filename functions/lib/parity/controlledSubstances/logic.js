/**
 * Controlled substances ledger (EMS slice E5): pure rules, no Firestore. The service in
 * ./service.js reads documents, calls these, and writes the results in one transaction.
 *
 * Quantities are whole units (vials, ampules, prefilled syringes, tablets): the unit a
 * container holds and a count counts. A dose given and the amount wasted from a unit are
 * recorded on the entry as measured amounts (for example 50 mcg given, 50 mcg wasted).
 *
 * Ledger entry (emsControlledEntries): append-only. Each entry carries `seq` (1, 2, 3 …
 * per department), `prevHash` (the previous entry's hash, or GENESIS_HASH for the first)
 * and `hash` = SHA-256(prevHash + "\n" + canonicalJson(content)), where content is every
 * field of the entry except `hash` itself. Changing, removing or re-ordering any entry
 * breaks the chain from that point (verifyChain).
 *
 * Balance (emsControlledBalances/<containerId>__<itemId>__<lotKey>): quantity on hand of
 * one lot of one medication in one container, plus `reserved` (units held back by
 * actions waiting for a witness). available = quantity - reserved. Never below zero.
 */
const crypto = require("node:crypto");

const GENESIS_HASH = "0".repeat(64);
const SCHEDULES = ["II", "III", "IV", "V"];
const CONTAINER_TYPES = ["vault", "unitBox", "drugBag", "other"];
const CONTAINER_TYPE_LABELS = { vault: "Safe / vault", unitBox: "Unit lock box", drugBag: "Drug bag", other: "Other" };
const DOSE_UNITS = ["mcg", "mg", "g", "mL", "units", "tablet"];
const DEFAULT_WITNESS_MINUTES = 30;
const MIN_WITNESS_MINUTES = 5;
const MAX_WITNESS_MINUTES = 240;
/** The witness must have signed in (entered their password) this recently. */
const RECENT_AUTH_SECONDS = 5 * 60;
const REMOVAL_REASONS = ["expired", "damaged", "recalled", "other"];
const DISCREPANCY_OUTCOMES = ["countError", "ledgerCorrected", "lossConfirmed", "theftReported", "foundStock", "other"];

/**
 * Entry types. direction: in (adds to `toContainerId`), out (removes from
 * `fromContainerId`), move (both), none (no stock change).
 * access: use = useControlledSubstances, manage = manageControlledSubstances.
 * witness: always | never | waste (only when an amount is wasted).
 * stock: which lots may leave (unexpired | any).
 * reversible: a manager can post a reversing entry for it.
 */
const ENTRY_TYPES = Object.freeze({
  receive: { label: "Received", direction: "in", access: "manage", witness: "never", reversible: true },
  transfer: { label: "Transferred", direction: "move", access: "use", witness: "never", stock: "any", reversible: true },
  administration: { label: "Administered", direction: "out", access: "use", witness: "waste", stock: "unexpired", reversible: true },
  waste: { label: "Wasted", direction: "out", access: "use", witness: "always", stock: "any", reversible: true },
  removal: { label: "Removed (expired or damaged)", direction: "out", access: "manage", witness: "always", stock: "any", reversible: true },
  return: { label: "Returned to supplier", direction: "out", access: "manage", witness: "never", stock: "any", reversible: true },
  adjustment: { label: "Discrepancy adjustment", direction: "adjust", access: "manage", witness: "never", reversible: true },
  count: { label: "Count", direction: "none", access: "use", witness: "always", reversible: false },
  seal: { label: "Seal", direction: "none", access: "use", witness: "always", reversible: false },
  reversal: { label: "Reversal", direction: "adjust", access: "manage", witness: "never", reversible: false },
});

/** Types that start as a pending action and post only once a second member witnesses them. */
const WITNESSED_TYPES = ["administration", "waste", "removal", "count", "seal"];

class ControlledRuleError extends Error {
  constructor(message) {
    super(message);
    this.name = "ControlledRuleError";
  }
}

// ---------------------------------------------------------------- hash chain

/**
 * JSON with object keys sorted at every level and undefined dropped, so the same
 * content always produces the same text (and hash), whatever order it was built in.
 */
function canonicalJson(value) {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  if (typeof value === "object") {
    if (typeof value.toDate === "function") return JSON.stringify(value.toDate().toISOString());
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  if (typeof value === "number" && !Number.isFinite(value)) return "null";
  return JSON.stringify(value);
}

function sha256(textValue) {
  return crypto.createHash("sha256").update(textValue, "utf8").digest("hex");
}

/** The fields an entry's hash covers: everything but the hash. */
function hashedContent(entry) {
  const { hash: _hash, ...content } = entry || {};
  return content;
}

/** The hash of an entry whose `prevHash` is already set. */
function entryHash(entry) {
  const content = hashedContent(entry);
  return sha256(`${content.prevHash || ""}\n${canonicalJson(content)}`);
}

/**
 * Link a new entry to the chain head. Returns the entry with seq, prevHash and hash set.
 * @param {object} content the entry without seq/prevHash/hash
 * @param {{seq?: number, hash?: string}|null} head the current chain head (null = empty ledger)
 */
function chainEntry(content, head) {
  const seq = (head?.seq || 0) + 1;
  const prevHash = head?.hash || GENESIS_HASH;
  const entry = { ...content, seq, prevHash };
  return { ...entry, hash: entryHash(entry) };
}

/**
 * Check a department's whole ledger. `entries` in any order; `head` is the stored chain
 * head. Returns { ok, count, lastSeq, lastHash, problems: [{ seq, entryId, problem }] }.
 */
function verifyChain(entries = [], head = null) {
  const sorted = [...entries].sort((a, b) => (a.seq || 0) - (b.seq || 0));
  const problems = [];
  let prevHash = GENESIS_HASH;
  let expectedSeq = 1;
  for (const entry of sorted) {
    if (entry.seq !== expectedSeq) {
      problems.push({ seq: entry.seq, entryId: entry.id, problem: expectedSeq < entry.seq ? `Entries ${expectedSeq}–${entry.seq - 1} are missing.` : `Entry number ${entry.seq} appears more than once.` });
      expectedSeq = entry.seq;
    }
    if (entry.prevHash !== prevHash) {
      problems.push({ seq: entry.seq, entryId: entry.id, problem: "Doesn't link to the entry before it." });
    }
    if (entryHash(entry) !== entry.hash) {
      problems.push({ seq: entry.seq, entryId: entry.id, problem: "Its contents changed after it was recorded." });
    }
    prevHash = entry.hash;
    expectedSeq += 1;
  }
  const last = sorted[sorted.length - 1] || null;
  if (head) {
    if ((head.seq || 0) !== (last?.seq || 0)) {
      problems.push({ seq: head.seq || 0, entryId: head.entryId || "", problem: `The ledger should end at entry ${head.seq || 0} but ends at ${last?.seq || 0}.` });
    } else if ((head.hash || GENESIS_HASH) !== (last?.hash || GENESIS_HASH)) {
      problems.push({ seq: head.seq || 0, entryId: head.entryId || "", problem: "The last entry doesn't match the recorded end of the ledger." });
    }
  }
  return { ok: problems.length === 0, count: sorted.length, lastSeq: last?.seq || 0, lastHash: last?.hash || GENESIS_HASH, problems };
}

// ---------------------------------------------------------------- stock

function balanceId(containerId, itemId, key) {
  return `${containerId}__${itemId}__${key}`;
}

/** Same lot number + expiration = same key everywhere (matches the E1/E4 inventory's key). */
function lotKey(lot = "", expiration = "") {
  return sha256(`${lot}\u0000${expiration}`).slice(0, 16);
}

function wholeQuantity(value, { allowZero = false, max = 100_000 } = {}) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || (!allowZero && n === 0) || n > max) return null;
  return n;
}

/** A measured amount (dose given, amount wasted): positive, at most 4 decimals. */
function measuredAmount(value) {
  if (value === "" || value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) return NaN;
  return Math.round(n * 10000) / 10000;
}

function isExpired(expiration, today) {
  return Boolean(expiration) && expiration < today;
}

function available(balance) {
  return Math.max(0, (balance?.quantity || 0) - (balance?.reserved || 0));
}

/**
 * Which lots in a container to take `quantity` units of one medication from: the chosen
 * lot, or the soonest-expiring available lots first.
 * @param {object[]} balances the container's balances for this medication
 */
function pickLots(balances, quantity, { lotKey: chosen = "", stock = "any", today }) {
  const inStock = (balances || []).filter((b) => available(b) > 0);
  let candidates;
  if (chosen) {
    candidates = inStock.filter((b) => b.lotKey === chosen);
    if (!candidates.length) throw new ControlledRuleError("That lot isn't available in this container.");
    if (stock === "unexpired" && isExpired(candidates[0].expiration, today)) {
      throw new ControlledRuleError(`Lot ${candidates[0].lot} expired on ${candidates[0].expiration} and can't be given.`);
    }
  } else {
    candidates = stock === "unexpired" ? inStock.filter((b) => !isExpired(b.expiration, today)) : inStock;
  }
  const total = candidates.reduce((sum, b) => sum + available(b), 0);
  if (total < quantity) {
    const reserved = (balances || []).reduce((sum, b) => sum + (b.reserved || 0), 0);
    throw new ControlledRuleError(`Only ${total} available in this container${reserved ? ` (${reserved} held for actions waiting for a witness)` : ""}.`);
  }
  const sorted = [...candidates].sort((a, b) => {
    const ae = a.expiration || "9999-12-31";
    const be = b.expiration || "9999-12-31";
    if (ae !== be) return ae < be ? -1 : 1;
    return a.lotKey < b.lotKey ? -1 : a.lotKey > b.lotKey ? 1 : 0;
  });
  const picks = [];
  let remaining = quantity;
  for (const b of sorted) {
    if (!remaining) break;
    const take = Math.min(available(b), remaining);
    picks.push({ itemId: b.itemId, lotKey: b.lotKey, lot: b.lot || "", expiration: b.expiration || "", take });
    remaining -= take;
  }
  return picks;
}

/**
 * Apply signed line deltas to balances. `balances` maps balance id → current balance (or
 * null). `release` maps balance id → reserved units to release (a witnessed action posting).
 * Returns { next: Map(id → new balance), lines: lines with `after` set }. Throws when any
 * balance would go below zero or below what is still reserved.
 */
function applyLines(balances, lines, { at, entryId, release = new Map(), medication = {} }) {
  const next = new Map();
  const get = (id) => (next.has(id) ? next.get(id) : balances.get(id) || null);
  const out = [];
  for (const [id, units] of release) {
    const current = get(id);
    if (!current) continue;
    next.set(id, { ...current, reserved: Math.max(0, (current.reserved || 0) - units) });
  }
  for (const line of lines) {
    const id = balanceId(line.containerId, line.itemId, line.lotKey);
    const current = get(id);
    const quantity = (current?.quantity || 0) + line.delta;
    const reserved = current?.reserved || 0;
    if (quantity < 0) throw new ControlledRuleError(`That would leave less than zero of lot ${line.lot || "(no lot)"} in this container.`);
    if (quantity < reserved) throw new ControlledRuleError(`Lot ${line.lot || "(no lot)"} has ${reserved} held for actions waiting for a witness.`);
    const med = medication[line.itemId] || {};
    next.set(id, {
      id,
      containerId: line.containerId,
      itemId: line.itemId,
      lotKey: line.lotKey,
      lot: line.lot || "",
      expiration: line.expiration || "",
      medicationName: current?.medicationName || med.name || "",
      schedule: current?.schedule || med.schedule || "",
      strength: current?.strength || med.strength || "",
      unitOfMeasure: current?.unitOfMeasure || med.unitOfMeasure || "each",
      ...(current || {}),
      quantity,
      reserved,
      lastEntryId: entryId,
      updatedAt: at,
    });
    out.push({ ...line, after: quantity });
  }
  return { next, lines: out };
}

/** Reserve units on balances for a pending action. Returns Map(id → new balance). Throws if not available. */
function reserveUnits(balances, reservations, at) {
  const next = new Map();
  for (const { id, units } of reservations) {
    const current = next.get(id) || balances.get(id);
    if (!current || available(current) < units) throw new ControlledRuleError("Those units are no longer available in this container.");
    next.set(id, { ...current, reserved: (current.reserved || 0) + units, updatedAt: at });
  }
  return next;
}

/** Ledger lines for a stock movement: one per lot per container (negative = out). */
function movementLines(type, { quantity, fromContainerId, toContainerId, fromBalances, itemId, lot, expiration, lotKey: chosen, today }) {
  const rule = ENTRY_TYPES[type];
  if (!rule) throw new ControlledRuleError("Unknown entry type.");
  if (rule.direction === "in") {
    return [{ containerId: toContainerId, itemId, lotKey: lotKey(lot, expiration), lot, expiration, delta: quantity }];
  }
  if (rule.direction !== "out" && rule.direction !== "move") throw new ControlledRuleError("That entry type doesn't move stock.");
  const picks = pickLots(fromBalances, quantity, { lotKey: chosen, stock: rule.stock, today });
  const out = picks.map((p) => ({ containerId: fromContainerId, itemId: p.itemId, lotKey: p.lotKey, lot: p.lot, expiration: p.expiration, delta: -p.take }));
  if (rule.direction === "out") return out;
  return [...out, ...picks.map((p) => ({ containerId: toContainerId, itemId: p.itemId, lotKey: p.lotKey, lot: p.lot, expiration: p.expiration, delta: p.take }))];
}

/** The opposite of an entry's lines, for a reversal. */
function reversedLines(lines = []) {
  return lines.map(({ after: _after, ...line }) => ({ ...line, delta: -line.delta }));
}

// ---------------------------------------------------------------- counts and seals

/**
 * Compare a count with the balances. `expected` rows: [{ itemId, lotKey, lot, expiration,
 * expected }]; `counted` rows: [{ itemId, lotKey, counted }]. A row counted but not on the
 * books is a difference too. Returns { rows, differences } where each row has `difference`
 * = counted - expected.
 */
function compareCount(expected = [], counted = []) {
  const key = (r) => `${r.itemId}__${r.lotKey}`;
  const countedBy = new Map(counted.map((r) => [key(r), r]));
  const rows = expected.map((r) => {
    const c = countedBy.get(key(r));
    const countedValue = c ? c.counted : null;
    return { ...r, counted: countedValue, difference: countedValue === null ? null : countedValue - r.expected };
  });
  const known = new Set(expected.map(key));
  for (const c of counted) {
    if (!known.has(key(c))) rows.push({ itemId: c.itemId, lotKey: c.lotKey, lot: c.lot || "", expiration: c.expiration || "", medicationName: c.medicationName || "", expected: 0, counted: c.counted, difference: c.counted });
  }
  const missing = rows.filter((r) => r.counted === null);
  if (missing.length) throw new ControlledRuleError("Count every line before submitting.");
  return { rows, differences: rows.filter((r) => r.difference !== 0) };
}

/** Problems a seal check finds: wrong number, or not intact. */
function sealProblems(container, { sealNumberSeen = "", intact = true } = {}) {
  const problems = [];
  const expected = container?.seal?.status === "sealed" ? container.seal.number : "";
  if (!expected) problems.push("This container has no seal on record.");
  else if (String(sealNumberSeen).trim().toUpperCase() !== String(expected).trim().toUpperCase()) {
    problems.push(`Seal number ${sealNumberSeen || "(blank)"} doesn't match ${expected} on record.`);
  }
  if (!intact) problems.push("Seal isn't intact.");
  return problems;
}

// ---------------------------------------------------------------- witnesses

/**
 * Is the ID token's sign-in recent enough to witness? `authTime` is seconds since the
 * epoch (the token's auth_time claim). Returns "" when fine, else the reason.
 */
function recentAuthProblem(authTime, nowMs = Date.now(), maxAgeSeconds = RECENT_AUTH_SECONDS) {
  const t = Number(authTime);
  if (!Number.isFinite(t) || t <= 0) return "Your sign-in time couldn't be checked. Enter your password again.";
  const age = nowMs / 1000 - t;
  if (age > maxAgeSeconds) return "Enter your password again to witness (sign-ins older than 5 minutes can't witness).";
  if (age < -120) return "Your sign-in time is in the future. Check this device's clock and sign in again.";
  return "";
}

/** Whether `witnessUid` may witness an action `actorUid` started. */
function witnessProblem(actorUid, witnessUid) {
  if (!witnessUid) return "Sign in to witness.";
  if (actorUid === witnessUid) return "A second person must witness. You can't witness your own action.";
  return "";
}

function pendingExpired(pending, nowIso) {
  return Boolean(pending?.expiresAt) && pending.expiresAt <= nowIso;
}

// ---------------------------------------------------------------- DEA

/**
 * A DEA registration number: two letters and seven digits, the last a check digit:
 * (d1 + d3 + d5) + 2 × (d2 + d4 + d6), last digit.
 */
function validDeaNumber(value = "") {
  const v = String(value || "").trim().toUpperCase();
  if (!/^[A-Z][A-Z9][0-9]{7}$/.test(v)) return false;
  const d = v.slice(2).split("").map(Number);
  const sum = d[0] + d[2] + d[4] + 2 * (d[1] + d[3] + d[5]);
  return sum % 10 === d[6];
}

/** Schedule II receipts need a DEA Form 222 number or a CSOS order number. */
function receiptReferenceProblem(schedule, { dea222Number = "", csosOrderNumber = "" } = {}) {
  if (schedule !== "II") return "";
  if (String(dea222Number).trim() || String(csosOrderNumber).trim()) return "";
  return "Schedule II receipts need the DEA Form 222 number or the CSOS order number.";
}

/** Normalise a seal number: letters, digits and dashes, upper case. */
function cleanSealNumber(value = "") {
  return String(value || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 40);
}

module.exports = {
  CONTAINER_TYPES,
  CONTAINER_TYPE_LABELS,
  ControlledRuleError,
  DEFAULT_WITNESS_MINUTES,
  DISCREPANCY_OUTCOMES,
  DOSE_UNITS,
  ENTRY_TYPES,
  GENESIS_HASH,
  MAX_WITNESS_MINUTES,
  MIN_WITNESS_MINUTES,
  RECENT_AUTH_SECONDS,
  REMOVAL_REASONS,
  SCHEDULES,
  WITNESSED_TYPES,
  applyLines,
  available,
  balanceId,
  canonicalJson,
  chainEntry,
  cleanSealNumber,
  compareCount,
  entryHash,
  isExpired,
  lotKey,
  measuredAmount,
  movementLines,
  pendingExpired,
  pickLots,
  receiptReferenceProblem,
  recentAuthProblem,
  reserveUnits,
  reversedLines,
  sealProblems,
  sha256,
  validDeaNumber,
  verifyChain,
  wholeQuantity,
  witnessProblem,
};
