import { useEffect, useMemo, useState } from "react";
import { MapPinned } from "lucide-react";
import { Panel } from "../shell/ui.jsx";
import { addHeatZoneStateDistricts, loadHeatZoneStateDistricts } from "../../lib/heatZone/heatZoneService.js";
import { describeError, rebuildSummary } from "../../lib/heatZone/heatZoneUi.js";
import SectionStatus from "./SectionStatus.jsx";

const MAX_RESULTS = 25;

function describe(d) {
  return [d.fdid ? `FDID ${d.fdid}` : "no FDID", d.type, d.counties, d.squareMiles != null ? `${d.squareMiles} sq mi` : ""].filter(Boolean).join(" · ");
}

/**
 * Pick the department's district(s) from the bundled statewide fire district map,
 * instead of uploading a GeoJSON file. The server takes the geometry from its own
 * copy of the map; only district ids are sent.
 */
export default function StateDistrictSettings({ departmentId, zones = [], status, run, onChanged }) {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState([]);
  const busy = Boolean(status?.busy);

  useEffect(() => {
    let cancelled = false;
    loadHeatZoneStateDistricts(departmentId)
      .then((res) => { if (!cancelled) setData(res); })
      .catch((error) => { if (!cancelled) setLoadError(describeError(error, "Unable to load the state fire district map.").message); });
    return () => { cancelled = true; };
  }, [departmentId]);

  const added = useMemo(() => new Set(zones.map((z) => z.stateDistrict?.id).filter(Boolean)), [zones]);
  const byId = useMemo(() => new Map((data?.districts || []).map((d) => [d.id, d])), [data]);

  const shown = useMemo(() => {
    if (!data?.available) return [];
    const q = query.trim().toLowerCase();
    if (!q) return [...new Set([...(data.match?.ids || []), ...(data.suggested || [])])].map((id) => byId.get(id)).filter(Boolean);
    return data.districts.filter((d) => `${d.name} ${d.fdid} ${d.counties}`.toLowerCase().includes(q)).slice(0, MAX_RESULTS);
  }, [data, query, byId]);

  const toggle = (id) => setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const add = () => run(async () => {
    const names = selected.map((id) => byId.get(id)?.name).filter(Boolean);
    const res = await addHeatZoneStateDistricts(departmentId, selected);
    setSelected([]);
    await onChanged();
    return `Added ${names.join(", ")}. ${rebuildSummary(res.rebuild)}`;
  });

  let body;
  if (loadError) {
    body = <p className="hz-panel-note is-error">{loadError}</p>;
  } else if (!data) {
    body = <p className="hz-panel-note">Loading the state fire district map…</p>;
  } else if (!data.available) {
    body = (
      <p className="hz-panel-note">
        {data.state
          ? `There is no statewide fire district map for ${data.state} yet (available: ${(data.availableStates || []).join(", ") || "none"}). Upload your district boundary as a GeoJSON file above.`
          : "Set the department's state in System Admin → Department profile to use a statewide fire district map."}
      </p>
    );
  } else {
    const match = data.match;
    body = (
      <>
        <p className="hz-panel-note">
          {match
            ? `Matched by ${match.method === "fdid" ? `FDID ${match.fdid}` : "department name"}: ${match.ids.map((id) => byId.get(id)?.name).join(", ")}. ${match.ids.every((id) => added.has(id)) ? "Already added." : "Tick it below and add it."}`
            : `No exact match for this department${data.fdid ? ` (FDID ${data.fdid})` : ""}. Search by district name, FDID or county. Adding the department's FDID in System Admin → Department profile lets Heat Zone find it automatically.`}
        </p>
        <div className="hz-form">
          <label className="config-field">
            <span>Search the {data.state} map</span>
            <input type="search" className="hz-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="District name, FDID or county" />
          </label>
        </div>
        <div className="data-table-wrap">
          <table className="hz-table">
            <thead><tr><th aria-label="Select" /><th>District</th><th>Details</th><th>Revised</th></tr></thead>
            <tbody>
              {shown.map((d) => (
                <tr key={d.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${d.name}`}
                      disabled={busy || added.has(d.id)}
                      checked={added.has(d.id) || selected.includes(d.id)}
                      onChange={() => toggle(d.id)}
                    />
                  </td>
                  <td className="hz-wrap"><strong>{d.name}</strong>{added.has(d.id) ? <span className="hz-muted"> · added</span> : null}</td>
                  <td className="hz-wrap">{describe(d)}</td>
                  <td>{d.revised || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!shown.length && <div className="empty-table">{query ? "No districts match." : "No suggestions. Search the map above."}</div>}
        </div>
        <p className="hz-panel-note">Source: {data.source}. Boundaries are added as districts; rename, recolour or delete them above like any other boundary.</p>
        <SectionStatus status={status} />
        <div className="hz-section-actions">
          <button type="button" className="primary-button hz-button" disabled={busy || !selected.length} onClick={add}>
            Add {selected.length || ""} district{selected.length === 1 ? "" : "s"}
          </button>
        </div>
      </>
    );
  }

  return <Panel title="State fire district map" icon={MapPinned}>{body}</Panel>;
}
