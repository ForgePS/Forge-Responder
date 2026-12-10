/**
 * "My Incident Responses" (pure): the incidents a member is listed on (the crew list of
 * each NERIS report), with the unit they rode, their role, the unit's times, and counts.
 * A member is matched by personnel id; crew lines saved without one are matched by the
 * member's exact name, and marked so.
 */
const norm = (v) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");

export function memberResponses(rows = [], { personnelId = "", name = "" } = {}) {
  const id = String(personnelId || "").trim();
  const wanted = norm(name);
  const incidents = [];
  for (const row of rows) {
    const line = (row.crew || []).find((c) => (id && c.p === id)) || (wanted ? (row.crew || []).find((c) => !c.p && norm(c.n) === wanted) : null);
    if (!line) continue;
    const unit = (row.units || []).find((u) => u.u === line.u) || null;
    incidents.push({
      id: row.id,
      no: row.no,
      date: row.date,
      hour: row.hour,
      at: row.at,
      type: row.type,
      cat: row.cat,
      unit: line.u || "",
      role: line.r || "",
      station: unit?.st || row.station || "",
      turnout: unit?.seg?.turnout ?? null,
      travel: unit?.seg?.travel ?? null,
      response: unit?.seg?.response ?? row.seg?.response ?? null,
      scene: row.seg?.scene ?? null,
      cancelled: Boolean(row.cancelled),
      matchedByName: !line.p,
    });
  }
  incidents.sort((a, b) => (b.at || 0) - (a.at || 0));
  const count = (key) => {
    const map = new Map();
    for (const i of incidents) {
      const k = i[key] || "Not recorded";
      map.set(k, (map.get(k) || 0) + 1);
    }
    return [...map.entries()].map(([label, n]) => ({ label, count: n })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  };
  const sceneHours = incidents.reduce((s, i) => s + (i.scene || 0), 0) / 3600;
  return {
    total: incidents.length,
    byCategory: count("cat"),
    byRole: count("role"),
    byUnit: count("unit"),
    byMonth: count("date").reduce((acc, { label, count: n }) => {
      const month = String(label).slice(0, 7);
      const hit = acc.find((m) => m.label === month);
      if (hit) hit.count += n; else acc.push({ label: month, count: n });
      return acc;
    }, []).sort((a, b) => a.label.localeCompare(b.label)),
    sceneHours: Math.round(sceneHours * 10) / 10,
    incidents,
  };
}
