import { useCallback, useEffect, useState } from "react";
import { HeartHandshake, Lock, Trash2 } from "lucide-react";
import { Panel } from "../shell/ui.jsx";
import { useTenant } from "../../context/TenantContext.jsx";
import DictationButton, { joinDictation } from "../voice/DictationButton.jsx";
import ChatBubbles from "../engagement/ChatBubbles.jsx";
import RatingChips from "../engagement/RatingChips.jsx";
import { callableErrorMessage } from "../../lib/parity/callable.js";
import {
  ANONYMITY_FLOOR, areaLabel, deleteMyInterview, fetchMyCheckIns, finishInterview, sendInterviewTurn, startInterview,
} from "../../lib/engagement/cultureCheck.js";
import "../../styles/engagement.css";

function formatDay(value) {
  if (!value) return "";
  const d = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function PrivacyNote({ floor }) {
  return (
    <div className="engagement-note">
      <Lock size={14} aria-hidden="true" /> <strong>How your answers are kept.</strong>{" "}
      Your name isn&apos;t stored with your answers, and names, phone numbers and emails you type are removed.
      No one in the department can open your answers, the chief included. Leadership sees only a summary of
      everyone&apos;s answers, written after the check-in closes and only if at least {floor} people finished.
      You can read or delete your answers here until the check-in closes; after that they can&apos;t be traced back to you.
    </div>
  );
}

function Interview({ departmentId, round, floor, onChange }) {
  const interview = round.interview;
  const [message, setMessage] = useState("");
  const [rating, setRating] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function run(fn) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(callableErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const send = (skip = false) => run(async () => {
    const result = await sendInterviewTurn(departmentId, round.id, { message: skip ? "" : message, rating: skip ? null : rating, skip });
    setMessage("");
    setRating(null);
    onChange(round.id, result.interview);
  });

  const messages = (interview?.turns || []).map((t) => (t.by === "member"
    ? { mine: true, label: t.area ? areaLabel(t.area) : "", text: t.skipped ? "(skipped)" : t.text || "(rating only)" }
    : { mine: false, text: t.text }));
  const inProgress = interview?.status === "in_progress";

  return (
    <>
      {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
      {!interview ? (
        <>
          <PrivacyNote floor={floor} />
          <p>About ten minutes: six short areas, each with a 1–5 rating and as much or as little as you want to say. You can stop at any point.</p>
          <button type="button" className="primary-button" disabled={busy} onClick={() => run(async () => onChange(round.id, (await startInterview(departmentId, round.id)).interview))}>
            {busy ? "Starting…" : "Start my check-in"}
          </button>
        </>
      ) : (
        <>
          {inProgress ? <p className="occupancy-muted">Area {Math.min(interview.areaNumber, interview.areaCount)} of {interview.areaCount}{interview.stage === "final" ? ": last question" : ""}</p> : null}
          <ChatBubbles messages={messages} label="Your check-in" />
          {inProgress ? (
            <form className="engagement-compose" onSubmit={(e) => { e.preventDefault(); send(false); }}>
              {interview.askRating ? (
                <RatingChips value={rating} onChange={setRating} disabled={busy} label={`Rate ${areaLabel(interview.areaKey)}`} />
              ) : null}
              <label className="config-field">
                <span>Your answer</span>
                <textarea value={message} onChange={(e) => setMessage(e.target.value)} maxLength={1500} disabled={busy}
                  placeholder="Please don't use names." />
              </label>
              <div className="engagement-actions">
                <button type="submit" className="primary-button" disabled={busy || (!message.trim() && rating === null)}>{busy ? "Sending…" : "Send"}</button>
                <DictationButton onText={(chunk) => setMessage((v) => joinDictation(v, chunk))} disabled={busy} />
                {interview.stage !== "final" ? <button type="button" className="secondary-button" disabled={busy} onClick={() => send(true)}>Skip this one</button> : null}
                {interview.canFinish ? (
                  <button type="button" className="secondary-button" disabled={busy}
                    onClick={() => run(async () => onChange(round.id, (await finishInterview(departmentId, round.id)).interview))}>
                    Finish now
                  </button>
                ) : null}
              </div>
            </form>
          ) : (
            <p className="df-success" role="status">You finished this check-in{interview.completedOn ? ` on ${formatDay(interview.completedOn)}` : ""}. Thank you.</p>
          )}
          <div className="engagement-actions">
            {confirmDelete ? (
              <>
                <span>Delete all your answers in this check-in? This can&apos;t be undone.</span>
                <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirmDelete(false)}>Keep them</button>
                <button type="button" className="primary-button" disabled={busy}
                  onClick={() => run(async () => { await deleteMyInterview(departmentId, round.id); setConfirmDelete(false); onChange(round.id, null); })}>
                  Delete my answers
                </button>
              </>
            ) : (
              <button type="button" className="link-button" onClick={() => setConfirmDelete(true)}><Trash2 size={14} /> Delete my answers</button>
            )}
          </div>
        </>
      )}
    </>
  );
}

/** Employee Portal: My Check-in (Culture Check stay interview). */
export default function MyCheckIn() {
  const { departmentId } = useTenant();
  const [state, setState] = useState({ loading: true, rounds: [], floor: ANONYMITY_FLOOR, error: "" });

  const load = useCallback(async () => {
    if (!departmentId) return;
    try {
      const data = await fetchMyCheckIns(departmentId);
      setState({ loading: false, rounds: data.rounds || [], floor: data.floor || ANONYMITY_FLOOR, error: "" });
    } catch (e) {
      setState((s) => ({ ...s, loading: false, error: callableErrorMessage(e, "Couldn't load your check-ins.") }));
    }
  }, [departmentId]);

  useEffect(() => {
    load();
  }, [load]);

  const onChange = (roundId, interview) => setState((s) => ({ ...s, rounds: s.rounds.map((r) => (r.id === roundId ? { ...r, interview } : r)) }));

  return (
    <Panel title="My Check-in" icon={HeartHandshake}>
      {state.loading ? <p role="status">Loading…</p> : null}
      {state.error ? <div className="checklist-missing-alert" role="alert">{state.error}</div> : null}
      {!state.loading && !state.error && !state.rounds.length ? (
        <p className="occupancy-muted">No check-in is open for you right now. When leadership opens one and invites you, it shows up here.</p>
      ) : null}
      {state.rounds.map((round) => (
        <section key={round.id} className="engagement-round">
          <h3 className="engagement-subhead">{round.title}</h3>
          {round.closesOn ? <p className="occupancy-muted">Open until {formatDay(round.closesOn)} or until leadership closes it.</p> : null}
          <Interview departmentId={departmentId} round={round} floor={state.floor} onChange={onChange} />
        </section>
      ))}
    </Panel>
  );
}
