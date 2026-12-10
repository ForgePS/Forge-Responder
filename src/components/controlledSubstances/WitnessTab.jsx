import { useState } from "react";
import { UserCheck } from "lucide-react";
import { Modal, Panel } from "../shell/ui.jsx";
import { formatDateTime } from "../../lib/controlledSubstances/reports.js";
import {
  cancelPending, confirmPasswordForWitness, describeError, signInAgeSeconds, witnessPending,
} from "../../lib/controlledSubstances/service.js";

function minutesLeft(expiresAt) {
  return Math.max(0, Math.round((Date.parse(expiresAt) - Date.now()) / 60000));
}

function Details({ p }) {
  const i = p.input || {};
  if (p.type === "count") {
    return (
      <table className="ems-table">
        <thead><tr><th>Medication</th><th>Lot</th><th>Counted</th><th>On the books</th></tr></thead>
        <tbody>
          {(p.count?.rows || []).map((r) => (
            <tr key={`${r.itemId}-${r.lotKey}`}>
              <td>{r.medicationName || r.itemId}</td><td>{r.lot}</td><td className="ems-num">{r.counted}</td>
              <td className={`ems-num ${r.difference < 0 ? "cs-diff-short" : r.difference > 0 ? "cs-diff-over" : ""}`}>{r.expected}{r.difference ? ` (${r.difference > 0 ? "+" : ""}${r.difference})` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  if (p.type === "seal") {
    return <p>{p.seal?.action === "check" ? `Seal seen: ${p.seal.sealNumberSeen}${p.seal.intact ? "" : " (NOT intact)"}. On record: ${p.seal.previousNumber || "none"}.` : `New seal ${p.seal?.newSealNumber}. Previous: ${p.seal?.previousNumber || "none"}.`}</p>;
  }
  return (
    <ul className="ems-lots">
      {(p.picks || []).map((pk) => <li key={pk.lotKey}>{pk.take} × lot {pk.lot} (exp {pk.expiration})</li>)}
      {i.doseAmount ? <li>Dose given: {i.doseAmount} {i.doseUnit}{i.route ? ` ${i.route}` : ""}</li> : null}
      {i.wasteAmount ? <li><strong>Wasted: {i.wasteAmount} {i.wasteUnit}</strong></li> : null}
      {i.reason ? <li>Reason: {i.reason}</li> : null}
      {i.removalReason ? <li>Removal: {i.removalReason}{i.reference ? ` · ref ${i.reference}` : ""}</li> : null}
      {p.pcr?.pcrNumber || i.pcrNumber || i.incidentNumber ? <li>Report: {p.pcr?.pcrNumber || i.pcrNumber || ""} {i.incidentNumber ? `· incident ${i.incidentNumber}` : ""}</li> : null}
      {i.note ? <li>Note: {i.note}</li> : null}
    </ul>
  );
}

/**
 * Actions waiting for a second member. A witness confirms their password first, so the
 * server sees a sign-in from the last 5 minutes; nobody can witness their own action.
 */
export default function WitnessTab({ departmentId, pending, user, canUse, onMessage, witnessMinutes }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(null); // { pending, decision }
  const [password, setPassword] = useState("");
  const [note, setNote] = useState("");
  const sorted = [...pending].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));

  async function submit(target, decision, withPassword) {
    setBusy(target.id);
    setError("");
    try {
      if (withPassword) await confirmPasswordForWitness(withPassword);
      const result = await witnessPending(departmentId, target.id, decision, note);
      setAsking(null);
      setPassword("");
      setNote("");
      if (decision === "decline") onMessage("Declined. The units it held were released.");
      else onMessage(`Witnessed. Posted as ledger entry #${result.seq || ""}.${result.discrepancyId ? " The count didn't match, so a discrepancy was opened." : ""}`);
    } catch (e) {
      setError(e?.message && !e.code ? e.message : describeError(e));
    } finally {
      setBusy("");
    }
  }

  async function start(target, decision) {
    setError("");
    setNote("");
    const age = await signInAgeSeconds().catch(() => null);
    setAsking({ pending: target, decision, fresh: age !== null && age < 240 });
  }

  async function cancel(target) {
    setBusy(target.id);
    try {
      await cancelPending(departmentId, target.id);
      onMessage("Cancelled. Nothing was recorded and the units it held were released.");
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy("");
    }
  }

  return (
    <Panel title="Waiting for a witness" icon={UserCheck}>
      <p className="occupancy-muted">
        Waste, removals, counts and seal changes are recorded only when a second member witnesses them
        {witnessMinutes ? ` within ${witnessMinutes} minutes` : ""}. Witness only what you saw.
      </p>
      {error && !asking ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      {!sorted.length ? <p className="occupancy-muted">Nothing is waiting.</p> : null}
      {sorted.map((p) => {
        const mine = p.actor?.uid === user?.uid;
        return (
          <article key={p.id} className={`cs-witness-card${mine ? " mine" : ""}`}>
            <strong>{p.summary}</strong>
            <small className="occupancy-muted">
              Started by {mine ? "you" : p.actor?.name} {formatDateTime(p.createdAt)} · expires in {minutesLeft(p.expiresAt)} min
            </small>
            <Details p={p} />
            <div className="df-card-actions">
              {mine ? (
                <>
                  <span className="occupancy-muted">Ask another member to witness this on their own device.</span>
                  <button type="button" className="secondary-button" disabled={busy === p.id} onClick={() => cancel(p)}>Cancel</button>
                </>
              ) : canUse ? (
                <>
                  <button type="button" className="primary-button" disabled={busy === p.id} onClick={() => start(p, "attest")}>Witness</button>
                  <button type="button" className="secondary-button" disabled={busy === p.id} onClick={() => start(p, "decline")}>Decline</button>
                </>
              ) : null}
            </div>
          </article>
        );
      })}
      {asking ? (
        <Modal title={asking.decision === "attest" ? "Witness" : "Decline to witness"} onClose={() => { setAsking(null); setPassword(""); }}>
          <form className="ems-form" onSubmit={(e) => { e.preventDefault(); submit(asking.pending, asking.decision, asking.fresh ? "" : password); }}>
            {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
            <p><strong>{asking.pending.summary}</strong></p>
            <p className="occupancy-muted">Started by {asking.pending.actor?.name}. You are signed in as {user?.email || user?.displayName}.</p>
            {asking.decision === "attest" ? (
              <p>By witnessing you confirm you saw this happen{asking.pending.type === "count" ? " and the counts above are what you saw" : ""}.</p>
            ) : null}
            {!asking.fresh ? (
              <label className="config-field">
                <span>Your password *</span>
                <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              </label>
            ) : null}
            <label className="config-field">
              <span>{asking.decision === "decline" ? "Why *" : "Note"}</span>
              <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} required={asking.decision === "decline"} />
            </label>
            <p className="cs-legal">Recorded as an action by you, signed in to FORGE. Not a legal signature.</p>
            <div className="df-actions">
              <button type="button" className="secondary-button" onClick={() => { setAsking(null); setPassword(""); }}>Back</button>
              <button type="submit" className="primary-button" disabled={Boolean(busy)}>{busy ? "Saving…" : asking.decision === "attest" ? "Witness" : "Decline"}</button>
            </div>
          </form>
        </Modal>
      ) : null}
    </Panel>
  );
}
