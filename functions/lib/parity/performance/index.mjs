/**
 * Response performance, accreditation (ISO, CFAI) and EMS performance math, in one place.
 *
 * Plain ES modules with no dependencies, used by:
 *   - Cloud Functions: functions/lib/parity/performance/service.js loads this file with
 *     `await import()` (CommonJS can import ES modules) for the nightly job and callables;
 *   - the browser: src/lib/performance/index.js re-exports it, so the pages aggregate the
 *     stored rows under any filter with exactly the same rules;
 *   - unit tests: tests/unit/performance*.test.mjs.
 */
export * from "./stats.mjs";
export * from "./settings.mjs";
export * from "./incidents.mjs";
export * from "./compliance.mjs";
export * from "./anomalies.mjs";
export * from "./cfai.mjs";
export * from "./iso.mjs";
export * from "./ems.mjs";
export * from "./members.mjs";
