/**
 * Treatment flowchart for the RMS report editor and review: key times, vital sets, medications and procedures on one
 * timeline in charted-time order (pcrFlowchart.js), with rows charted without a time listed after it. Read-only;
 * choosing an entry jumps to its row.
 */
import { useMemo } from "react";
import { Clock, GitCommitVertical, HeartPulse, Pill, Stethoscope } from "lucide-react";
import { FLOW_KINDS, flowchartEmpty, pcrFlowchart } from "../../lib/pcr/pcrFlowchart.js";

const ICONS = { time: Clock, vitals: HeartPulse, medication: Pill, procedure: Stethoscope };

function Entry({ entry, onGo, untimed = false }) {
  const Icon = ICONS[entry.kind];
  const body = (
    <>
      <span className="pcr-flow-time">{untimed ? "No time" : entry.clock}</span>
      <span className={`pcr-flow-dot pcr-flow-${entry.kind}`}><Icon size={13} /></span>
      <span className="pcr-flow-text">
        <strong>{entry.title}</strong>
        {entry.kind !== "time" && (entry.kind !== "vitals" || entry.prior) ? <small className="pcr-flow-kind">{FLOW_KINDS[entry.kind].label}{entry.prior ? " · before this unit's care" : ""}</small> : null}
        {entry.detail.length ? <span className="pcr-flow-detail">{entry.detail.join(" · ")}</span> : null}
      </span>
    </>
  );
  return (
    <li className={`pcr-flow-entry${entry.kind === "time" ? " is-time" : ""}`}>
      {onGo ? (
        <button type="button" onClick={() => onGo(entry)} title={`Go to this ${FLOW_KINDS[entry.kind].label.toLowerCase()}`}>{body}</button>
      ) : <div>{body}</div>}
    </li>
  );
}

/**
 * @param {{ schema: object, pcr: object, onGo?: (entry: object) => void }} props
 *   onGo gets the entry ({ section, group?, row? }) to jump to its row.
 */
export default function PcrFlowchart({ schema, pcr, onGo }) {
  const flow = useMemo(() => pcrFlowchart(schema, pcr), [schema, pcr]);
  if (flowchartEmpty(flow)) return null;
  const care = [...flow.entries, ...flow.untimed].filter((e) => e.kind !== "time").length;
  return (
    <section className="nr-section">
      <header>
        <div className="nr-section-title">
          <span className="nr-section-icon"><GitCommitVertical size={16} /></span>
          <div>
            <h3>Treatment flowchart</h3>
            <p>Times, vital signs, medications and procedures in the order they were charted{care ? "" : " (no care charted yet)"}. Choose one to go to it.</p>
          </div>
        </div>
      </header>
      <div className="pcr-flow">
        {flow.entries.length ? (
          <ol aria-label="Timeline">
            {flow.entries.map((entry) => <Entry key={entry.key} entry={entry} onGo={onGo} />)}
          </ol>
        ) : null}
        {flow.untimed.length ? (
          <>
            <h4 className="pcr-flow-untimed">No time charted ({flow.untimed.length})</h4>
            <ol aria-label="No time charted">
              {flow.untimed.map((entry) => <Entry key={entry.key} entry={entry} onGo={onGo} untimed />)}
            </ol>
          </>
        ) : null}
      </div>
    </section>
  );
}
