import { useEffect, useState } from "react";
import { Modal } from "../../shell/ui.jsx";
import { ErrorNote, MemberChecklist, TextField, useAction } from "../common.jsx";
import { newRequestId, reviewCall } from "../../../lib/incidentReviews/service.js";
import { formatDate } from "../../../lib/incidentReviews/display.js";

/** Start an AAR from a NERIS report (facts and unit times are copied) and invite participants. */
export default function StartReviewModal({ departmentId, members, onClose, onStarted }) {
  const [requestId] = useState(newRequestId);
  const [reports, setReports] = useState(null);
  const [form, setForm] = useState({ nerisReportId: "", title: "", incidentDate: "", participantUids: [], inputDueDate: "" });
  const { error, saving, run } = useAction((message, result) => onStarted(result));
  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    let live = true;
    reviewCall(departmentId, "sources").then((r) => { if (live) setReports(r.reports || []); }).catch(() => { if (live) setReports([]); });
    return () => { live = false; };
  }, [departmentId]);

  return (
    <Modal title="Start an after action review" onClose={onClose}>
      <form className="ir-form" onSubmit={(e) => { e.preventDefault(); run(() => reviewCall(departmentId, "start", { requestId, ...form })); }}>
        <ErrorNote error={error} />
        <label className="config-field">
          <span>NERIS report</span>
          <select value={form.nerisReportId} onChange={(e) => set("nerisReportId")(e.target.value)} disabled={reports === null}>
            <option value="">{reports === null ? "Loading reports…" : "No report (training, drill or other event)"}</option>
            {(reports || []).map((r) => <option key={r.id} value={r.id}>{[r.reportNumber, formatDate(r.incidentDate), r.incidentType, r.address].filter(Boolean).join(" · ")}</option>)}
          </select>
          <small className="ir-muted">The report's facts and unit times start the timeline. Nothing is written back to the report.</small>
        </label>
        <div className="ir-grid">
          <TextField label="Title" value={form.title} onChange={set("title")} required={!form.nerisReportId} maxLength={200} className="ir-span-2" placeholder={form.nerisReportId ? "Defaults to the incident type and address" : ""} />
          {!form.nerisReportId ? <TextField label="Date" type="date" value={form.incidentDate} onChange={set("incidentDate")} /> : null}
          <TextField label="Answers due" type="date" value={form.inputDueDate} onChange={set("inputDueDate")} />
        </div>
        <MemberChecklist legend="Participants (they answer the questions on their own)" members={members} selected={form.participantUids} onChange={set("participantUids")} />
        <div className="df-actions">
          <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving || (!form.nerisReportId && !form.title.trim())}>{saving ? "Starting…" : "Start review"}</button>
        </div>
      </form>
    </Modal>
  );
}
