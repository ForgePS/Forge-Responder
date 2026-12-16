// Every parity callable resolves the caller's department from request.data.departmentId
// (functions/lib/parity/common.js resolveCaller), so every browser call must send it.
// Dispatch audio and the report assistant once left it out and failed with "departmentId is required."
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// fileURLToPath, not .pathname: on Windows .pathname is "/C:/..." and the folder isn't found.
const root = fileURLToPath(new URL("../../", import.meta.url));

function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(js|jsx)$/.test(name)) out.push(path);
  }
  return out;
}

/** The argument text of each callParity(...) call in the file. */
function parityCalls(code) {
  const calls = [];
  let at = code.indexOf("callParity(");
  while (at !== -1) {
    const start = at + "callParity(".length;
    let depth = 1;
    let i = start;
    for (; i < code.length && depth; i += 1) {
      if (code[i] === "(") depth += 1;
      else if (code[i] === ")") depth -= 1;
    }
    calls.push(code.slice(start, i - 1));
    at = code.indexOf("callParity(", i);
  }
  return calls;
}

test("every parity callable call sends departmentId", () => {
  const missing = [];
  let count = 0;
  for (const file of sources(join(root, "src"))) {
    const code = readFileSync(file, "utf8");
    for (const args of parityCalls(code)) {
      if (/^name,\s*payload/.test(args)) continue; // callParity's own definition
      count += 1;
      if (!/\bdepartmentId\b/.test(args)) missing.push(`${relative(root, file)}: callParity(${args.split("\n")[0]}`);
    }
  }
  assert.ok(count > 20, `expected to find the parity calls (found ${count})`);
  assert.deepEqual(missing, []);
});
