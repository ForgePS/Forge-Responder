import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Loader2, MessageSquare, RotateCcw, Send, X } from "lucide-react";
import { useAuth } from "../../context/AuthContext.jsx";
import { useTenant } from "../../context/TenantContext.jsx";
import DictationButton, { joinDictation } from "../voice/DictationButton.jsx";
import { callableErrorMessage, newRequestId } from "../../lib/parity/callable.js";
import { agentField, applyChange, describeCurrent, validateChange } from "../../lib/reportAgents/fieldCatalog.js";
import { decideProposals, resetConversation, sendToAgent, watchConversation } from "../../lib/reportAgents/client.js";
import "../../styles/reportAgents.css";

/** Whether the member may use the report assistant here (the server checks again). */
export function useReportAgentAccess() {
  const { permissions, isCreator } = useAuth();
  const { isModuleEnabled } = useTenant();
  return isModuleEnabled("aiAgents") && (isCreator || permissions?.useAiAgents === true);
}

// The report as the assistant needs it: no attachments, no crew list.
function agentDraft(report) {
  const { attachments: _a, ...rest } = report || {};
  const { attachments: _wa, personnel: _p, crew: _c, ...workspace } = rest.workspace || {};
  return { ...rest, workspace };
}

const STATUS_LABELS = { accepted: "Accepted", rejected: "Rejected", superseded: "Replaced by a newer proposal" };

/**
 * The report assistant, beside the NERIS editor. The member asks questions or asks it to
 * fill the report in; it answers or proposes changes, each checked against the NERIS value
 * sets. Nothing reaches the report until the member accepts the change here.
 */
export default function ReportAgentPanel({ report, editable, online = true, startRequest = null, onApply, onClose }) {
  const { user } = useAuth();
  const { departmentId } = useTenant();
  const uid = user?.uid || "";
  const reportId = report?.id || "";
  const [conversation, setConversation] = useState(null);
  const [watchKey, setWatchKey] = useState(0);
  const [input, setInput] = useState("");
  const [interim, setInterim] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [problems, setProblems] = useState({});
  const retryRef = useRef(null);
  const startedRef = useRef("");
  const endRef = useRef(null);

  // The conversation document exists after the first message; the watch restarts after each
  // call, because reading a conversation that doesn't exist yet is refused.
  useEffect(() => {
    if (!departmentId || !reportId || !uid) return undefined;
    return watchConversation(departmentId, reportId, uid, setConversation, () => setConversation(null));
  }, [departmentId, reportId, uid, watchKey]);

  const messages = useMemo(() => conversation?.messages || [], [conversation]);
  const proposals = useMemo(() => conversation?.proposals || [], [conversation]);
  const pending = proposals.filter((p) => p.status === "pending");
  const byId = useMemo(() => Object.fromEntries(proposals.map((p) => [p.id, p])), [proposals]);

  useEffect(() => { endRef.current?.scrollIntoView?.({ block: "end" }); }, [messages.length, busy]);

  async function send(text, dispatchAudioId = "") {
    const message = String(text || "").trim();
    if ((!message && !dispatchAudioId) || busy) return;
    // Retrying the same message re-sends the same request id, so it is answered once.
    const same = retryRef.current && retryRef.current.message === message && retryRef.current.dispatchAudioId === dispatchAudioId;
    const requestId = same ? retryRef.current.requestId : newRequestId();
    retryRef.current = { message, dispatchAudioId, requestId };
    setBusy("send");
    setError("");
    try {
      await sendToAgent(departmentId, { reportId, report: agentDraft(report), message, requestId, dispatchAudioId });
      retryRef.current = null;
      setInput("");
    } catch (e) {
      setError(callableErrorMessage(e, "The assistant didn't answer. Try again."));
    } finally {
      setBusy("");
      setWatchKey((k) => k + 1);
    }
  }

  // Opened from a dispatch recording: the first turn reads the recording.
  useEffect(() => {
    const id = startRequest?.dispatchAudioId;
    if (!id || !online || startedRef.current === `${reportId}:${id}`) return;
    startedRef.current = `${reportId}:${id}`;
    send("", id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startRequest?.dispatchAudioId, reportId, online]);

  async function decide(list, decision) {
    if (!list.length || busy) return;
    setError("");
    if (decision === "rejected") {
      setBusy("decide");
      try {
        await decideProposals(departmentId, { reportId, proposalIds: list.map((p) => p.id), decision });
      } catch (e) {
        setError(callableErrorMessage(e));
      } finally {
        setBusy("");
        setWatchKey((k) => k + 1);
      }
      return;
    }
    // Check every change against the report as it is now, in order, before touching it.
    let working = report;
    const good = [];
    const bad = {};
    for (const p of list) {
      const checked = validateChange({ field: p.field, op: p.op, value: p.value }, working);
      if (!checked.ok) { bad[p.id] = checked.error; continue; }
      good.push({ proposal: p, change: checked.change });
      working = applyChange(working, checked.change, { model: p.model });
    }
    setProblems((current) => ({ ...current, ...bad }));
    if (!good.length) return;
    setBusy("decide");
    try {
      await decideProposals(departmentId, { reportId, proposalIds: good.map((g) => g.proposal.id), decision: "accepted" });
      onApply(good.map((g) => ({ change: g.change, model: g.proposal.model })));
    } catch (e) {
      setError(callableErrorMessage(e));
    } finally {
      setBusy("");
      setWatchKey((k) => k + 1);
    }
  }

  async function reset() {
    if (busy || !window.confirm("Clear this conversation? Proposals you haven't accepted are dropped.")) return;
    setBusy("reset");
    try {
      await resetConversation(departmentId, reportId);
      setProblems({});
    } catch (e) {
      setError(callableErrorMessage(e));
    } finally {
      setBusy("");
      setWatchKey((k) => k + 1);
    }
  }

  function proposalCard(p) {
    const field = agentField(p.field);
    const now = describeCurrent(report, field, p);
    const open = p.status === "pending";
    return (
      <li key={p.id} className={`ra-proposal ra-proposal-${p.status}`}>
        <div className="ra-proposal-head">
          <strong>{p.label || field?.label || p.field}</strong>
          {!open ? <span className="ra-proposal-status">{STATUS_LABELS[p.status] || p.status}</span> : null}
        </div>
        <div className="ra-proposal-change">
          {p.op === "add" ? <span className="ra-proposal-op">Add</span> : null}
          <span className="ra-proposal-new">{p.display || String(p.value ?? "")}</span>
          {open && now ? <small>Now: {now}</small> : null}
        </div>
        {p.reason ? <p className="ra-proposal-reason">{p.reason}</p> : null}
        {problems[p.id] && open ? <p className="ra-proposal-problem" role="alert">{problems[p.id]}</p> : null}
        {open ? (
          <div className="ra-proposal-actions">
            <button type="button" className="nr-btn nr-btn-soft" disabled={!editable || !online || Boolean(busy)} onClick={() => decide([p], "accepted")}><Check size={14} /> Accept</button>
            <button type="button" className="nr-btn nr-btn-ghost" disabled={!online || Boolean(busy)} onClick={() => decide([p], "rejected")}><X size={14} /> Reject</button>
          </div>
        ) : null}
      </li>
    );
  }

  return (
    <aside className="ra-panel" aria-label="Report assistant">
      <header className="ra-panel-head">
        <div>
          <h2><MessageSquare size={17} /> Report assistant</h2>
          <p>Ask about this report or the NERIS rules, or ask it to fill fields in. You accept each change before it goes on the report.</p>
        </div>
        <div className="ra-panel-tools">
          {messages.length ? <button type="button" className="nr-icon-btn" title="Clear the conversation" aria-label="Clear the conversation" disabled={Boolean(busy) || !online} onClick={reset}><RotateCcw size={15} /></button> : null}
          <button type="button" className="nr-icon-btn" title="Close" aria-label="Close the report assistant" onClick={onClose}><X size={16} /></button>
        </div>
      </header>

      {!editable ? <p className="ra-note">This report can't be edited, so changes can't be accepted. You can still ask questions.</p> : null}
      {!online ? <p className="ra-note">You're offline. The assistant needs a connection.</p> : null}

      <div className="ra-thread">
        {!messages.length && !busy ? (
          <div className="ra-empty">
            <p>Try:</p>
            <ul>
              {["What's still missing for NERIS?", "Fill in the times from the narrative", "Which incident type fits a cooking fire that was out on arrival?"].map((s) => (
                <li key={s}><button type="button" className="ra-suggestion" disabled={!online} onClick={() => send(s)}>{s}</button></li>
              ))}
            </ul>
          </div>
        ) : null}
        {messages.map((m) => (
          <div key={m.id} className={`ra-message ra-message-${m.role}`}>
            <div className="ra-bubble">{m.text || (m.dispatchAudioId ? "Start this report from the dispatch recording." : "")}</div>
            {m.role === "assistant" && (m.proposalIds || []).length ? (
              <ul className="ra-proposals">
                {m.proposalIds.map((id) => byId[id]).filter(Boolean).map(proposalCard)}
              </ul>
            ) : null}
          </div>
        ))}
        {busy === "send" ? <div className="ra-message ra-message-assistant"><div className="ra-bubble ra-thinking"><Loader2 size={14} className="ra-spin" /> Working on it…</div></div> : null}
        <div ref={endRef} />
      </div>

      {error ? <p className="checklist-missing-alert ra-error" role="alert">{error}</p> : null}

      {pending.length > 1 ? (
        <div className="ra-bulk">
          <span>{pending.length} changes waiting</span>
          <button type="button" className="nr-btn nr-btn-soft" disabled={!editable || !online || Boolean(busy)} onClick={() => decide(pending, "accepted")}>Accept all</button>
          <button type="button" className="nr-btn nr-btn-ghost" disabled={!online || Boolean(busy)} onClick={() => decide(pending, "rejected")}>Reject all</button>
        </div>
      ) : null}

      <form className="ra-compose" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <textarea
          rows={3}
          value={interim ? joinDictation(input, interim) : input}
          placeholder="Ask a question or say what to fill in"
          disabled={!online || busy === "send"}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }}
        />
        <div className="ra-compose-actions">
          <DictationButton disabled={!online || busy === "send"} onText={(chunk) => setInput((v) => joinDictation(v, chunk))} onInterim={setInterim} />
          <button type="submit" className="nr-btn nr-btn-primary" disabled={!online || Boolean(busy) || !input.trim()}><Send size={14} /> Send</button>
        </div>
        <small className="ra-privacy">Crew names aren't sent. Names, phone numbers and other personal details in free text are removed before the assistant reads it.</small>
      </form>
    </aside>
  );
}
