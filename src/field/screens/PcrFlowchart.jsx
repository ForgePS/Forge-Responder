/**
 * FORGE FIELD treatment flowchart: key times, vital sets, medications and procedures on one timeline in charted-time
 * order (src/lib/pcr/pcrFlowchart.js), with rows charted without a time listed after it. Read-only; tapping an entry
 * opens its section at that row.
 */
import { useMemo } from "react";
import { Clock, HeartPulse, Pill, Stethoscope } from "lucide-react";
import { FLOW_KINDS, flowchartEmpty, pcrFlowchart } from "../../lib/pcr/pcrFlowchart.js";
import { Section } from "../ui.jsx";

const ICONS = { time: Clock, vitals: HeartPulse, medication: Pill, procedure: Stethoscope };

function Entry({ entry, onGo, untimed = false }) {
  const Icon = ICONS[entry.kind];
  return (
    <li>
      <button type="button" className={`fa-flow-entry is-${entry.kind}`} onClick={() => onGo(entry)}>
        <span className="fa-flow-time">{untimed ? "No time" : entry.clock}</span>
        <span className="fa-flow-dot"><Icon size={16} /></span>
        <span className="fa-flow-text">
          <strong>{entry.title}</strong>
          {entry.kind !== "time" && (entry.kind !== "vitals" || entry.prior) ? <small>{FLOW_KINDS[entry.kind].label}{entry.prior ? " · before this unit's care" : ""}</small> : null}
          {entry.detail.length ? <span>{entry.detail.join(" · ")}</span> : null}
        </span>
      </button>
    </li>
  );
}

export default function PcrFlowchart({ schema, pcr, onGo }) {
  const flow = useMemo(() => pcrFlowchart(schema, pcr), [schema, pcr]);
  return (
    <Section title="Treatment flowchart">
      {flowchartEmpty(flow) ? (
        <p className="fa-hint">Times, vital signs, medications and procedures show here in time order as they're charted.</p>
      ) : (
        <>
          <p className="fa-hint">In the order they were charted. Tap one to go to it.</p>
          {flow.entries.length ? (
            <ol className="fa-flow" aria-label="Timeline">
              {flow.entries.map((entry) => <Entry key={entry.key} entry={entry} onGo={onGo} />)}
            </ol>
          ) : null}
          {flow.untimed.length ? (
            <>
              <h3 className="fa-flow-untimed">No time charted ({flow.untimed.length})</h3>
              <ol className="fa-flow" aria-label="No time charted">
                {flow.untimed.map((entry) => <Entry key={entry.key} entry={entry} onGo={onGo} untimed />)}
              </ol>
            </>
          ) : null}
        </>
      )}
    </Section>
  );
}
