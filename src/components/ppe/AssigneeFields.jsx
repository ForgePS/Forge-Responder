import { useMemo } from "react";

export const EMPTY_ASSIGNEE = Object.freeze({ kind: "", personId: "", stationName: "" });

export function personLabel(person = {}) {
  return person.name || [person.firstName, person.lastName].filter(Boolean).join(" ") || person.id;
}

/** Choose who has gear: a member (from Personnel), a station's pool, or nobody. */
export default function AssigneeFields({ value, onChange, personnel = [], stations = [] }) {
  const people = useMemo(
    () => personnel.filter((p) => p?.id && p.status !== "inactive").map((p) => ({ id: String(p.id), label: personLabel(p) }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    [personnel],
  );
  const set = (patch) => onChange({ ...EMPTY_ASSIGNEE, ...value, ...patch });
  return (
    <div className="ems-form-grid">
      <fieldset className="ems-radio-row ems-span-2">
        <legend>Assign to</legend>
        <label><input type="radio" checked={value.kind === "member"} onChange={() => set({ kind: "member", stationName: "" })} /> A member</label>
        <label><input type="radio" checked={value.kind === "pool"} onChange={() => set({ kind: "pool", personId: "" })} /> A station pool</label>
        <label><input type="radio" checked={!value.kind} onChange={() => set({ kind: "", personId: "", stationName: "" })} /> Nobody yet</label>
      </fieldset>
      {value.kind === "member" ? (
        <label className="config-field ems-span-2">
          <span>Member *</span>
          <select value={value.personId} onChange={(e) => set({ personId: e.target.value })} required>
            <option value="">Choose a member</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          {!people.length ? <small className="occupancy-muted">No one is in Personnel yet.</small> : null}
        </label>
      ) : null}
      {value.kind === "pool" ? (
        <label className="config-field ems-span-2">
          <span>Station *</span>
          <input list="ppe-stations" value={value.stationName} onChange={(e) => set({ stationName: e.target.value })} maxLength={120} required />
          <datalist id="ppe-stations">{stations.map((s) => <option key={s} value={s} />)}</datalist>
        </label>
      ) : null}
    </div>
  );
}
