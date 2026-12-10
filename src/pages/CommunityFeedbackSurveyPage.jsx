import { useEffect, useState } from "react";
import ChatBubbles from "../components/engagement/ChatBubbles.jsx";
import RatingChips from "../components/engagement/RatingChips.jsx";
import { communityFeedbackToken } from "../lib/parity/publicPaths.js";
import { publicFollowUp, publicGetSurvey, publicOptOut, publicSubmitSurvey } from "../lib/engagement/communityFeedback.js";
import "../styles/engagement.css";

const errorText = (e, fallback) => String(e?.message || "").replace(/^Firebase:\s*/i, "").trim() || fallback;

function formatDay(value) {
  const d = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
}

/**
 * Public community feedback survey at /feedback/<token>: no sign-in. The page learns only
 * the department's name, the incident date and the call type.
 */
export default function CommunityFeedbackSurveyPage() {
  const [token] = useState(() => (typeof window !== "undefined" ? communityFeedbackToken(window.location.pathname) : ""));
  const [wantsStop] = useState(() => (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("stop") === "1" : false));
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ratings, setRatings] = useState({});
  const [comment, setComment] = useState("");
  const [allowContact, setAllowContact] = useState(false);
  const [reply, setReply] = useState("");
  const [optedOut, setOptedOut] = useState("");
  const [showStop, setShowStop] = useState(wantsStop);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!token) {
        setError("This survey link isn't complete. Open the link from your text or email again.");
        setLoading(false);
        return;
      }
      try {
        const data = await publicGetSurvey(token);
        if (!cancelled) setView(data);
      } catch (e) {
        if (!cancelled) setError(errorText(e, "This survey couldn't be opened."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [token]);

  async function run(fn) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e, "Something went wrong. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  const submit = (e) => {
    e.preventDefault();
    run(async () => setView(await publicSubmitSurvey(token, { ratings, comment, allowContact })));
  };
  const followUp = (message = "", stop = false) => run(async () => {
    setView(await publicFollowUp(token, message, stop));
    setReply("");
  });

  const fu = view?.followUp;
  const answered = Object.values(ratings).some(Boolean) || comment.trim();

  return (
    <main className="feedback-survey">
      <div className="feedback-survey__inner">
        <header>
          <p className="feedback-survey__muted">{view?.departmentName || "Fire department"}</p>
          <h1>How did we do?</h1>
          {view ? <p className="feedback-survey__muted">About your {String(view.incidentTypeLabel || "call").toLowerCase()} on {formatDay(view.incidentDate)}.</p> : null}
        </header>

        {loading ? <p role="status">Loading…</p> : null}
        {error ? <p role="alert" className="feedback-survey__error">{error}</p> : null}
        {optedOut ? <p role="status" className="feedback-survey__success">{optedOut}</p> : null}

        {view && !optedOut && showStop ? (
          <section className="feedback-survey__card">
            <p>Don&apos;t want survey messages from {view.departmentName}? We won&apos;t contact you again about surveys.</p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="feedback-survey__primary" disabled={busy}
                onClick={() => run(async () => setOptedOut((await publicOptOut(token)).message))}>Don&apos;t contact me again</button>
              <button type="button" className="feedback-survey__secondary" disabled={busy} onClick={() => setShowStop(false)}>Take the survey instead</button>
            </div>
          </section>
        ) : null}

        {view && !optedOut && !showStop && !view.submitted ? (
          <form className="feedback-survey__card" onSubmit={submit}>
            <p className="feedback-survey__muted">Every question is optional. Your answers go to the department&apos;s leadership.</p>
            {view.questions.map((q) => (
              <fieldset key={q.key} className="feedback-survey__question">
                <legend>{q.label}</legend>
                <RatingChips value={ratings[q.key] || null} onChange={(v) => setRatings((r) => ({ ...r, [q.key]: v }))} disabled={busy}
                  label={q.label} low="Very dissatisfied" high="Very satisfied" />
              </fieldset>
            ))}
            <label className="feedback-survey__question">
              <span style={{ fontWeight: 600 }}>Anything you want to tell us?</span>
              <textarea rows={4} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} disabled={busy}
                placeholder="Please don't include medical details." />
            </label>
            <label>
              <input type="checkbox" checked={allowContact} onChange={(e) => setAllowContact(e.target.checked)} disabled={busy} />{" "}
              You may contact me about my feedback (by the same text or email).
            </label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button type="submit" className="feedback-survey__primary" disabled={busy || !answered}>{busy ? "Sending…" : "Send feedback"}</button>
              <button type="button" className="feedback-survey__link" onClick={() => setShowStop(true)}>Don&apos;t contact me again</button>
            </div>
            <p className="feedback-survey__muted">If you need help now, call 911.</p>
          </form>
        ) : null}

        {view && !optedOut && !showStop && view.submitted ? (
          <section className="feedback-survey__card">
            <p className="feedback-survey__success" role="status">Thank you. Your feedback was sent to {view.departmentName}.</p>
            {fu?.available && fu.status === "none" ? (
              <>
                <p>Would you answer two or three quick follow-up questions? It&apos;s optional, and you can stop at any time.</p>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button type="button" className="feedback-survey__primary" disabled={busy} onClick={() => followUp()}>{busy ? "One moment…" : "Yes, ask me"}</button>
                </div>
              </>
            ) : null}
            {fu?.turns?.length ? (
              <ChatBubbles label="Follow-up questions"
                messages={fu.turns.map((t) => ({ mine: t.by === "resident", text: t.text }))} />
            ) : null}
            {fu?.status === "active" ? (
              <form onSubmit={(e) => { e.preventDefault(); if (reply.trim()) followUp(reply); }} style={{ display: "grid", gap: 8 }}>
                <label>
                  <span className="feedback-survey__muted">Your answer</span>
                  <textarea rows={3} maxLength={1000} value={reply} onChange={(e) => setReply(e.target.value)} disabled={busy} />
                </label>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button type="submit" className="feedback-survey__primary" disabled={busy || !reply.trim()}>{busy ? "Sending…" : "Send"}</button>
                  <button type="button" className="feedback-survey__secondary" disabled={busy} onClick={() => followUp("", true)}>No thanks, I&apos;m done</button>
                </div>
              </form>
            ) : null}
            <button type="button" className="feedback-survey__link" onClick={() => setShowStop(true)}>Don&apos;t contact me again</button>
          </section>
        ) : null}
      </div>
    </main>
  );
}
