/**
 * The body drawings (src/assets/anatomy/, prepared by scripts/anatomy/prepare-body-art.mjs: the adults are licensed
 * artwork, the child and infant were traced by scripts/anatomy/trace-child-art.mjs) as markup to inline
 * in the body diagram: `markup` draws a view (colors: bodyArt.css), `clip` is every shape of it without classes, for the
 * clip that keeps the clickable regions on the body.
 */
import maleFront from "../../assets/anatomy/body-male-front.svg?raw";
import maleBack from "../../assets/anatomy/body-male-back.svg?raw";
import femaleFront from "../../assets/anatomy/body-female-front.svg?raw";
import femaleBack from "../../assets/anatomy/body-female-back.svg?raw";
import childFront from "../../assets/anatomy/body-child-front.svg?raw";
import childBack from "../../assets/anatomy/body-child-back.svg?raw";
import infantFront from "../../assets/anatomy/body-infant-front.svg?raw";
import infantBack from "../../assets/anatomy/body-infant-back.svg?raw";

/** The drawing inside the file's <svg>, without its <defs> (its colors are in bodyArt.css). */
const inner = (svg) => svg.slice(svg.indexOf("</defs>") + "</defs>".length, svg.lastIndexOf("</svg>")).trim();
/** Every shape, as bare geometry (a clip path takes shapes, not groups or classes). */
const shapes = (svg) => (inner(svg).match(/<(path|circle|ellipse|polygon|rect)\b[^>]*\/>/g) || [])
  .map((el) => el.replace(/\s(class|id|style)="[^"]*"/g, ""))
  .join("");

const view = (svg) => Object.freeze({ markup: inner(svg), clip: shapes(svg) });

export const BODY_ART = Object.freeze({
  male: Object.freeze({ front: view(maleFront), back: view(maleBack) }),
  female: Object.freeze({ front: view(femaleFront), back: view(femaleBack) }),
  child: Object.freeze({ front: view(childFront), back: view(childBack) }),
  infant: Object.freeze({ front: view(infantFront), back: view(infantBack) }),
});
