import { useEffect, useState } from "react";
import { BookOpen, Search, X } from "lucide-react";
import { getDepartmentCodeLibraryAccess } from "../../lib/codeLibrary/accessService.js";
import { listCodePublications } from "../../lib/codeLibrary/platformLibraryService.js";
import { searchCodeLibrary } from "../../lib/codeLibrary/searchService.js";
import { readPendingCodeCitation } from "../../lib/codeLibrary/pendingCitation.js";
import { citationLabel } from "../../lib/permits/permitConstants.js";

/**
 * Pick the code section a review comment cites: search the department's Code Library
 * publications, use the section held from the Code Library page ("Add to inspection"),
 * or type a section number when the code isn't in the library.
 * value: { codeNodeId?, publicationLabel?, sectionNumber, sectionTitle } | null
 */
export default function CodeSectionPicker({ departmentId, value, onChange }) {
  const [publications, setPublications] = useState([]);
  const [publicationId, setPublicationId] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [manual, setManual] = useState(false);
  const [typed, setTyped] = useState({ number: "", title: "" });
  const [pending] = useState(() => readPendingCodeCitation());

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [access, all] = await Promise.all([getDepartmentCodeLibraryAccess(departmentId), listCodePublications()]);
        const enabled = access.moduleEnabled ? all.filter((p) => access.enabledPublicationIds.includes(p.id)) : [];
        if (!active) return;
        setPublications(enabled);
        setPublicationId(enabled[0]?.id || "");
        if (!enabled.length) setManual(true);
      } catch {
        if (active) setManual(true);
      }
    })();
    return () => { active = false; };
  }, [departmentId]);

  async function search(event) {
    event?.preventDefault?.();
    if (!query.trim() || !publicationId) return;
    setBusy(true);
    setNote("");
    try {
      const result = await searchCodeLibrary(publicationId, { query, limit: 25 });
      setResults(result.results);
      if (!result.results.length) setNote("No sections match.");
    } catch {
      setNote("Couldn't search the Code Library.");
    } finally {
      setBusy(false);
    }
  }

  const pubLabel = (id) => publications.find((p) => p.id === id)?.name || "";
  const choose = (node) => {
    onChange({ codeNodeId: node.id, publicationLabel: pubLabel(node.publicationId), sectionNumber: node.number, sectionTitle: node.title });
    setResults([]);
    setQuery("");
  };

  if (value) {
    return (
      <div className="pmt-cited">
        <BookOpen size={14} /> <strong>{citationLabel(value)}</strong>
        <button type="button" className="link-button" onClick={() => onChange(null)}><X size={14} /> Change</button>
      </div>
    );
  }

  return (
    <div>
      {pending && !value ? (
        <p className="occupancy-muted">
          <button type="button" className="link-button" onClick={() => onChange({ codeNodeId: pending.codeNodeId, publicationLabel: pubLabel(pending.publicationId), sectionNumber: pending.sectionNumber, sectionTitle: pending.sectionTitle })}>
            Use {pending.sectionNumber} {pending.sectionTitle}
          </button> (held from the Code Library)
        </p>
      ) : null}
      {!manual ? (
        <div className="pmt-filters" role="search">
          {publications.length > 1 ? (
            <select value={publicationId} onChange={(e) => setPublicationId(e.target.value)} aria-label="Code">
              {publications.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          ) : null}
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Section number or words, e.g. 903.3 or fire lane" aria-label="Search code sections"
            onKeyDown={(e) => { if (e.key === "Enter") search(e); }} />
          <button type="button" className="secondary-button" onClick={search} disabled={busy || !query.trim()}><Search size={14} /> {busy ? "Searching…" : "Search"}</button>
          <button type="button" className="link-button" onClick={() => setManual(true)}>Type a section instead</button>
        </div>
      ) : (
        <div className="pmt-filters">
          <input value={typed.number} onChange={(e) => setTyped((p) => ({ ...p, number: e.target.value }))} placeholder="Section, e.g. NFPA 13 8.15.1" maxLength={40} aria-label="Code section" />
          <input value={typed.title} onChange={(e) => setTyped((p) => ({ ...p, title: e.target.value }))} placeholder="Title (optional)" maxLength={200} aria-label="Section title" />
          <button type="button" className="secondary-button" disabled={!typed.number.trim()}
            onClick={() => onChange({ sectionNumber: typed.number.trim(), sectionTitle: typed.title.trim() })}>Cite</button>
          {publications.length ? <button type="button" className="link-button" onClick={() => setManual(false)}>Search the Code Library</button> : <small className="occupancy-muted">The Code Library isn't turned on for this department; type the section.</small>}
        </div>
      )}
      {note ? <small className="occupancy-muted">{note}</small> : null}
      {results.length ? (
        <ul className="pmt-code-results">
          {results.map(({ node, preview }) => (
            <li key={node.id}><button type="button" onClick={() => choose(node)}><strong>{node.number}</strong> {node.title}<small className="pmt-block occupancy-muted">{preview}</small></button></li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
