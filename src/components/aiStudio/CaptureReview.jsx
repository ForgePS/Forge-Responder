import { useEffect, useMemo, useState } from "react";
import { Plus, RotateCcw, Trash2 } from "lucide-react";
import { CAPTURE_FORMS, blankFields, blankRow } from "../../lib/aiStudio/captureForms.js";
import { DOC_TYPE_LABELS, FILE_TARGET_TEXT, filingProblems, matchAttendees } from "../../lib/aiStudio/captureFiling.js";
import { captureFileUrl } from "../../lib/aiStudio/api.js";

function FieldInput({ field, value, onChange }) {
  const common = { value: value ?? "", onChange: (e) => onChange(e.target.value), "aria-label": field.label };
  if (field.type === "textarea") return <textarea rows={3} {...common} />;
  if (field.type === "select") {
    return (
      <select {...common}>
        <option value="">—</option>
        {field.options.filter(Boolean).map((o) => <option key={o} value={o}>{field.optionLabels?.[o] || o}</option>)}
      </select>
    );
  }
  // Dates and times stay text inputs: what the AI read may not be a valid date yet, and the reviewer must see it.
  const placeholder = field.type === "date" ? "YYYY-MM-DD" : field.type === "time" ? "HH:MM" : "";
  return <input inputMode={field.type === "number" ? "decimal" : undefined} placeholder={placeholder} {...common} />;
}

function ListEditor({ list, rows, onChange }) {
  if (list.strings) {
    return (
      <label className="rms-field wide"><span>{list.label} (one per line)</span>
        <textarea rows={2} value={(rows || []).join("\n")} onChange={(e) => onChange(e.target.value.split("\n"))} />
      </label>
    );
  }
  const set = (i, patch) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="wide">
      <div className="ais-row"><strong>{list.label}</strong><span className="ais-muted ais-small">({rows.length})</span><span className="ais-spacer" />
        <button type="button" className="secondary-button" onClick={() => onChange([...rows, blankRow(list)])}><Plus size={14} /> Add row</button>
      </div>
      <div className="data-table-wrap">
        <table>
          <thead><tr>{list.columns.map((c) => <th key={c.key}>{c.label}</th>)}<th aria-label="Remove" /></tr></thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                {list.columns.map((c) => (
                  <td key={c.key}>
                    {c.type === "checkbox"
                      ? <input type="checkbox" checked={Boolean(row[c.key])} onChange={(e) => set(i, { [c.key]: e.target.checked })} aria-label={`${c.label}, row ${i + 1}`} />
                      : c.type === "select"
                        ? <select value={row[c.key] || ""} onChange={(e) => set(i, { [c.key]: e.target.value })} aria-label={`${c.label}, row ${i + 1}`}>{c.options.map((o) => <option key={o} value={o}>{o || "—"}</option>)}</select>
                        : <input className="ais-table-input" value={row[c.key] ?? ""} onChange={(e) => set(i, { [c.key]: e.target.value })} aria-label={`${c.label}, row ${i + 1}`} />}
                  </td>
                ))}
                <td><button type="button" className="secondary-button" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label={`Remove row ${i + 1}`}><Trash2 size={14} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SourceView({ capture }) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    let active = true;
    let made = "";
    setUrl("");
    setFailed(false);
    captureFileUrl(capture.storagePath).then((u) => { made = u; if (active) setUrl(u); else URL.revokeObjectURL(u); }).catch(() => active && setFailed(true));
    return () => { active = false; if (made) URL.revokeObjectURL(made); };
  }, [capture.storagePath]);
  return (
    <div>
      <div className="ais-row" style={{ marginBottom: 6 }}>
        <strong>Original</strong><span className="ais-muted ais-small">{capture.fileName}</span><span className="ais-spacer" />
        {capture.contentType !== "application/pdf" ? (
          <label className="ais-small ais-muted">Zoom <input type="range" min="1" max="3" step="0.25" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} /></label>
        ) : null}
      </div>
      <div className="ais-source">
        {failed ? <p className="ais-muted" style={{ padding: 12 }}>The original couldn&apos;t be loaded.</p>
          : !url ? <p className="ais-muted" style={{ padding: 12 }}>Loading…</p>
            : capture.contentType === "application/pdf" ? <iframe title="Original document" src={url} />
              : <img src={url} alt="The captured document" style={{ width: `${zoom * 100}%` }} />}
      </div>
    </div>
  );
}

/**
 * The review screen: the original beside the fields Claude read. The reviewer fixes the
 * fields and files it, which creates the record through the target module's own writer.
 */
export default function CaptureReview({ capture, personnel = [], busy, onSave, onReread, onFile, onDiscard }) {
  const [docType, setDocType] = useState(capture.docType || "other");
  const [fields, setFields] = useState(() => capture.fields || blankFields(capture.docType || "other"));
  const [matches, setMatches] = useState([]);
  const [certPersonId, setCertPersonId] = useState("");
  const form = CAPTURE_FORMS[docType] || CAPTURE_FORMS.other;
  const roster = useMemo(() => (personnel || []).filter((p) => p && !p.deletedAt && (p.name || p.lastName)).sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))), [personnel]);
  const typeChanged = docType !== capture.docType;
  const filed = capture.status === "filed";

  useEffect(() => {
    setDocType(capture.docType || "other");
    setFields(capture.fields || blankFields(capture.docType || "other"));
  }, [capture.id, capture.extractedAt]);

  useEffect(() => {
    if (docType === "training_signin") setMatches(matchAttendees(fields.attendees || [], roster));
  }, [docType, fields.attendees, roster]);

  useEffect(() => {
    if (docType !== "certification_card") return;
    const hit = matchAttendees([{ name: fields.holderName }], roster)[0]?.person;
    setCertPersonId(hit ? String(hit.id) : "");
  }, [docType, fields.holderName, roster]);

  const set = (key, value) => setFields((f) => ({ ...f, [key]: value }));
  const problems = filingProblems(docType, fields);
  const cleanForSave = () => ({
    ...fields,
    ...(Array.isArray(fields.instructors) ? { instructors: fields.instructors.map((s) => s.trim()).filter(Boolean) } : {}),
  });

  function file() {
    const extra = docType === "training_signin" ? { matches }
      : docType === "certification_card" ? (() => {
        const person = roster.find((p) => String(p.id) === certPersonId);
        return { personName: person ? person.name : fields.holderName, personnelId: person ? String(person.id) : "" };
      })() : {};
    onFile(docType, cleanForSave(), extra);
  }

  return (
    <div className="ais-review">
      <SourceView capture={capture} />
      <div>
        <div className="ais-row">
          <label className="rms-field" style={{ minWidth: 240 }}>
            <span>What it is</span>
            <select value={docType} disabled={filed} onChange={(e) => { setDocType(e.target.value); if (e.target.value !== capture.docType) setFields(blankFields(e.target.value)); else setFields(capture.fields || blankFields(e.target.value)); }}>
              {Object.entries(DOC_TYPE_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </label>
          {typeChanged && !filed ? <button type="button" className="secondary-button" disabled={busy} onClick={() => onReread(docType)}><RotateCcw size={14} /> Read again as {DOC_TYPE_LABELS[docType].toLowerCase()}</button> : null}
        </div>
        {capture.classification?.reason && !typeChanged ? <p className="ais-muted ais-small">AI: {capture.classification.reason} ({capture.classification.confidence} confidence)</p> : null}
        {capture.warnings?.length && !typeChanged ? (
          <div className="ais-warning" role="note"><strong>Check these:</strong><ul style={{ margin: "4px 0 0 18px" }}>{capture.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>
        ) : null}
        <p className="ais-muted ais-small">Every field was read by AI{capture.model ? ` (${capture.model})` : ""}. Compare each one with the original before filing.</p>
        <fieldset disabled={filed} style={{ border: 0, padding: 0, margin: 0 }}>
          <div className="ais-form-grid upload-form">
            {form.fields.map((f) => (
              <label key={f.key} className={`rms-field${f.wide ? " wide" : ""}`}>
                <span>{f.label}</span>
                <FieldInput field={f} value={fields[f.key]} onChange={(v) => set(f.key, v)} />
              </label>
            ))}
            {form.lists.map((l) => <ListEditor key={l.key} list={l} rows={fields[l.key] || []} onChange={(rows) => set(l.key, rows)} />)}
          </div>
          {docType === "training_signin" && matches.length ? (
            <div className="ais-note" style={{ marginTop: 12 }}>
              <strong>Who gets credit</strong>
              <p className="ais-muted ais-small">Signed lines are marked present; the officer confirms attendance in Training before submitting. Names not on the roster are added as outside attendees.</p>
              <div className="data-table-wrap"><table><thead><tr><th>On the sheet</th><th>Roster member</th></tr></thead><tbody>
                {matches.map((m, i) => (
                  <tr key={i}>
                    <td>{m.attendee.name}{m.attendee.idNumber ? ` (${m.attendee.idNumber})` : ""}{m.attendee.signed ? "" : " · not signed"}</td>
                    <td>
                      <select value={m.person ? String(m.person.id) : ""} aria-label={`Roster member for ${m.attendee.name}`}
                        onChange={(e) => setMatches(matches.map((x, j) => (j === i ? { ...x, person: roster.find((p) => String(p.id) === e.target.value) || null } : x)))}>
                        <option value="">Not on the roster (outside attendee)</option>
                        {roster.map((p) => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody></table></div>
            </div>
          ) : null}
          {docType === "certification_card" ? (
            <label className="rms-field" style={{ marginTop: 12 }}>
              <span>Roster member</span>
              <select value={certPersonId} onChange={(e) => setCertPersonId(e.target.value)}>
                <option value="">Use the name as printed</option>
                {roster.map((p) => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
              </select>
            </label>
          ) : null}
        </fieldset>
        {filed ? (
          <div className="df-success" role="status" style={{ marginTop: 12 }}>
            Filed {new Date(capture.filed?.at).toLocaleString()} by {capture.filed?.byName}
            {capture.filed?.kind === "note" ? " as a captured document." : ` as ${capture.filed?.kind} record ${capture.filed?.recordId}.`}
          </div>
        ) : (
          <>
            <p className="ais-note ais-small" style={{ marginTop: 12 }}><strong>Filing:</strong> {FILE_TARGET_TEXT[docType]}</p>
            {problems.length ? <p className="ais-small ais-worse">{problems.join(" ")}</p> : null}
            <div className="ais-row end" style={{ marginTop: 8 }}>
              <button type="button" className="secondary-button" disabled={busy} onClick={onDiscard}><Trash2 size={14} /> Discard</button>
              <button type="button" className="secondary-button" disabled={busy || typeChanged} onClick={() => onSave(docType, cleanForSave())}>Save changes</button>
              <button type="button" className="primary-button" disabled={busy || typeChanged || problems.length > 0} onClick={file}>{busy ? "Working…" : "File it"}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
