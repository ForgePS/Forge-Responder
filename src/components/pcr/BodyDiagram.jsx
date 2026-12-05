/**
 * The body drawing for the Assessment step (front and back), shared by the RMS and FORGE FIELD. Each part of the body
 * is a button: click or tap it to chart a finding there. Charted parts are filled, the chosen one is outlined.
 * Colors come from CSS (pcr-body-*), so each app styles it with its own theme. Regions: src/lib/pcr/pcrAnatomy.js;
 * shapes: src/lib/pcr/pcrAnatomyShapes.js. Adults are licensed drawings (bodyArt.js) with the regions laid over them
 * and kept on the body; the child and infant are silhouettes of body parts.
 */
import { useId } from "react";
import { anatomyRegion } from "../../lib/pcr/pcrAnatomy.js";
import { ANATOMY_FIGURES, ANATOMY_VIEWBOX } from "../../lib/pcr/pcrAnatomyShapes.js";
import { BODY_ART } from "./bodyArt.js";
import "./bodyArt.css";

const VIEW_NAMES = { front: "Front", back: "Back" };
// The patient's sides as seen in each view (front: their right is on your left).
const SIDE_MARKS = { front: ["R", "L"], back: ["L", "R"] };

function BodyView({ figure, view, charted, selected, onPick, readOnly, idPrefix }) {
  const drawing = ANATOMY_FIGURES[figure] || ANATOMY_FIGURES.male;
  const shapes = drawing.shapes[view];
  const parts = drawing.parts[view];
  const partPaths = Object.values(parts);
  // A licensed drawing (adults): drawn as is, and every region is kept on its outline.
  const art = drawing.art?.[view] && BODY_ART[figure]?.[view] ? { ...drawing.art[view], ...BODY_ART[figure][view] } : null;
  const artTransform = art ? `translate(${art.tx} ${art.ty}) scale(${art.s})` : undefined;
  // One clip per set of parts a region is cut from.
  const clips = [...new Set(shapes.map(([, , regionParts]) => regionParts.join("+")).filter(Boolean))];
  const clipId = (key) => `${idPrefix}-${figure}-${view}-${key.replace(/\+/g, "_")}`;
  const outlineId = `${idPrefix}-${figure}-${view}-outline`;
  return (
    <figure className="pcr-body-view">
      <svg viewBox={ANATOMY_VIEWBOX} role="group" aria-label={`Body diagram, ${VIEW_NAMES[view].toLowerCase()}`}>
        <defs>
          {clips.map((key) => (
            <clipPath key={key} id={clipId(key)}>
              {key.split("+").map((part) => <path key={part} d={parts[part]} />)}
            </clipPath>
          ))}
          {/* The drawing's own shapes (trusted asset markup from src/assets/anatomy). */}
          {art ? <clipPath id={outlineId} transform={artTransform} dangerouslySetInnerHTML={{ __html: art.clip }} /> : null}
        </defs>
        <text x="10" y="76" className="pcr-body-side" aria-hidden="true">{SIDE_MARKS[view][0]}</text>
        <text x="190" y="76" className="pcr-body-side" textAnchor="end" aria-hidden="true">{SIDE_MARKS[view][1]}</text>
        {art ? (
          <g className="pcr-body-art" aria-hidden="true" transform={artTransform} dangerouslySetInnerHTML={{ __html: art.markup }} />
        ) : (
          <>
            {/* The outline (if the theme draws one), then the body, so overlapping parts show one smooth edge. */}
            <g className="pcr-body-outline" aria-hidden="true">{partPaths.map((d) => <path key={d} d={d} />)}</g>
            <g className="pcr-body-skin" aria-hidden="true">{partPaths.map((d) => <path key={d} d={d} />)}</g>
          </>
        )}
        <g clipPath={art ? `url(#${outlineId})` : undefined}>
        {shapes.map(([id, d, regionParts]) => {
          const label = anatomyRegion(id)?.label || id;
          const isCharted = charted?.has(id);
          const isSelected = selected === id;
          const className = `pcr-body-region${isCharted ? " is-charted" : ""}${isSelected ? " is-selected" : ""}`;
          const clip = regionParts.length ? `url(#${clipId(regionParts.join("+"))})` : undefined;
          if (readOnly) {
            return <path key={id} d={d} clipPath={clip} className={className}><title>{`${label}${isCharted ? " (charted)" : ""}`}</title></path>;
          }
          return (
            <path
              key={id}
              d={d}
              clipPath={clip}
              className={className}
              role="button"
              tabIndex={0}
              aria-label={`${label}${isCharted ? ", has findings" : ""}`}
              aria-pressed={isSelected}
              onClick={() => onPick?.(id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onPick?.(id);
                }
              }}
            >
              <title>{label}</title>
            </path>
          );
        })}
        </g>
        {drawing.details[view].length ? (
          <g className="pcr-body-detail" aria-hidden="true">{drawing.details[view].map((d) => <path key={d} d={d} />)}</g>
        ) : null}
        {/* A dot on each charted part, and on the chosen one. */}
        <g className="pcr-body-markers" aria-hidden="true">
          {shapes.filter(([id]) => charted?.has(id) || selected === id).map(([id]) => {
            const [x, y] = drawing.markers[view][id];
            return <circle key={id} cx={x} cy={y} r={selected === id ? 6 : 5} className={`pcr-body-marker${charted?.has(id) ? " is-charted" : ""}${selected === id ? " is-selected" : ""}`} />;
          })}
        </g>
      </svg>
      <figcaption>{VIEW_NAMES[view]}</figcaption>
    </figure>
  );
}

/** figure: "male", "female", "child" or "infant" (ANATOMY_FIGURES). */
export default function BodyDiagram({ figure = "male", views = ["front", "back"], charted, selected, onPick, readOnly = false }) {
  const idPrefix = `body${useId().replace(/[^A-Za-z0-9]/g, "")}`;
  return (
    <div className="pcr-body">
      {views.map((view) => (
        <BodyView key={view} figure={figure} view={view} charted={charted} selected={selected} onPick={onPick} readOnly={readOnly} idPrefix={idPrefix} />
      ))}
    </div>
  );
}
