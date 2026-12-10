import { useState } from "react";
import { ShieldAlert, ShieldCheck, ShieldQuestion } from "lucide-react";
import { describeError, verifyLedger } from "../../lib/controlledSubstances/service.js";
import { formatDateTime } from "../../lib/controlledSubstances/reports.js";

/**
 * The ledger's tamper check: the last full verification (every hash recomputed on the
 * server) against the current end of the ledger, with a button to check again.
 */
export default function ChainStatus({ departmentId, head, verification, onMessage, onError }) {
  const [busy, setBusy] = useState(false);
  const entries = head?.seq || 0;
  let state = "stale";
  let title = "Not checked yet";
  let detail = entries ? `${entries} entries recorded.` : "No entries yet.";
  if (verification && !verification.ok) {
    state = "broken";
    title = "Ledger check FAILED";
    const first = verification.problems?.[0];
    detail = `${verification.problemCount || verification.problems?.length || 0} problem(s)${first ? `, first at entry ${first.seq}: ${first.problem}` : ""} Checked ${formatDateTime(verification.checkedAt)}. Tell a controlled substance manager.`;
  } else if (verification?.ok && verification.lastSeq === entries) {
    state = "ok";
    title = "Ledger intact";
    detail = `All ${entries} entries verified ${formatDateTime(verification.checkedAt)}.`;
  } else if (verification?.ok) {
    title = "Ledger intact up to the last check";
    detail = `Entries 1–${verification.lastSeq} verified ${formatDateTime(verification.checkedAt)}; ${entries - verification.lastSeq} recorded since.`;
  }
  const Icon = state === "ok" ? ShieldCheck : state === "broken" ? ShieldAlert : ShieldQuestion;

  async function verify() {
    setBusy(true);
    try {
      const result = await verifyLedger(departmentId);
      onMessage(result.ok ? `Ledger verified: ${result.count} entries, every hash matches.` : `Ledger check failed: ${result.problemCount} problem(s).`);
    } catch (e) {
      onError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`cs-chain cs-chain-${state}`} role="status" aria-live="polite">
      <Icon size={22} aria-hidden="true" />
      <div>
        <strong>{title}</strong>
        <small>{detail}</small>
      </div>
      <button type="button" className="secondary-button" onClick={verify} disabled={busy}>{busy ? "Checking…" : "Verify now"}</button>
    </div>
  );
}
