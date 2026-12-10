/**
 * Response performance, accreditation and EMS performance math for the browser.
 *
 * The rules live once, in functions/lib/parity/performance/*.mjs (plain ES modules with no
 * dependencies), and are shared with the Cloud Functions that store the rows and flags these
 * pages read. Import from here in the app.
 */
export * from "../../../functions/lib/parity/performance/index.mjs";
