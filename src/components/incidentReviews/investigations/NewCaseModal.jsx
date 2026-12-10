import { useEffect, useState } from "react";
import { Modal } from "../../shell/ui.jsx";
import { ErrorNote, MemberChecklist, TextField, useAction } from "../common.jsx";
import { investigationCall, newRequestId } from "../../../lib/incidentReviews/service.js";
import { formatDate } from "../../../lib/incidentReviews/display.js";

/**
 * Open a case: from a NERIS report (its fire facts are copied; nothing goes back to the
 * report) or on its own. The request id is made once per dialog so a retry can't open two.
 */
export default function NewCaseModal({ departmentId, members, currentUid, onClose, onOpened }) {
  const [requestId] = useState(newRequestId);
  const [reports, setReports] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState({ nerisReportId: "", title: "", incidentDate: "", address: "", investigatorUids: currentUid ? [currentUid] : [], leadUid: currentUid || "" });
  const [showAll, setShowAll] = useState(false);
  const { error, saving, run } = useAction((message, result) => onOpened(result));
  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    let live = true;
    investigationCall(departmentId, "sources")
      .then((r) => { if (live) setReports(r.reports || []); })
      .catch(() => { if (live) { setReports([]); setLoadError("Couldn't load NERIS reports. You can still open a case without one."); } });
    return () => { live = false; };
  }, [departmentId]);

  const list = (reports || []).filter((r) => showAll || r.fire);
  const chosen = (reports || []).find((r) => r.id === form.nerisReportId);

  return (
    <Modal title="Open a fire investigation" onClose={onClose}>
      <form className="ir-form" onSubmit={(e) => {
        e.preventDefault();
        run(() => investigationCall(departmentId, "openCase", { requestId, ...form }));
      }}>
        <ErrorNote error={error || loadError} />
        <label className="config-field">
          <span>NERIS report</span>
          <select value={form.nerisReportId} onChange={(e) => set("nerisReportId")(e.target.value)} disabled={reports === null}>
            <option value="">{reports === null ? "Loading reports…" : "No report (enter the details below)"}</option>
            {list.map((r) => <option key={r.id} value={r.id}>{[r.reportNumber, formatDate(r.incidentDate), r.incidentType, r.address].filter(Boolean).join(" · ")}</option>)}
          </select>
          <label className="ir-check ir-small"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show reports that aren't fires</label>
          {chosen ? <small className="ir-muted">The report's cause, room and floor of origin are copied into the case as a starting point. Nothing is written back to the report.</small> : null}
        </label>
        <div className="ir-grid">
          <TextField label="Case title" value={form.title} onChange={set("title")} required={!form.nerisReportId} maxLength={200} className="ir-span-2"
            placeholder={chosen ? `${chosen.incidentType || "Fire"} at ${chosen.address || "the address"}` : "e.g. Vehicle fire, 200 Oak St"} />
          {!form.nerisReportId ? (
            <>
              <TextField label="Incident date" type="date" value={form.incidentDate} onChange={set("incidentDate")} />
              <TextField label="Address" value={form.address} onChange={set("address")} maxLength={200} />
            </>
          ) : null}
        </div>
        <MemberChecklist legend="Investigators *" members={members} selected={form.investigatorUids} onChange={set("investigatorUids")} />
        {form.investigatorUids.length > 1 ? (
          <label className="config-field">
            <span>Lead investigator</span>
            <select value={form.leadUid} onChange={(e) => set("leadUid")(e.target.value)}>
              {form.investigatorUids.map((uid) => <option key={uid} value={uid}>{members.find((m) => m.uid === uid)?.name || uid}</option>)}
            </select>
          </label>
        ) : null}
        <div className="df-actions">
          <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving || !form.investigatorUids.length || (!form.nerisReportId && !form.title.trim())}>
            {saving ? "Opening…" : "Open case"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
