# Workstream `performance`: response performance, accreditation and EMS performance

Response Performance (NFPA 1710/1720, response time flags), Accreditation & ISO (CFAI
Standards of Cover tables, ISO training credit), EMS Performance, the portal's My Incident
Responses, and hours totals in the portal's My Training panel.

## What was built

**Shared math** (`functions/lib/parity/performance/*.mjs`, plain ES modules). The browser
imports it through `src/lib/performance/index.js`; Cloud Functions load it with
`await import()`. Nothing in it touches Firestore, so it is all unit tested.

| File | What it does |
| --- | --- |
| `stats.mjs` | Nearest-rank percentiles, median, MAD, robust z, share within a limit |
| `settings.mjs` | NFPA 1710 (2020) defaults: alarm processing 64 s at 90% (106 s at 95%), turnout 60 s EMS / 80 s fire, first engine travel 240 s, full first alarm travel 480 s. NFPA 1720 demand zones (urban 15 staff / 9 min / 90%, suburban 10 / 10 / 80%, rural 6 / 14 / 80%, remote 4 by distance). ISO FSRS item 581 targets (company 192 h, 16 a month; facilities 18; officer 12; driver 12; hazmat 6; recruit 240). CFAI risk rules and benchmarks. `normalize*Settings()` clamps everything a department changes |
| `incidents.mjs` | One NERIS report becomes one row: segment times (alarm processing, turnout, travel, dispatch to arrival, call to arrival, scene), per-unit times, first unit, first engine, effective response force travel, staff on scene over time (crew list, or staffing rules by apparatus type), shift (department rotation, shift-change hour), district (Heat Zone), demand zone, priority, problems (out of order, identical to the second, over 2 h, wrong date) and missing times. Rows carry no address, narrative or names other than the crew list |
| `compliance.mjs` | Filters, 90th-percentile breakdowns by station, unit, shift, hour, day, call type, district, zone, priority; trends by week or month; NFPA 1710 and 1720 results. Nothing measured means `null`, never 0% or 100% |
| `anomalies.mjs` | Response time flags: impossible timestamps, missing times the department usually records (60%+ of incidents), outliers (robust z of log seconds against the same segment + station + 6-hour block, falling back to station, then department; at least 20 comparable times; must also differ by 20 s and 25%; a MAD floor stops "everyone takes exactly 45 s" from flagging 46 s), and drift (a unit's or the dispatch center's 90th percentile over the last 8 weeks against the 8 before, with a rolling 4-week series for the chart). Stable ids so reviews survive later runs |
| `cfai.mjs` | Risk classification (first matching rule on the NERIS type, optional alarm level), baseline against benchmark per program/risk/year, distribution (1st-due travel by station), concentration (ERF travel by district), call volume |
| `iso.mjs` | ISO roster (inactive and administrative members left out; officer, driver/operator and recruit roles), hours per category from approved/locked training records only, monthly company hours, gaps, on-track for the year so far, credit estimate out of 9. Credited-hour math mirrors `src/lib/training/trainingHours.js` (a unit test keeps them identical) |
| `ems.mjs` | One PCR becomes a PHI-free row (times, emergent, disposition, refusal, clinical group, documented-care indicators, posting time, QA outcome and missed checklist items). `emsPerformance()`: EMS response/turnout, posted within 24 h, overdue drafts, QA reviewed / returned, time to first review, cardiac arrest (resuscitation attempted, ROSC), STEMI (12-lead, aspirin), stroke (glucose, stroke scale), scene time for STEMI/stroke/trauma, refusals, by unit. Percentages need 5+ reports; counts 1-4 show as "<5" |
| `members.mjs` | A member's incidents from crew lists (by personnel id, or exact name for crew lines saved without one, marked "by name"), with unit, role, unit times, counts by call type, role, unit and month, hours on scene |

**Server** (`functions/lib/parity/performance.js`, `functions/lib/parity/performance/service.js`)

| Export | Who | What |
| --- | --- | --- |
| `performanceNightly` | schedule, 03:15 America/Chicago | Every active department: incident rows + flags + summary (module `analytics` or `nerisFireReports`), EMS rows (`ems`), ISO years (`analytics`) |
| `performanceRefresh` | `manageResponsePerformance` or `manageHeatZoneSettings`, module `analytics` | Same, now; once a minute at most; audited |
| `performanceSaveSettings` | same | `section: "response"` or `"accreditation"`; clamped; versioned; audited in the same transaction |
| `performanceReviewAnomaly` | same | Mark reviewed, dismiss (a reason is required) or reopen; audited in the same transaction |
| `performanceExplainAnomaly` | `viewResponsePerformance` or a manager | Claude explains a flag (`MODELS.fast`, structured JSON, `reserveAiUse` 100 a day, allowance returned on failure). Sends segment statistics and the incident's relative times only, no names, addresses or narrative. Stored on the flag as `explanation` with `draft: true`, model, who asked and when; audited with the model |
| `performanceMyResponses` | any member, module `nerisFireReports` | The caller's incidents for a year (users doc `personnelId`); works out rows live when the nightly job hasn't run yet |
| `performanceMyTrainingHours` | any member, module `training` | The caller's credited hours: this year, last 12 months, last year, pending approval, by ISO category |

**Collections** (`departments/<id>/`, written only by these functions)

| Collection | Contents | Read by (rules) |
| --- | --- | --- |
| `responsePerfRows/<YYYY-MM>-<n>` | Up to 300 incident rows per doc, by month, 60 months kept; only changed chunks rewritten (hash) | `viewResponsePerformance` or `viewAccreditationReports`, module `analytics` |
| `responsePerfAnomalies/<flagId>` | Flags with status `open` / `reviewed` / `dismissed` / `resolved` (auto when no longer found) | same |
| `responsePerfMeta/state` | Last run, filter options, last-12-month summary, flag counts | same |
| `responsePerfSettings/main` | Benchmarks, zones, staffing, flag thresholds | same |
| `responsePerfEmsRows/<YYYY-MM>-<n>`, `responsePerfEmsMeta/state` | EMS rows (24 months) | `viewEmsPerformance`, module `ems` |
| `accreditationSettings/main` | ISO targets/points/role patterns, CFAI risk rules and benchmarks | `viewAccreditationReports`, module `analytics` |
| `accreditationIsoYears/<YYYY>` | ISO report for this year and last | same |
| `responsePerfAuditEvents` | Refresh, settings, review, AI explanation events | managers |

Storage: `parity/<dept>/performance/**` is readable by `viewAccreditationReports` and not
writable; nothing is stored there yet (exhibits are generated in the browser).

**UI**

- `src/pages/ResponsePerformancePage.jsx`: tabs Overview (NFPA 1710 cards, NFPA 1720
  zone table, 90th-percentile bars, trend line with benchmark), Breakdown (any segment by
  any dimension; bars, hour-of-day columns, table; click a bar to filter), Flags (filter by
  status/kind, mark reviewed, dismiss with reason, reopen, Explain with AI shown as a
  labelled draft with the model), Incidents (table, problems, unit detail), Settings
  (managers). Filters: date presets/custom, station, unit, shift, call type, district,
  demand zone, priority. CSV, Excel (NFPA 1710, 1720, breakdown, incidents, flags), print.
  "Update now" for managers.
- `src/pages/AccreditationReportsPage.jsx`: Standards of Cover tables per program and risk
  with year columns, distribution, concentration, call volume; CFAI exhibit workbook and
  print. ISO training: credit estimate, category table, member table with gaps
  (red = behind for the year so far, amber = short but on track), filters, Excel, print.
  Settings for managers (ISO targets, role patterns, CFAI benchmarks, risk rules).
- `src/pages/EmsPerformancePage.jsx`: metric cards, protocol indicators, response by unit,
  unit table, QA checklist misses; date and unit filters; CSV, Excel, print.
- `src/components/employee/MyIncidentResponses.jsx`: year, counts, bars by call type /
  role / month, incident table, CSV, print.
- `src/components/performance/MyTrainingHours.jsx` is shown at the top of the portal's
  My Training panel (`src/pages/EmployeePortalPage.jsx`: one import, one line).
- Charts are inline SVG / CSS like the rest of the app (`PerfUi.jsx`); styles in
  `src/styles/performance.css` with `--rms-*` tokens.

**NERIS Analytics fixes** (`src/lib/neris/analytics.js`, `src/pages/NerisAnalyticsPage.jsx`).
The two bugs named in the plan were already partly fixed on the base branch (no
received-to-dispatch fallback; casualty field names). Remaining causes fixed here:

- Call processing still read near 100% where the CAD import copies the received time into
  dispatched: identical times recorded to the second are now "copied", left out, and
  counted (`copiedCallProcessing`, shown on the page). Minute-precision times still count,
  since under a minute is real. Benchmark 60 s → 64 s (NFPA 1710 2020).
- Casualties and loss read 0 when typed as "1,200" or "$25,000": `enteredNumber` now
  accepts `$`, commas and spaces, and ignores negative numbers.

## Requests for the integrator

**Permissions** (`src/data/parityPermissions.js`)

- New `manageResponsePerformance`: "Manage response performance (refresh, benchmarks,
  review flags) and accreditation settings". Suggest `fireChief` (via `ALL`) and
  `battalionChief`. Until it exists the server and UI also accept
  `manageHeatZoneSettings`.
- Consider adding `viewResponsePerformance` to the module's "Accreditation & ISO" entry, or
  note that accreditation viewers can read `responsePerf*` (needed for the CFAI tables).

**Test scripts** (`package.json`)

- `test:functions`: add `tests/functions/performance.test.mjs`
- `test:rules`: add `tests/rules/performance.rules.test.mjs` (uses the Firestore and
  Storage emulators; `test:rules` already starts both)
- Unit tests are picked up by `test:unit` (`tests/unit/performance*.test.mjs`;
  `tests/unit/performanceFixtures.mjs` is a helper, not a test).

**Indexes**: no composite indexes. `docs/parity/indexes/performance.json` asks for field
overrides that turn off indexing on the large row arrays (`responsePerfRows.rows`,
`responsePerfEmsRows.rows`, `responsePerfAnomalies.series`, `accreditationIsoYears.members`):
optional, saves index writes.

## Tests

- `tests/unit/performanceCore.test.mjs`: stats, rows (segments, per unit, staffing,
  copied/out-of-order/too-long/wrong-date times, missing times, voided), shift rotation,
  NFPA 1710 (priority exclusions, configurable benchmarks), NFPA 1720, breakdowns,
  trends, filters, CFAI, My Incident Responses.
- `tests/unit/performanceAnomalies.test.mjs`: quiet department, slow turnout flagged,
  baseline-only history, too few samples, MAD of 0, impossible timestamps, missing times
  (and not flagged when nobody records the time), drift, thresholds from settings.
- `tests/unit/performanceIsoEms.test.mjs`: credited hours identical to the Training
  module, ISO categories, roster, report, prorating, member hours; EMS rows without
  PHI, indicators, small-cell rule.
- `tests/unit/performanceNerisFixes.test.mjs`: the two NERIS Analytics fixes; CSV quoting
  and formula defusing.
- `tests/functions/performance.test.mjs` (13 tests, emulators): register, refresh
  permissions/module/throttle/storage/audit, unchanged chunks not rewritten, review
  surviving runs, auto-resolve, settings, AI explanation with a fake client (draft, model,
  nothing personal sent, allowance used and returned), My Incident Responses (live and
  stored, unlinked, other department, module off), My Training hours, EMS and ISO
  storage, nightly skipping archived departments.
- `tests/rules/performance.rules.test.mjs` (9 tests): reads per permission and module,
  EMS by the EMS module, audit for managers, no browser writes, Storage.

All passed: `npx eslint .`, `npm run test:unit`, `npm run build`, and both emulator files
(run on separate ports with a scratch config).

## Limits and not done

- Times in NERIS reports are often minute precision; segments under a minute then show
  as 0 or 60 s, and a copied time can only be told apart when seconds were recorded.
- Staff on scene comes from report crew lists; units without crew use the staffing rules
  (default 2). NFPA 1720 "remote" is judged on staff assembled at all (no travel
  distance is stored).
- Districts (concentration, NFPA 1720 zones by district) need Heat Zone to have run.
- ISO estimate is a planning figure: pre-fire planning inspections and facility ownership
  aren't counted; recruit hours count the first year from hire date.
- EMS rows read PCRs by `createdAt` (ISO string) from the last 24 months; QA history is
  read only for reports with a QA decision (comment-only threads aren't).
- The AI explanation is on demand only; no batch explanations. Flags beyond 1,000 new
  per run are not stored (logged in the run result).
- UI was checked with lint and a production build, not in a browser session against real
  data.
