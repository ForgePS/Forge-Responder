/**
 * The department's destinations (settings/emsForm.destinations, src/lib/pcr/destinations.js): the hospitals and
 * facilities offered by name on the Destination section, here and in FORGE FIELD. Admins add, edit, reorder and remove
 * them, and can start from the facilities in the agency's NEMSIS DEM data. Used in Form settings and in the department
 * setup wizard.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Building2, Download, FileUp, Pencil, Plus, Trash2 } from "lucide-react";
import {
  DESTINATION_TYPES,
  DESTINATION_TYPE_ORDER,
  MAX_DESTINATIONS,
  destinationDetail,
  destinationErrors,
  destinationListProblems,
  destinationStateCode,
  destinationsFromDem,
  mergeDestinations,
  newDestinationId,
} from "../../lib/pcr/destinations.js";
import { elementTreeFromDom, importNemsisTree } from "../../lib/nemsis/xmlImport.js";
import { loadDemDestinations } from "../../lib/pcrService.js";
import "../../styles/pcr-destinations.css";

/** US states and territories by name, valued by their ANSI (FIPS) code as NEMSIS stores them. */
const STATE_NAMES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  AS: "American Samoa", GU: "Guam", MP: "Northern Mariana Islands", PR: "Puerto Rico", VI: "U.S. Virgin Islands",
};
const STATE_OPTIONS = Object.entries(STATE_NAMES)
  .map(([usps, label]) => ({ code: destinationStateCode(usps), label }))
  .sort((a, b) => a.label.localeCompare(b.label));

/**
 * list / onChange: the destinations being edited (saved by the parent).
 * departmentId: to offer the agency's DEM facilities. schema: when given, a DEM XML file can be imported too.
 * defaultState: ANSI state code new destinations start with.
 */
export default function PcrDestinationsEditor({ list = [], onChange, departmentId = "", schema = null, defaultState = "" }) {
  const [editing, setEditing] = useState(-1);
  const [demList, setDemList] = useState([]);
  const [note, setNote] = useState("");
  const fileRef = useRef(null);
  const problems = useMemo(() => destinationListProblems(list), [list]);
  const problemAt = useMemo(() => new Map(problems.map((p) => [p.index, p.errors])), [problems]);
  const full = list.length >= MAX_DESTINATIONS;

  useEffect(() => {
    let live = true;
    if (departmentId) loadDemDestinations(departmentId).then((rows) => { if (live) setDemList(rows); }).catch(() => {});
    return () => { live = false; };
  }, [departmentId]);

  const update = (index, patch) => onChange(list.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  const move = (index, by) => {
    const next = [...list];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item);
    onChange(next);
    if (editing === index) setEditing(index + by);
  };
  const remove = (index) => {
    onChange(list.filter((_, i) => i !== index));
    setEditing(-1);
  };
  const add = () => {
    const id = newDestinationId(`destination-${Date.now().toString(36)}`, new Set(list.map((d) => d.id)));
    onChange([...list, { id, name: "", ...(defaultState ? { state: defaultState } : {}) }]);
    setEditing(list.length);
    setNote("");
  };
  const importRows = (rows, source) => {
    if (!rows.length) {
      setNote(`No named facilities were found in ${source}.`);
      return;
    }
    const { list: next, added, skipped } = mergeDestinations(list, rows);
    onChange(next);
    setEditing(-1);
    setNote(`Added ${added} destination${added === 1 ? "" : "s"} from ${source}${skipped ? `; ${skipped} already listed or over the limit` : ""}. Check them, then save.`);
  };
  const importFile = async (file) => {
    if (!file || !schema) return;
    try {
      const xml = new DOMParser().parseFromString(await file.text(), "application/xml");
      if (xml.querySelector("parsererror")) throw new Error("not xml");
      const { dataset, doc } = importNemsisTree(schema, elementTreeFromDom(xml.documentElement));
      if (dataset !== "DEMDataSet") throw new Error("not dem");
      importRows(destinationsFromDem(doc), file.name);
    } catch {
      setNote("That file isn't a NEMSIS 3.5 DEMDataSet XML file.");
    }
  };

  return (
    <section className="nr-section pcr-dest-settings">
      <header>
        <div className="nr-section-title">
          <span className="nr-section-icon"><Building2 size={16} /></span>
          <div>
            <h3>Destinations</h3>
            <p>
              The hospitals and facilities your crews transport to. The Destination section offers them by name, here and
              in FORGE FIELD; picking one fills in the destination's name, code, address and type, which crews can still
              change. Crews can always choose "Other / not listed" and type a destination in.
            </p>
          </div>
        </div>
        <div className="pcr-dest-imports">
          {demList.length ? (
            <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => importRows(demList, "your agency's DEM facilities")}>
              <Download size={14} /> Import {demList.length} DEM facilit{demList.length === 1 ? "y" : "ies"}
            </button>
          ) : null}
          {schema ? (
            <>
              <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => fileRef.current?.click()} title="Import the facilities (dFacility) from a NEMSIS DEMDataSet XML file">
                <FileUp size={14} /> Import a DEM file
              </button>
              <input ref={fileRef} type="file" accept=".xml,application/xml,text/xml" hidden onChange={(e) => { importFile(e.target.files?.[0]); e.target.value = ""; }} />
            </>
          ) : null}
        </div>
      </header>

      {list.length ? (
        <ol className="pcr-dest-list">
          {list.map((d, index) => {
            const errors = problemAt.get(index);
            const name = d.name || "New destination";
            return (
              <li key={d.id || index} className={errors ? "pcr-dest-has-errors" : undefined}>
                <div className="pcr-dest-row">
                  <span className="pcr-dest-n">{index + 1}</span>
                  <button type="button" className="pcr-dest-name" onClick={() => setEditing(editing === index ? -1 : index)} aria-expanded={editing === index}>
                    <strong>{name}</strong>
                    <small className="nr-muted">{errors ? "Needs fixing before you save" : destinationDetail(d) || "No address yet"}</small>
                  </button>
                  <span className="pcr-dest-actions">
                    <button type="button" className="nr-icon-btn" aria-label={`Edit ${name}`} title="Edit" onClick={() => setEditing(editing === index ? -1 : index)}><Pencil size={14} /></button>
                    <button type="button" className="nr-icon-btn" aria-label={`Move ${name} up`} title="Move up" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
                    <button type="button" className="nr-icon-btn" aria-label={`Move ${name} down`} title="Move down" disabled={index === list.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
                    <button type="button" className="nr-icon-btn" aria-label={`Remove ${name}`} title="Remove" onClick={() => remove(index)}><Trash2 size={14} /></button>
                  </span>
                </div>
                {editing === index ? <DestinationForm entry={d} errors={errors || {}} onChange={(patch) => update(index, patch)} /> : null}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="nr-muted">
          No destinations yet: crews type the destination in. Add your hospitals below{demList.length ? ", or import your agency's DEM facilities" : ""}.
        </p>
      )}
      {note ? <p className="nr-help" role="status">{note}</p> : null}
      <div>
        <button type="button" className="nr-btn nr-btn-soft nr-small" onClick={add} disabled={full}>
          <Plus size={14} /> {full ? `At most ${MAX_DESTINATIONS} destinations` : "Add a destination"}
        </button>
      </div>
    </section>
  );
}

/** One destination's fields. The NEMSIS element each fills is named in its help. */
function DestinationForm({ entry, errors, onChange }) {
  const own = destinationErrors(entry);
  const err = (key) => errors[key] || own[key] || "";
  const field = (key, label, help, input) => (
    <label className={`nr-field${key === "name" || key === "address" ? " nr-wide" : ""}`}>
      <span className="nr-label">{label}</span>
      {input}
      <span className={err(key) ? "nr-help pcr-dest-error" : "nr-help"}>{err(key) || help}</span>
    </label>
  );
  const text = (key, props = {}) => (
    <input className="nr-input" value={entry[key] ?? ""} onChange={(e) => onChange({ [key]: e.target.value })} aria-invalid={Boolean(err(key))} {...props} />
  );
  return (
    <div className="nr-grid pcr-dest-form">
      {field("name", "Name", "What crews pick, and what goes on the report and the handoff (eDisposition.01).", text("name", { maxLength: 100, placeholder: "Regional Medical Center", autoFocus: !entry.name }))}
      {field("code", "Destination code", "The state's or your agency's code for this facility, if it has one (eDisposition.02).", text("code", { maxLength: 50 }))}
      {field("type", "Type of destination", "eDisposition.21. Crews can change it for a patient (e.g. a direct admission).", (
        <select className="nr-input" value={entry.type || ""} onChange={(e) => onChange({ type: e.target.value })}>
          <option value="">Not set</option>
          {DESTINATION_TYPE_ORDER.map((code) => <option key={code} value={code}>{DESTINATION_TYPES[code]}</option>)}
        </select>
      ))}
      {field("address", "Street address", "eDisposition.03.", text("address", { maxLength: 255, autoComplete: "off" }))}
      {field("city", "City (GNIS code)", "eDisposition.04: the city's numeric GNIS feature ID from the USGS, not its name.", text("city", { inputMode: "numeric", maxLength: 10 }))}
      {field("state", "State", "eDisposition.05.", (
        <select className="nr-input" value={entry.state || ""} onChange={(e) => onChange({ state: e.target.value })}>
          <option value="">Not set</option>
          {STATE_OPTIONS.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
        </select>
      ))}
      {field("county", "County (FIPS code)", "eDisposition.06: the 5-digit county code, e.g. 28033 for DeSoto County, MS.", text("county", { inputMode: "numeric", maxLength: 5 }))}
      {field("zip", "ZIP code", "eDisposition.07.", text("zip", { inputMode: "numeric", maxLength: 11 }))}
      {field("handoffEmail", "Handoff email (optional)", "Filled in when a crew emails the hospital handoff for this destination.", text("handoffEmail", { type: "email", placeholder: "er-charge@hospital.org" }))}
    </div>
  );
}
