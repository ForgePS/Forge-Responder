/**
 * Builds the CommonJS copies of browser-side modules that Cloud Functions also use, so both
 * sides run the same code. Output is committed (functions deploy only ships functions/).
 *
 *   npm run build:functions-shared
 *
 * tests/unit/functionsShared.test.mjs fails when a copy is out of date.
 */
import { rolldown } from "rolldown";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const SHARED = [
  { input: "src/lib/departmentShell.js", output: "functions/lib/generated/departmentShell.cjs" },
];

// Images are imported for the browser build; on the server only their path matters.
const assetStub = {
  name: "asset-stub",
  load(id) {
    if (/\.(png|jpe?g|svg|gif|webp)$/i.test(id)) {
      return `export default ${JSON.stringify(`/${path.relative(path.join(root, "src"), id).split(path.sep).join("/")}`)};`;
    }
    return null;
  },
};

export async function buildShared({ write = true } = {}) {
  const results = [];
  for (const item of SHARED) {
    const bundle = await rolldown({
      input: path.join(root, item.input),
      plugins: [assetStub],
      platform: "node",
      transform: { define: { "import.meta.env": "process.env" } },
      logLevel: "silent",
    });
    const options = {
      format: "cjs",
      file: path.join(root, item.output),
      banner: `// GENERATED from ${item.input} by scripts/build-functions-shared.mjs. Do not edit.`,
    };
    const { output } = write ? await bundle.write(options) : await bundle.generate(options);
    await bundle.close();
    results.push({ ...item, code: output[0].code });
  }
  return results;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const built = await buildShared();
  for (const item of built) console.log(`wrote ${item.output} (${Math.round(item.code.length / 1024)} KB)`);
}
