/**
 * Reads a NEMSIS v3.5 StateDataSet (StateDataSet_v3.xsd) into plain data:
 *   - state:            sState.01 (the state's ANSI code, e.g. "28" for Mississippi)
 *   - requiredElements: sElement.01, the elements the state requires (beyond the national rules)
 *   - emsCustomElements / demCustomElements: seCustomConfiguration / sdCustomConfiguration, the state's custom
 *     elements with their values, accepted NV and PN codes
 *   - agencies:         sAgencyGroup (state agency ID, number, name)
 *   - facilities:       sFacilityGroup (facility type and each facility's name and code)
 *   - procedures / medications counts from sConfiguration
 *
 * NEMSIS v3.5 requires software to configure itself from the StateDataSet automatically; this is the reader for that.
 * The file holds no patient data. Parsing uses SaxonJS (already used for the Schematron); no new dependency.
 */
const SaxonJS = require("saxon-js");

const NEMSIS_NS = "http://www.nemsis.org";

const CUSTOM = (prefix) => `
  for $g in //nem:${prefix}.CustomGroup return map{
    'id': string($g/@CustomElementID),
    'title': string($g/nem:${prefix}.01),
    'nemsisElement': string($g/nem:${prefix}.01/@nemsisElement),
    'definition': string($g/nem:${prefix}.02),
    'dataType': string($g/nem:${prefix}.03),
    'recurrence': string($g/nem:${prefix}.04),
    'usage': string($g/nem:${prefix}.05),
    'values': array{ for $v in $g/nem:${prefix}.06 return map{
      'code': string($v), 'nemsisCode': string($v/@nemsisCode), 'description': string($v/@customValueDescription) } },
    'nv': array{ for $v in $g/nem:${prefix}.07 return string($v) },
    'pn': array{ for $v in $g/nem:${prefix}.08 return string($v) },
    'correlationId': string($g/nem:${prefix}.09)
  }`;

const EXTRACT = `
serialize(map{
  'root': local-name(/*),
  'namespace': namespace-uri(/*),
  'state': string((//nem:sState.01)[1]),
  'requiredElements': array{ for $e in //nem:sElement.01[not(@NV)] return normalize-space(string($e)) },
  'emsCustomElements': array{ ${CUSTOM("seCustomConfiguration")} },
  'demCustomElements': array{ ${CUSTOM("sdCustomConfiguration")} },
  'agencies': array{ for $a in //nem:sAgencyGroup return map{
    'stateId': string($a/nem:sAgency.01), 'number': string($a/nem:sAgency.02), 'name': string($a/nem:sAgency.03) } },
  'facilities': array{ for $g in //nem:sFacilityGroup return map{
    'type': string($g/nem:sFacility.01),
    'facilities': array{ for $f in $g/nem:sFacility.FacilityGroup return map{
      'name': string($f/nem:sFacility.02), 'code': string($f/nem:sFacility.03) } } } },
  'procedureCount': count(//nem:sConfiguration.ProcedureGroup),
  'medicationCount': count(//nem:sConfiguration.MedicationGroup)
}, map{ 'method': 'json' })`;

class StateDataSetError extends Error {
  constructor(message) {
    super(message);
    this.name = "StateDataSetError";
    this.code = "invalid-state-data-set";
  }
}

/**
 * @param {string} xml a StateDataSet document
 * @returns {{ state: string, requiredElements: string[], emsCustomElements: object[], demCustomElements: object[],
 *   agencies: object[], facilities: object[], procedureCount: number, medicationCount: number }}
 */
function parseStateDataSet(xml) {
  const text = String(xml || "").replace(/^﻿/, "");
  if (!text.trim()) throw new StateDataSetError("The StateDataSet file is empty.");
  // No DTDs or entities: a StateDataSet never needs them, and refusing them rules out entity expansion.
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new StateDataSetError("The StateDataSet file can't contain a DOCTYPE.");
  let parsed;
  try {
    const doc = SaxonJS.XPath.evaluate("parse-xml($s)", null, { params: { s: text } });
    parsed = JSON.parse(SaxonJS.XPath.evaluate(EXTRACT, doc, { namespaceContext: { nem: NEMSIS_NS } }));
  } catch {
    throw new StateDataSetError("The StateDataSet file isn't well-formed XML.");
  }
  if (parsed.root !== "StateDataSet" || parsed.namespace !== NEMSIS_NS) {
    throw new StateDataSetError("That file isn't a NEMSIS StateDataSet.");
  }
  if (!/^\d{2}$/.test(parsed.state)) throw new StateDataSetError("The StateDataSet has no state code (sState.01).");
  const tidy = (list) => list.map((c) => ({ ...c, correlationId: c.correlationId || "" }));
  return {
    state: parsed.state,
    requiredElements: [...new Set(parsed.requiredElements.filter(Boolean))].sort(),
    emsCustomElements: tidy(parsed.emsCustomElements),
    demCustomElements: tidy(parsed.demCustomElements),
    agencies: parsed.agencies,
    facilities: parsed.facilities,
    procedureCount: parsed.procedureCount,
    medicationCount: parsed.medicationCount,
  };
}

/** Small summary that fits on a Firestore document (agency and facility lists can be very long). */
function stateDataSetSummary(parsed) {
  return {
    state: parsed.state,
    requiredElements: parsed.requiredElements,
    emsCustomElements: parsed.emsCustomElements,
    demCustomElements: parsed.demCustomElements,
    agencyCount: parsed.agencies.length,
    facilityCount: parsed.facilities.reduce((n, g) => n + g.facilities.length, 0),
    facilityTypeCount: parsed.facilities.length,
    procedureCount: parsed.procedureCount,
    medicationCount: parsed.medicationCount,
  };
}

module.exports = { parseStateDataSet, stateDataSetSummary, StateDataSetError };
