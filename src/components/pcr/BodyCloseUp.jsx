/**
 * A hand or foot drawn large, shared by the RMS and FORGE FIELD: tap the thumb, a finger or a toe, or the palm, back of
 * the hand, top or sole, to chart findings there. Logic: closeUpFor in src/lib/pcr/pcrAnatomy.js; drawing:
 * src/lib/pcr/pcrAnatomyCloseUps.js. Colors come from the same CSS as the body (pcr-body-*).
 */
import { CLOSE_UP_VIEWBOX, closeUpDrawing } from "../../lib/pcr/pcrAnatomyCloseUps.js";

/**
 * closeUp: closeUpFor(regionId). surface: the surface shown. selected: the chosen target id. charted: Set of target ids
 * with findings. onPick(targetId), onSurface(surfaceId).
 */
export default function BodyCloseUp({ closeUp, surface, selected, charted, onPick, onSurface, readOnly = false }) {
  const drawing = closeUpDrawing(closeUp.kind, closeUp.side, surface);
  const shown = closeUp.surfaces.find((s) => s.id === surface) || closeUp.surfaces[0];
  const Side = closeUp.side === "right" ? "Right" : "Left";
  const parts = [
    { id: "surface", label: shown.label, targetId: shown.targetId, d: drawing.surface, marker: drawing.surfaceMarker },
    ...closeUp.digits.map((x) => ({ ...x, d: drawing.digits[x.id], marker: drawing.markers[x.id] })),
  ];
  const name = `${Side} ${closeUp.kind}`;
  return (
    <div className="pcr-closeup">
      <div className="pcr-closeup-switch" role="radiogroup" aria-label={`${name}: side shown`}>
        {closeUp.surfaces.map((s) => (
          <button key={s.id} type="button" role="radio" aria-checked={s.id === shown.id} className={s.id === shown.id ? "is-on" : ""} onClick={() => onSurface?.(s.id)}>
            {s.label}
          </button>
        ))}
      </div>
      <svg viewBox={CLOSE_UP_VIEWBOX} role="group" aria-label={`${name}, ${shown.label.toLowerCase()}`}>
        <g className="pcr-body-skin" aria-hidden="true">{parts.map((p) => <path key={p.id} d={p.d} />)}</g>
        {parts.map((p) => {
          const isCharted = charted?.has(p.targetId);
          const isSelected = selected === p.targetId;
          const className = `pcr-body-region${isCharted ? " is-charted" : ""}${isSelected ? " is-selected" : ""}`;
          if (readOnly) return <path key={p.id} d={p.d} className={className}><title>{p.label}</title></path>;
          return (
            <path
              key={p.id}
              d={p.d}
              className={className}
              role="button"
              tabIndex={0}
              aria-label={`${p.label}${isCharted ? ", has findings" : ""}`}
              aria-pressed={isSelected}
              onClick={() => onPick?.(p.targetId)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onPick?.(p.targetId);
                }
              }}
            >
              <title>{p.label}</title>
            </path>
          );
        })}
        <g className="pcr-body-markers" aria-hidden="true">
          {parts.filter((p) => charted?.has(p.targetId) || selected === p.targetId).map((p) => (
            <circle
              key={p.id}
              cx={p.marker[0]}
              cy={p.marker[1]}
              r={selected === p.targetId ? 6 : 5}
              className={`pcr-body-marker${charted?.has(p.targetId) ? " is-charted" : ""}${selected === p.targetId ? " is-selected" : ""}`}
            />
          ))}
        </g>
      </svg>
    </div>
  );
}
