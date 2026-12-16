/**
 * Every Storage folder that holds one department's uploads (pure: used by the Creator
 * Console export and usage in platformConsole.js). Each ends in "/" so
 * "parity/abc/" never matches "parity/abcd/...". Keep in step with storage.rules:
 * departments/{d}/** (main app), parity/{d}/** (parity modules: PPE, exposures and
 * member health records, investigations/AARs, permits, controlled substances,
 * accreditation exhibits, dispatch audio, AI studio captures), and the per-feature
 * upload folders keyed by department first.
 */
const DEPARTMENT_FILE_ROOTS = ["departments", "parity", "helpDesk", "formImports", "formSubmissionPhotos", "pcrFiles"];

function departmentFilePrefixes(departmentId) {
  const id = String(departmentId || "");
  if (!id || id.includes("/")) throw new Error(`Invalid department id: ${JSON.stringify(departmentId)}`);
  return DEPARTMENT_FILE_ROOTS.map((root) => `${root}/${id}/`);
}

module.exports = { DEPARTMENT_FILE_ROOTS, departmentFilePrefixes };
