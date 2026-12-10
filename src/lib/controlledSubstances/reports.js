/**
 * Controlled substances: labels and the report calculations the page shows and prints.
 * Pure functions over ledger entries (emsControlledEntries), balances and discrepancies;
 * nothing here reads or writes Firestore. Server rules live in
 * functions/lib/parity/controlledSubstances/logic.js; the labels mirror its ENTRY_TYPES
 * (tests/unit/controlledSubstances.test.mjs checks they match).
 */

export const ENTRY_TYPE_LABELS = {
  receive: "Received",
  transfer: "Transferred",
  administration: "Administered",
  waste: "Wasted",
  removal: "Removed (expired or damaged)",
  return: "Returned to supplier",
  adjustment: "Discrepancy adjustment",
  count: "Count",
  seal: "Seal",
  reversal: "Reversal",
};

/** Actions a crew member or manager starts, with who may and whether a witness is needed. */
export const ACTIONS = {
  administration: { label: "Administer", access: "use", witness: "waste" },
  waste: { label: "Waste", access: "use", witness: "always" },
  transfer: { label: "Transfer", access: "use", witness: "never" },
  count: { label: "Count", access: "use", witness: "always" },
  seal: { label: "Seal check or new seal", access: "use", witness: "always" },
  receive: { label: "Receive", access: "manage", witness: "never" },
  removal: { label: "Remove expired or damaged", access: "manage", witness: "always" },
  return: { label: "Return to supplier", access: "manage", witness: "never" },
};

export const CONTAINER_TYPE_LABELS = { vault: "Safe / vault", unitBox: "Unit lock box", drugBag: "Drug bag", other: "Other" };
export const DOSE_UNITS = ["mcg", "mg", "g", "mL", "units", "tablet"];
export const ROUTES = ["IV", "IO", "IM", "SC", "IN", "PO", "SL", "Buccal", "Inhaled", "ET", "Topical", "PR"];
export const REMOVAL_REASONS = { expired: "Expired", damaged: "Damaged / broken", recalled: "Recalled", other: "Other" };
export const DISCREPANCY_OUTCOMES = {
  countError: "Counting error (books were right)",
  ledgerCorrected: "Ledger corrected (an entry was missing or wrong)",
  lossConfirmed: "Loss confirmed",
  theftReported: "Theft or significant loss reported (DEA Form 106)",
  foundStock: "Stock found",
  other: "Other",
};
export const PENDING_STATUS_LABELS = { pending: "Waiting for witness", witnessed: "Witnessed", declined: "Declined", cancelled: "Cancelled", expired: "Expired" };

const inRange = (at, from, to) => (!from || at.slice(0, 10) >= from) && (!to || at.slice(0, 10) <= to);
const medName = (e) => e.medication?.name || e.itemId || "(unknown)";

/** "YYYY-MM-DD" today in UTC (entries are stamped in UTC). */
export function todayIso(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

export function formatDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Units on hand that aren't held back by an action waiting for a witness. */
export function availableUnits(balance) {
  return Math.max(0, (balance?.quantity || 0) - (balance?.reserved || 0));
}

/**
 * On-hand quantity per container, medication and lot as of a moment, rebuilt from the
 * ledger lines (every stock change is a line with a signed delta).
 * @returns {Map<string, {containerId, itemId, lotKey, lot, expiration, medication, quantity}>}
 */
export function balancesAsOf(entries = [], asOfIso = "") {
  const map = new Map();
  const medications = new Map(entries.filter((e) => e.medication?.itemId).map((e) => [e.medication.itemId, e.medication]));
  const sorted = [...entries].sort((a, b) => (a.seq || 0) - (b.seq || 0));
  for (const entry of sorted) {
    if (asOfIso && entry.at > asOfIso) continue;
    for (const line of entry.lines || []) {
      const key = `${line.containerId}__${line.itemId}__${line.lotKey}`;
      const row = map.get(key) || {
        containerId: line.containerId, itemId: line.itemId, lotKey: line.lotKey, lot: line.lot || "",
        expiration: line.expiration || "", medication: medications.get(line.itemId) || null, quantity: 0,
      };
      row.quantity += line.delta;
      map.set(key, row);
    }
  }
  return map;
}

/**
 * The ledger lines of one container (optionally one medication) in order, each with the
 * running balance of its lot after the entry (`after`, stored on the line when posted).
 */
export function runningBalance(entries = [], containerId, itemId = "") {
  const rows = [];
  const sorted = [...entries].sort((a, b) => (a.seq || 0) - (b.seq || 0));
  for (const entry of sorted) {
    for (const line of entry.lines || []) {
      if (line.containerId !== containerId || (itemId && line.itemId !== itemId)) continue;
      rows.push({ seq: entry.seq, at: entry.at, type: entry.type, entryId: entry.id, medication: medName(entry), lot: line.lot, delta: line.delta, after: line.after, actor: entry.actor?.name || "", witness: entry.witness?.name || "" });
    }
  }
  return rows;
}

/** Whether a reversal undid this entry (by id). */
export function reversedIds(entries = []) {
  return new Set(entries.filter((e) => e.type === "reversal" && e.reversesEntryId).map((e) => e.reversesEntryId));
}

/**
 * Units administered, wasted and removed by medication and container between two dates
 * (inclusive). Reversed entries and their reversals are left out.
 */
export function usageReport(entries = [], { from = "", to = "" } = {}) {
  const reversed = reversedIds(entries);
  const rows = new Map();
  for (const e of entries) {
    if (!["administration", "waste", "removal", "return"].includes(e.type) || reversed.has(e.id) || !inRange(e.at || "", from, to)) continue;
    for (const line of e.lines || []) {
      if (line.delta >= 0) continue;
      const key = `${line.itemId}__${line.containerId}`;
      const row = rows.get(key) || {
        itemId: line.itemId, medication: medName(e), schedule: e.medication?.schedule || "", containerId: line.containerId,
        containerName: e.containerNames?.[line.containerId] || line.containerId, administered: 0, doses: 0, wasted: 0, removed: 0, returned: 0,
      };
      const units = -line.delta;
      if (e.type === "administration") row.administered += units;
      if (e.type === "waste") row.wasted += units;
      if (e.type === "removal") row.removed += units;
      if (e.type === "return") row.returned += units;
      rows.set(key, row);
    }
    if (e.type === "administration") {
      const key = `${e.itemId}__${e.fromContainerId}`;
      if (rows.has(key)) rows.get(key).doses += 1;
    }
  }
  return [...rows.values()].sort((a, b) => a.medication.localeCompare(b.medication) || a.containerName.localeCompare(b.containerName));
}

/** Every waste: whole units wasted and partial doses wasted at administration, with both people. */
export function wasteReport(entries = [], { from = "", to = "" } = {}) {
  const reversed = reversedIds(entries);
  return entries
    .filter((e) => inRange(e.at || "", from, to) && !reversed.has(e.id)
      && (e.type === "waste" || (e.type === "administration" && e.details?.wasteAmount)))
    .sort((a, b) => (a.seq || 0) - (b.seq || 0))
    .map((e) => ({
      seq: e.seq,
      at: e.at,
      actionAt: e.actionAt,
      type: e.type,
      medication: medName(e),
      schedule: e.medication?.schedule || "",
      lots: [...new Set((e.lines || []).map((l) => l.lot))].join(", "),
      container: e.containerNames?.[e.fromContainerId] || "",
      unitsWasted: e.type === "waste" ? e.quantity : 0,
      amountWasted: e.details?.wasteAmount ? `${e.details.wasteAmount} ${e.details.wasteUnit || ""}`.trim() : "",
      dose: e.type === "administration" ? `${e.details?.doseAmount ?? ""} ${e.details?.doseUnit || ""}`.trim() : "",
      reason: e.details?.reason || "",
      reference: e.details?.pcrNumber || e.details?.incidentNumber || "",
      actor: e.actor?.name || "",
      witness: e.witness?.name || "",
    }));
}

/** Discrepancies opened in a date range (inclusive), with days open. */
export function discrepancyReport(discrepancies = [], { from = "", to = "", now = new Date() } = {}) {
  return discrepancies
    .filter((d) => inRange(d.openedAt || "", from, to))
    .sort((a, b) => (a.openedAt < b.openedAt ? -1 : 1))
    .map((d) => {
      const end = d.resolution?.at ? new Date(d.resolution.at) : now;
      return {
        id: d.id,
        openedAt: d.openedAt,
        status: d.status,
        kind: d.kind,
        container: d.containerName,
        rows: (d.rows || []).map((r) => `${r.medicationName || r.itemId} lot ${r.lot}: ${r.difference > 0 ? "+" : ""}${r.difference}`).join("; "),
        sealProblems: (d.sealProblems || []).join(" "),
        daysOpen: Math.max(0, Math.floor((end - new Date(d.openedAt)) / 86_400_000)),
        outcome: d.resolution?.outcome ? DISCREPANCY_OUTCOMES[d.resolution.outcome] || d.resolution.outcome : "",
        dea106Reference: d.resolution?.dea106Reference || "",
        foundBy: d.foundBy?.name || "",
        witnessedBy: d.witnessedBy?.name || "",
      };
    });
}

/**
 * The DEA biennial inventory (21 CFR 1304.11) as of a moment from the ledger: every lot on
 * hand by medication and container, Schedule II listed separately from III–V.
 */
export function biennialInventory(entries = [], asOfIso, containersById = {}) {
  const rows = [...balancesAsOf(entries, asOfIso).values()]
    .filter((r) => r.quantity !== 0)
    .map((r) => ({
      ...r,
      medicationName: r.medication?.name || r.itemId,
      schedule: r.medication?.schedule || "",
      strength: r.medication?.strength || "",
      dosageForm: r.medication?.dosageForm || "",
      ndc: r.medication?.ndc || "",
      unitOfMeasure: r.medication?.unitOfMeasure || "each",
      containerName: containersById[r.containerId]?.name || r.containerId,
    }))
    .sort((a, b) => a.medicationName.localeCompare(b.medicationName) || a.containerName.localeCompare(b.containerName) || a.lot.localeCompare(b.lot));
  return {
    scheduleII: rows.filter((r) => r.schedule === "II"),
    scheduleIIItoV: rows.filter((r) => r.schedule !== "II"),
    totalUnits: rows.reduce((s, r) => s + r.quantity, 0),
  };
}

/** Rows to CSV text (first row = header). */
export function toCsv(rows) {
  const cell = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\n");
}
