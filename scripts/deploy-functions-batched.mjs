/**
 * Deploys the Cloud Functions a few at a time.
 *
 *   node scripts/deploy-functions-batched.mjs --project staging
 *   node scripts/deploy-functions-batched.mjs --project prod --batch-size 10 --pause 90
 *   node scripts/deploy-functions-batched.mjs --project staging --dry-run
 *
 * Every function ships from one source folder, so any change to it makes the
 * Firebase CLI redeploy all of them at once. With 250+ functions that runs into
 * Google's per-minute limits ("Per project mutation requests per minute per
 * region" for Cloud Functions, "Write requests per minute per region" for
 * Cloud Run) and, on staging, its 20 vCPU Cloud Run limit. Deploying them in
 * small batches with a pause between keeps each minute under those limits.
 *
 * Unchanged functions are skipped by the CLI, so a run after a partial failure
 * only redeploys what is still out of date. Batches that fail are retried once
 * at the end; the script exits non-zero if any still fail.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULTS = { batchSize: 10, pauseSeconds: 90, retryPauseSeconds: 180 };

export function parseArgs(argv) {
  const options = { ...DEFAULTS, project: "", dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value`);
      i += 1;
      return value;
    };
    if (arg === "--project") options.project = next();
    else if (arg === "--batch-size") options.batchSize = positiveInt(arg, next());
    else if (arg === "--pause") options.pauseSeconds = nonNegativeInt(arg, next());
    else if (arg === "--retry-pause") options.retryPauseSeconds = nonNegativeInt(arg, next());
    else if (arg === "--dry-run") options.dryRun = true;
    else throw new Error(`Unknown option ${arg}`);
  }
  if (!options.project) throw new Error("--project is required (an alias from .firebaserc, such as staging or prod)");
  return options;
}

function positiveInt(name, value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a whole number of 1 or more`);
  return n;
}

function nonNegativeInt(name, value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number of 0 or more`);
  return n;
}

/** The project id for an alias in .firebaserc; a project id passes through. */
export function resolveProjectId(aliasOrId, firebaserc) {
  return firebaserc?.projects?.[aliasOrId] || aliasOrId;
}

export function chunk(items, size) {
  const batches = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  return batches;
}

export function onlyArgument(batch) {
  return batch.map((name) => `functions:${name}`).join(",");
}

/** The exported function names, read by loading functions/index.js for that project. */
function functionNames(projectId) {
  const result = spawnSync(
    process.execPath,
    ["-e", "process.stdout.write('\\n__NAMES__' + JSON.stringify(Object.keys(require('./index.js'))))"],
    { cwd: path.join(ROOT, "functions"), env: { ...process.env, GCLOUD_PROJECT: projectId }, encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`Could not load functions/index.js (run npm ci in functions first):\n${result.stderr}`);
  }
  const marker = result.stdout.lastIndexOf("__NAMES__");
  if (marker < 0) throw new Error("Could not read the function names from functions/index.js");
  const names = JSON.parse(result.stdout.slice(marker + "__NAMES__".length));
  if (!names.length) throw new Error("functions/index.js exports no functions");
  return names;
}

function deployBatch(project, batch) {
  const result = spawnSync(
    "npx",
    ["firebase", "deploy", "--only", onlyArgument(batch), "--project", project, "--non-interactive"],
    { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"], shell: process.platform === "win32" },
  );
  return result.status === 0;
}

function sleep(seconds) {
  if (seconds > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const firebaserc = JSON.parse(readFileSync(path.join(ROOT, ".firebaserc"), "utf8"));
  const projectId = resolveProjectId(options.project, firebaserc);
  const batches = chunk(functionNames(projectId), options.batchSize);
  const total = batches.reduce((sum, batch) => sum + batch.length, 0);
  console.log(`Deploying ${total} functions to ${projectId} in ${batches.length} batches of up to ${options.batchSize}.`);

  if (options.dryRun) {
    batches.forEach((batch, i) => console.log(`Batch ${i + 1}: ${batch.join(" ")}`));
    return 0;
  }

  let failed = [];
  batches.forEach((batch, i) => {
    console.log(`\n=== Batch ${i + 1} of ${batches.length}: ${batch.join(" ")}`);
    if (!deployBatch(options.project, batch)) failed.push(batch);
    if (i < batches.length - 1) sleep(options.pauseSeconds);
  });

  if (failed.length) {
    console.log(`\n${failed.length} batch(es) failed. Retrying them in ${options.retryPauseSeconds} seconds.`);
    sleep(options.retryPauseSeconds);
    const retry = failed;
    failed = [];
    retry.forEach((batch, i) => {
      console.log(`\n=== Retry ${i + 1} of ${retry.length}: ${batch.join(" ")}`);
      if (!deployBatch(options.project, batch)) failed.push(batch);
      if (i < retry.length - 1) sleep(options.pauseSeconds);
    });
  }

  if (failed.length) {
    console.error(`\nThese functions still failed to deploy:\n${failed.flat().join("\n")}`);
    console.error("Run this script again later; it skips functions that are already up to date.");
    return 1;
  }
  console.log(`\nAll ${total} functions are deployed to ${projectId}.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`deploy-functions-batched: ${error.message}`);
    process.exitCode = 1;
  }
}
