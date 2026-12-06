/**
 * The department's crew members, units and medical devices (settings/emsForm.crewMembers / .units / .devices,
 * src/lib/pcr/crewUnitLists.js): the drop-downs on the report's Crew, Response and Devices sections, here and in
 * FORGE FIELD, and the choices for FORGE FIELD's "Crew and unit" for the shift. Admins add, edit, reorder and remove
 * entries, and can start from the agency's NEMSIS DEM data or from the personnel and apparatus already in the RMS.
 * Used in Form settings and in the department setup wizard.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Ambulance, Download, FileUp, HeartPulse, Pencil, Plus, Tablet, Trash2, Users } from "lucide-react";
import {
  CREW_LEVELS,
  CREW_LEVEL_ORDER,
  MAX_CREW_MEMBERS,
  MAX_DEVICES,
  MAX_REPORT_DEVICES,
  MAX_UNITS,
  UNIT_CAPABILITIES,
  UNIT_CAPABILITY_ORDER,
  entryDetail,
  entryErrors,
  listProblems,
  listsFromDem,
  mergeList,
  newListId,
} from "../../lib/pcr/crewUnitLists.js";
import { elementTreeFromDom, importNemsisTree } from "../../lib/nemsis/xmlImport.js";
import { loadCrewUnitSources } from "../../lib/pcrService.js";
import "../../styles/pcr-destinations.css";

/** Settings key → how its card looks and edits. */
const CARDS = [
  {
    key: "crewMembers",
    kind: "crew",
    icon: Users,
    title: "Crew members",
    noun: "crew member",
    max: MAX_CREW_MEMBERS,
    intro: "The people who ride your units. Each crew row on a report offers them by name; picking one fills in their crew member ID and level, which crews can still change.",
    empty: "No crew members yet: crews type a crew member ID in.",
    demKey: "crewMembers",
    demNoun: "DEM personnel",
    rmsKey: "personnel",
    rmsSource: "Personnel",
    label: (e) => e.name || "New crew member",
    fields: [
      { key: "name", label: "Name", wide: true, help: "What crews pick. Not sent to the state.", props: { maxLength: 100, placeholder: "Dana Smith" } },
      { key: "memberId", label: "Crew member ID", help: "eCrew.01: usually the state license number. Left blank, the name is used.", props: { maxLength: 50 } },
      { key: "level", label: "Level", help: "eCrew.02. Crews can change it on a report.", options: CREW_LEVEL_ORDER.map((code) => [code, CREW_LEVELS[code]]) },
    ],
  },
  {
    key: "units",
    kind: "units",
    icon: Ambulance,
    title: "Units",
    noun: "unit",
    max: MAX_UNITS,
    intro: "Your EMS units. The Response section offers them as drop-downs for the unit number and call sign; picking a unit fills in its number, call sign and transport and equipment capability.",
    empty: "No units yet: crews type the unit number and call sign in.",
    demKey: "units",
    demNoun: "DEM vehicles",
    rmsKey: "apparatus",
    rmsSource: "Fleet",
    label: (e) => e.number || "New unit",
    fields: [
      { key: "number", label: "Unit number", help: "eResponse.13 EMS Vehicle (Unit) Number, e.g. the fleet number.", props: { maxLength: 25, placeholder: "1401" } },
      { key: "callSign", label: "Call sign", help: "eResponse.14 EMS Unit Call Sign. Left blank, the unit number is used.", props: { maxLength: 50, placeholder: "Medic 1" } },
      { key: "capability", label: "Transport and equipment capability", wide: true, help: "eResponse.07. Crews can change it on a report.", options: UNIT_CAPABILITY_ORDER.map((code) => [code, UNIT_CAPABILITIES[code]]) },
    ],
  },
  {
    key: "devices",
    kind: "devices",
    icon: HeartPulse,
    title: "Monitors and devices",
    noun: "device",
    max: MAX_DEVICES,
    intro: "Your cardiac monitors, AEDs and other medical devices. Each device event on a report offers them by name; picking one fills in its serial number.",
    empty: "No devices yet: crews type the serial number in.",
    demKey: "devices",
    demNoun: "DEM devices",
    label: (e) => e.name || "New device",
    fields: [
      { key: "name", label: "Name", help: "What crews pick, e.g. \"Monitor 2\". Not sent to the state.", props: { maxLength: 50, placeholder: "Monitor 2" } },
      { key: "serial", label: "Serial number", help: "eDevice.01 Medical Device Serial Number.", props: { maxLength: 50 } },
      { key: "manufacturer", label: "Manufacturer (optional)", help: "Shown with the name.", props: { maxLength: 50, placeholder: "Stryker" } },
    ],
  },
  {
    key: "reportDevices",
    kind: "reportDevices",
    icon: Tablet,
    title: "Tablets and phones",
    noun: "tablet or phone",
    max: MAX_REPORT_DEVICES,
    intro: "The tablets and phones crews write reports on. Each report records which one it was written on: FORGE FIELD fills it in from the device it runs on (a crew sets which listed tablet it is under Crew and unit), and crews can change it. Kept with the report for your department only; NEMSIS has no field for it, so it isn't sent to the state.",
    empty: "No tablets or phones yet: reports still record the kind of device they were written on (e.g. \"Android tablet · Chrome\").",
    label: (e) => e.name || "New tablet or phone",
    fields: [
      { key: "name", label: "Name", help: "What crews pick, e.g. \"Medic 1 tablet\".", props: { maxLength: 50, placeholder: "Medic 1 tablet" } },
      { key: "assetTag", label: "Asset tag (optional)", help: "Your inventory number for it.", props: { maxLength: 50, placeholder: "T-104" } },
    ],
  },
];

/**
 * lists / onChange: { crewMembers, units, devices } being edited (saved by the parent). departmentId: to offer the DEM
 * data and RMS personnel and apparatus. schema: when given, a DEM XML file can be imported too.
 */
export default function PcrCrewUnitEditor({ lists = {}, onChange, departmentId = "", schema = null }) {
  const [sources, setSources] = useState(null);
  const fileRef = useRef(null);
  const [fileNote, setFileNote] = useState("");

  useEffect(() => {
    let live = true;
    if (departmentId) loadCrewUnitSources(departmentId).then((s) => { if (live) setSources(s); }).catch(() => {});
    return () => { live = false; };
  }, [departmentId]);

  const importFile = async (file) => {
    if (!file || !schema) return;
    try {
      const xml = new DOMParser().parseFromString(await file.text(), "application/xml");
      if (xml.querySelector("parsererror")) throw new Error("not xml");
      const { dataset, doc } = importNemsisTree(schema, elementTreeFromDom(xml.documentElement));
      if (dataset !== "DEMDataSet") throw new Error("not dem");
      const found = listsFromDem(doc);
      const next = { ...lists };
      const parts = [];
      for (const card of CARDS) {
        const { list, added } = mergeList(card.kind, lists[card.key], found[card.demKey]);
        next[card.key] = list;
        parts.push(`${added} ${card.noun}${added === 1 ? "" : "s"}`);
      }
      onChange(next);
      setFileNote(`Added ${parts.join(", ")} from ${file.name}. Check them, then save.`);
    } catch {
      setFileNote("That file isn't a NEMSIS 3.5 DEMDataSet XML file.");
    }
  };

  return (
    <div className="pcr-crewunit">
      {schema ? (
        <div className="pcr-dest-imports pcr-crewunit-file">
          <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => fileRef.current?.click()} title="Import personnel (dPersonnel), vehicles (dVehicle) and devices (dDevice) from a NEMSIS DEMDataSet XML file">
            <FileUp size={14} /> Import crew, units and devices from a DEM file
          </button>
          <input ref={fileRef} type="file" accept=".xml,application/xml,text/xml" hidden onChange={(e) => { importFile(e.target.files?.[0]); e.target.value = ""; }} />
          {fileNote ? <p className="nr-help" role="status">{fileNote}</p> : null}
        </div>
      ) : null}
      {CARDS.map((card) => (
        <ListCard
          key={card.key}
          card={card}
          list={lists[card.key] || []}
          onChange={(list) => onChange({ ...lists, [card.key]: list })}
          dem={sources?.dem?.[card.demKey] || []}
          rms={card.rmsKey ? sources?.[card.rmsKey] || [] : []}
        />
      ))}
    </div>
  );
}

function ListCard({ card, list, onChange, dem, rms }) {
  const [editing, setEditing] = useState(-1);
  const [note, setNote] = useState("");
  const problems = useMemo(() => listProblems(card.kind, list), [card.kind, list]);
  const problemAt = useMemo(() => new Map(problems.map((p) => [p.index, p.errors])), [problems]);
  const full = list.length >= card.max;
  const Icon = card.icon;

  const update = (index, patch) => onChange(list.map((e, i) => (i === index ? { ...e, ...patch } : e)));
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
    const id = newListId(`${card.noun}-${Date.now().toString(36)}`, new Set(list.map((e) => e.id)));
    onChange([...list, { id }]);
    setEditing(list.length);
    setNote("");
  };
  const importRows = (rows, source) => {
    const { list: next, added, skipped } = mergeList(card.kind, list, rows);
    onChange(next);
    setEditing(-1);
    setNote(`Added ${added} ${card.noun}${added === 1 ? "" : "s"} from ${source}${skipped ? `; ${skipped} already listed, incomplete or over the limit` : ""}. Check them, then save.`);
  };

  return (
    <section className="nr-section pcr-dest-settings">
      <header>
        <div className="nr-section-title">
          <span className="nr-section-icon"><Icon size={16} /></span>
          <div>
            <h3>{card.title}</h3>
            <p>{card.intro}{card.kind === "reportDevices" ? "" : " Crews can always choose \"Other / not listed\" and type one in."}</p>
          </div>
        </div>
        <div className="pcr-dest-imports">
          {dem.length ? (
            <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => importRows(dem, `your agency's ${card.demNoun}`)}>
              <Download size={14} /> Import {dem.length} {card.demNoun}
            </button>
          ) : null}
          {rms.length ? (
            <button type="button" className="nr-btn nr-btn-ghost nr-small" onClick={() => importRows(rms, card.rmsSource)}>
              <Download size={14} /> Add {rms.length} from {card.rmsSource}
            </button>
          ) : null}
        </div>
      </header>

      {list.length ? (
        <ol className="pcr-dest-list">
          {list.map((entry, index) => {
            const errors = problemAt.get(index);
            const name = card.label(entry);
            return (
              <li key={entry.id || index} className={errors ? "pcr-dest-has-errors" : undefined}>
                <div className="pcr-dest-row">
                  <span className="pcr-dest-n">{index + 1}</span>
                  <button type="button" className="pcr-dest-name" onClick={() => setEditing(editing === index ? -1 : index)} aria-expanded={editing === index}>
                    <strong>{name}</strong>
                    <small className="nr-muted">{errors ? "Needs fixing before you save" : entryDetail(card.kind, entry) || " "}</small>
                  </button>
                  <span className="pcr-dest-actions">
                    <button type="button" className="nr-icon-btn" aria-label={`Edit ${name}`} title="Edit" onClick={() => setEditing(editing === index ? -1 : index)}><Pencil size={14} /></button>
                    <button type="button" className="nr-icon-btn" aria-label={`Move ${name} up`} title="Move up" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
                    <button type="button" className="nr-icon-btn" aria-label={`Move ${name} down`} title="Move down" disabled={index === list.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
                    <button type="button" className="nr-icon-btn" aria-label={`Remove ${name}`} title="Remove" onClick={() => remove(index)}><Trash2 size={14} /></button>
                  </span>
                </div>
                {editing === index ? <EntryForm card={card} entry={entry} errors={errors || {}} onChange={(patch) => update(index, patch)} /> : null}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="nr-muted">{card.empty}</p>
      )}
      {note ? <p className="nr-help" role="status">{note}</p> : null}
      <div>
        <button type="button" className="nr-btn nr-btn-soft nr-small" onClick={add} disabled={full}>
          <Plus size={14} /> {full ? `At most ${card.max} ${card.noun}s` : `Add a ${card.noun}`}
        </button>
      </div>
    </section>
  );
}

/** One entry's fields. The NEMSIS element each fills is named in its help. */
function EntryForm({ card, entry, errors, onChange }) {
  const own = entryErrors(card.kind, entry);
  return (
    <div className="nr-grid pcr-dest-form">
      {card.fields.map((f, i) => {
        const err = errors[f.key] || own[f.key] || "";
        return (
          <label key={f.key} className={`nr-field${f.wide ? " nr-wide" : ""}`}>
            <span className="nr-label">{f.label}</span>
            {f.options ? (
              <select className="nr-input" value={entry[f.key] || ""} onChange={(e) => onChange({ [f.key]: e.target.value })} aria-invalid={Boolean(err)}>
                <option value="">Not set</option>
                {f.options.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>
            ) : (
              <input
                className="nr-input"
                value={entry[f.key] ?? ""}
                onChange={(e) => onChange({ [f.key]: e.target.value })}
                aria-invalid={Boolean(err)}
                autoComplete="off"
                autoFocus={i === 0 && !entry[f.key]}
                {...f.props}
              />
            )}
            <span className={err ? "nr-help pcr-dest-error" : "nr-help"}>{err || f.help}</span>
          </label>
        );
      })}
    </div>
  );
}
