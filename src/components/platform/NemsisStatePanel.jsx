import { useCallback, useEffect, useState } from "react";
import { nemsisStateAdmin, readFileText } from "../../lib/nemsisStateService.js";

/**
 * FORGE staff: state NEMSIS profiles (the state's Schematron, StateDataSet and web service addresses) and each
 * department's state connection. Departments can't change these (state plan decision D8).
 */
export default function NemsisStatePanel({ departments = [] }) {
  const [states, setStates] = useState([]);
  const [connections, setConnections] = useState([]);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([nemsisStateAdmin("listProfiles"), nemsisStateAdmin("listConnections")]);
      setStates(p.states || []);
      setConnections(c.connections || []);
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  async function run(label, fn, done) {
    setBusy(label);
    setMessage("");
    setError("");
    try {
      await fn();
      if (done) setMessage(done);
      await refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }

  const departmentName = (id) => {
    const d = departments.find((item) => item.id === id);
    return d ? (d.shortName || d.name || id) : id;
  };

  return (
    <div className="nemsis-state-panel">
      <p className="auth-help">
        Load each state's NEMSIS package here, then connect departments that report to that state. Point departments at
        the state's onboarding (test) address until the state approves production. Credentials are kept in Secret
        Manager and never shown again.
      </p>
      {message && <div className="success-banner" role="status">{message}</div>}
      {error && <p className="auth-error" role="alert">{error}</p>}

      <h3>State profiles</h3>
      <ProfileList states={states} busy={busy} onActivate={(stateCode, versionId) => run("activate", () => nemsisStateAdmin("activateProfile", { stateCode, versionId }), "Profile version turned on.")} />
      <ProfileForm busy={busy === "profile"} onSave={(profile) => run("profile", () => nemsisStateAdmin("saveProfile", { profile }), "Profile version saved. Turn it on when it's ready.")} />

      <h3>Department connections</h3>
      <ConnectionList
        connections={connections}
        departmentName={departmentName}
        busy={busy}
        onAction={(departmentId, action, extra = {}, done = "") => run(`${action}:${departmentId}`, () => nemsisStateAdmin(action, { departmentId, ...extra }), done)}
      />
      <ConnectionForm
        states={states.filter((s) => s.activeVersionId)}
        departments={departments}
        busy={busy === "connection"}
        onSave={(departmentId, connection) => run("connection", () => nemsisStateAdmin("saveConnection", { departmentId, connection }), "Connection saved and tested.")}
      />
    </div>
  );
}

function ProfileList({ states, busy, onActivate }) {
  if (!states.length) return <p className="auth-help">No state profiles yet.</p>;
  return (
    <div className="nemsis-state-list">
      {states.map((state) => (
        <div key={state.stateCode} className="nemsis-state-card">
          <strong>{state.name || "State"} ({state.stateCode})</strong>
          <ul>
            {(state.versions || []).map((v) => {
              const active = v.versionId === state.activeVersionId;
              const sds = v.stateDataSet?.summary;
              return (
                <li key={v.versionId}>
                  <span className={`nr-status ${active ? "nr-status-done" : "nr-status-draft"}`}>{active ? "Active" : "Inactive"}</span>{" "}
                  {v.label || v.versionId} · NEMSIS {v.schemaVersion} · {v.deadlineDays}-day deadline ·{" "}
                  {(v.schematron || []).length} Schematron file{(v.schematron || []).length === 1 ? "" : "s"}
                  {sds ? ` · StateDataSet: ${sds.requiredElementCount} required elements, ${sds.emsCustomElementCount + sds.demCustomElementCount} custom elements, ${sds.agencyCount} agencies, ${sds.facilityCount} facilities` : " · no StateDataSet"}
                  <div className="auth-help">Onboarding: {v.endpoints?.onboarding || "—"} · Production: {v.endpoints?.production || "—"}</div>
                  {!active && (
                    <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => onActivate(state.stateCode, v.versionId)}>Turn on this version</button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

const EMPTY_PROFILE = { stateCode: "", name: "", label: "", schemaVersion: "3.5.1", deadlineDays: 14, onboarding: "", production: "", notes: "" };

function ProfileForm({ busy, onSave }) {
  const [form, setForm] = useState(EMPTY_PROFILE);
  const [schematronFiles, setSchematronFiles] = useState([]);
  const [stateDataSetFile, setStateDataSetFile] = useState(null);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(event) {
    event.preventDefault();
    const schematron = await Promise.all(schematronFiles.map(async (file) => ({ fileName: file.name, text: await readFileText(file) })));
    const stateDataSet = stateDataSetFile ? { fileName: stateDataSetFile.name, text: await readFileText(stateDataSetFile) } : null;
    await onSave({
      stateCode: form.stateCode,
      name: form.name,
      label: form.label,
      schemaVersion: form.schemaVersion,
      deadlineDays: Number(form.deadlineDays),
      endpoints: { onboarding: form.onboarding, production: form.production },
      notes: form.notes,
      schematron,
      stateDataSet,
    });
  }

  return (
    <details className="nemsis-state-form">
      <summary>Load a new profile version</summary>
      <form className="auth-form" onSubmit={submit} style={{ maxWidth: 560 }}>
        <label><span>State code (two digits)</span><input value={form.stateCode} onChange={set("stateCode")} placeholder="28" required pattern="\d{2}" /></label>
        <label><span>State name</span><input value={form.name} onChange={set("name")} placeholder="Mississippi" /></label>
        <label><span>Version label</span><input value={form.label} onChange={set("label")} placeholder="2027 state package" /></label>
        <label>
          <span>NEMSIS version</span>
          <select value={form.schemaVersion} onChange={set("schemaVersion")}><option value="3.5.1">3.5.1</option><option value="3.5.0">3.5.0</option></select>
        </label>
        <label><span>Days allowed to submit a run</span><input type="number" min="1" max="365" value={form.deadlineDays} onChange={set("deadlineDays")} /></label>
        <label><span>Onboarding (test) web service address</span><input type="url" value={form.onboarding} onChange={set("onboarding")} placeholder="https://" /></label>
        <label><span>Production web service address (after the state approves)</span><input type="url" value={form.production} onChange={set("production")} placeholder="https://" /></label>
        <label><span>State Schematron files</span><input type="file" multiple accept=".sch,.xml" onChange={(e) => setSchematronFiles([...e.target.files])} /></label>
        <label><span>StateDataSet file</span><input type="file" accept=".xml" onChange={(e) => setStateDataSetFile(e.target.files[0] || null)} /></label>
        <label><span>Notes</span><textarea value={form.notes} onChange={set("notes")} rows={2} /></label>
        <button className="primary-button" type="submit" disabled={busy}>{busy ? "Checking files…" : "Save profile version"}</button>
      </form>
    </details>
  );
}

const STATUS_WORDS = {
  not_set_up: "Not set up",
  unchecked: "Not tested",
  connected: "Connected",
  bad_credentials: "Credentials rejected",
  error: "Couldn't connect",
};

function ConnectionList({ connections, departmentName, busy, onAction }) {
  if (!connections.length) return <p className="auth-help">No departments are connected to a state yet.</p>;
  return (
    <div className="nemsis-state-list">
      {connections.map((c) => (
        <div key={c.departmentId} className="nemsis-state-card">
          <strong>{departmentName(c.departmentId)}</strong>{" "}
          <span className={`nr-status ${c.status === "connected" ? "nr-status-done" : "nr-status-review"}`}>{STATUS_WORDS[c.status] || c.status}</span>{" "}
          <span className={`nr-status ${c.operational ? "nr-status-done" : "nr-status-draft"}`}>{c.operational ? "Sending on" : c.queuePaused ? "Paused" : "Sending off"}</span>
          <div className="auth-help">
            {c.stateName || "State"} ({c.stateCode}) · {c.environment === "production" ? "Production" : "Onboarding (test)"} · organization {c.organization} · user {c.usernameHint}
            {c.limitKb ? ` · limit ${c.limitKb} KB` : ""}{c.lastCheckedAt ? ` · tested ${new Date(c.lastCheckedAt).toLocaleString()}` : ""}
          </div>
          {c.statusMessage && <div className="auth-help">{c.statusMessage}</div>}
          {c.pausedReason && <div className="auth-error">{c.pausedReason}</div>}
          {c.alert?.message && <div className="auth-error">{c.alert.message}</div>}
          {c.dem && <div className="auth-help">Agency DEMDataSet: {c.dem.status}{c.dem.lastStatusCode !== null && c.dem.lastStatusCode !== undefined ? ` (state code ${c.dem.lastStatusCode})` : ""}</div>}
          <div className="nemsis-state-actions">
            <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => onAction(c.departmentId, "testConnection", {}, "Connection tested.")}>Test</button>
            <button type="button" className="secondary-button" disabled={Boolean(busy)}
              onClick={() => {
                const on = !c.operational;
                if (on && !window.confirm(`Turn on sending for ${departmentName(c.departmentId)}? Posted reports will go to the state's ${c.environment === "production" ? "production" : "onboarding (test)"} system.`)) return;
                onAction(c.departmentId, "setOperational", { operational: on }, on ? "Sending turned on." : "Sending turned off.");
              }}>{c.operational ? "Turn sending off" : "Turn sending on"}</button>
            <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => onAction(c.departmentId, "queueDem", {}, "Agency DEMDataSet queued.")}>Send agency DEM</button>
            <button type="button" className="secondary-button" disabled={Boolean(busy)}
              onClick={() => window.confirm(`Remove ${departmentName(c.departmentId)}'s state connection and delete its stored credentials? Report submission history is kept.`)
                && onAction(c.departmentId, "removeConnection", {}, "Connection removed.")}>Remove</button>
          </div>
        </div>
      ))}
    </div>
  );
}

function ConnectionForm({ states, departments, busy, onSave }) {
  const [form, setForm] = useState({ departmentId: "", stateCode: "", environment: "onboarding", organization: "", username: "", password: "" });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(event) {
    event.preventDefault();
    const { departmentId, ...connection } = form;
    await onSave(departmentId, connection);
    setForm((f) => ({ ...f, password: "" }));
  }

  return (
    <details className="nemsis-state-form">
      <summary>Connect a department, or change its connection</summary>
      {!states.length ? <p className="auth-help">Turn on a state profile first.</p> : (
        <form className="auth-form" onSubmit={submit} style={{ maxWidth: 560 }} autoComplete="off">
          <label>
            <span>Department</span>
            <select value={form.departmentId} onChange={set("departmentId")} required>
              <option value="">Choose…</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.shortName || d.name || d.id}</option>)}
            </select>
          </label>
          <label>
            <span>State</span>
            <select value={form.stateCode} onChange={set("stateCode")} required>
              <option value="">Choose…</option>
              {states.map((s) => <option key={s.stateCode} value={s.stateCode}>{s.name || s.stateCode} ({s.stateCode})</option>)}
            </select>
          </label>
          <label>
            <span>Environment</span>
            <select value={form.environment} onChange={set("environment")}>
              <option value="onboarding">Onboarding (test)</option>
              <option value="production">Production</option>
            </select>
          </label>
          <label><span>Organization (issued by the state)</span><input value={form.organization} onChange={set("organization")} required maxLength={100} /></label>
          <label><span>State user name</span><input value={form.username} onChange={set("username")} maxLength={100} autoComplete="off" /></label>
          <label><span>State password</span><input type="password" value={form.password} onChange={set("password")} maxLength={250} autoComplete="new-password" /></label>
          <p className="auth-help">Leave the user name and password blank to keep the ones already saved.</p>
          <button className="primary-button" type="submit" disabled={busy}>{busy ? "Saving and testing…" : "Save and test"}</button>
        </form>
      )}
    </details>
  );
}
