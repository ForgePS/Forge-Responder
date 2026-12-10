# Market parity plan (December 2026)

FORGE Responder adds the modules a competing fire-service RMS (FireProof) markets that
FORGE lacked: an NFPA 1850 PPE and SCBA product, health and exposure records, fire
investigations, after action reviews, permits and plan review, a controlled substances
ledger, NFPA 1710/1720 response performance with anomaly detection, ISO and CFAI
accreditation reporting, EMS performance dashboards, and a set of AI agents.

The work is split into nine **workstreams**. The shared registration (menus, permissions,
roles, plan modules, Firestore and Storage rules, the functions registry) is already in
place, so each workstream adds files of its own and edits only the places marked for it.

## Shared scaffold (already built)

| What | Where |
|---|---|
| Pages, menu groups, portal pages, lazy loading | `src/data/parityModules.js` |
| Plan modules, permission keys and labels, role defaults, page access | `src/data/parityPermissions.js` |
| Server copy of role defaults (regenerate after role changes) | `node scripts/sync-default-role-permissions.mjs` |
| New plan modules | `ppe`, `investigations`, `aiAgents` (`functions/lib/moduleCatalog.js`, `ADMIN_MODULE_OPTIONS`) |
| Collection prefixes → module | `functions/lib/moduleCatalog.js` `COLLECTION_PREFIX_MODULES` |
| Firestore read rules (one function per workstream, between `BEGIN parity:<ws>` / `END parity:<ws>`) | `firestore.rules` |
| Storage rules (per-workstream block under `parity/{departmentId}/<ws>/…`) | `storage.rules` |
| Callable helpers: caller check, plan check, audit, Claude client, daily AI limits | `functions/lib/parity/common.js` |
| Registration: each `functions/lib/parity/<ws>.js` exports `register(deps)` → `{ exportName: fn }` | `functions/index.js` (bottom) |
| Browser callable/watch helpers | `src/lib/parity/callable.js` |
| Voice-to-text button (browser speech recognition) | `src/components/voice/DictationButton.jsx` |
| Public survey route `/feedback/<token>` | `src/main.jsx`, `src/lib/parity/publicPaths.js` |

### Rules every workstream follows

1. **Writes go through Cloud Functions only.** Firestore rules give the browser read access
   (and only through the workstream's `parity*Readable()` function); `allow write: if false`.
   Each callable checks membership, a permission and the plan module with
   `common.resolveCaller(db, request, { moduleKey, anyOf })`, and writes the record and an
   audit event in one transaction (`common.auditEvent`, into the workstream's own
   `<prefix>AuditEvents` collection).
2. **Collections** live under `departments/<id>/` and start with the workstream's prefix
   followed by a capital letter (`ppeItems`, `scbaFlowTests`, …). Only the prefixes listed
   for your workstream.
3. **Edit only your own files** plus, in shared files, only between your markers:
   - `firestore.rules`: your `parity<Ws>Readable()` function body.
   - `storage.rules`: your `BEGIN/END parity:<ws>` block (paths `parity/{departmentId}/<ws>/…`;
     use `parityMemberCanAny(departmentId, keys)` and `canAccessDepartment`).
   - `functions/lib/parity/<ws>.js` and any `functions/lib/parity/<ws>/` folder.
   - Your pages/components listed below (replace the placeholders), and new files under
     `src/components/<ws>/`, `src/lib/<ws>/`, `src/styles/<ws>.css`.
   Do **not** edit `App.jsx`, `parityModules.js`, `parityPermissions.js`, role files,
   `moduleCatalog.js`, `package.json` or `firestore.indexes.json`. If you need a new
   permission, menu item or index, write it in your workstream report
   (`docs/parity/<ws>.md`) and the integrator adds it. Composite indexes you need go in
   `docs/parity/indexes/<ws>.json` (same shape as `firestore.indexes.json`).
   The few exceptions (an existing page that must link to your module) are named in your
   workstream below; keep those edits small.
4. **Tests**: unit tests for pure logic in `tests/unit/<ws>*.test.mjs` (run with
   `npm run test:unit`), callable tests against the emulators in
   `tests/functions/<ws>.test.mjs`, rules tests in `tests/rules/<ws>.rules.test.mjs`
   (follow `tests/functions/emsMedications.test.mjs` and `tests/rules/emsMedications.rules.test.mjs`).
   List your emulator test files in your report; the integrator adds them to `package.json`.
   Run one with: `npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms "node --test --test-concurrency=1 tests/functions/<ws>.test.mjs"`.
5. **AI**: use `common.anthropicClient(secrets.anthropicApiKey.value())`, `common.structuredJson`
   (JSON-schema output), `common.reserveAiUse`/`releaseAiUse` (daily allowance per feature),
   `common.aiError`. Declare `secrets: [deps.secrets.anthropicApiKey]` on the function.
   Scrub free text with `common.scrubFreeText` before sending it, unless the feature is
   about that text and the department's plan covers it (say which in your report).
   AI output is always a **draft a person reviews**; nothing AI-written is posted,
   submitted or sent without a person's action, and every AI draft records the model.
6. **Look and feel**: reuse the app's existing classes and patterns (see
   `src/pages/EmsMedicationsPage.jsx`, `src/components/ems/`, `src/styles/form-kit.css`).
   Plain, specific wording for firefighters; no marketing language.
7. **Pages** receive `{ onNavigate, permissions, isCreator, personnel, membership, user }`;
   portal pages receive `{ person, membership, user, permissions, isCreator, onNavigate }`.
   Get `departmentId` from `useTenant()` (`src/context/TenantContext.jsx`).
8. Finish with `npx eslint .`, `npm run test:unit`, `npm run build` passing, and a report
   at `docs/parity/<ws>.md`: what was built, collections, callables, permissions used,
   indexes needed, test files, limits and anything left undone. Commit on your branch.

## Workstreams

### 1. `ppe` — PPE & SCBA (NFPA 1850)
Module `ppe`. Prefixes `ppe`, `scba`. Pages `PpePage.jsx` ("PPE & Gear"), `ScbaPage.jsx` ("SCBA"),
portal `components/employee/MyPpe.jsx`. Permissions `viewPpe`, `servicePpe`, `managePpe`.

NFPA 1850 (2025 edition, which consolidated 1851 care and maintenance and 1852 SCBA
selection, care and maintenance). Gear items: coats, pants, helmets, hoods, gloves, boots,
wildland/technical/station wear, and SCBA packs, cylinders and facepieces. Each item: type,
manufacturer, model, serial, size, manufacture date, in-service date, NFPA edition, owner
(member) or station/pool, status (in service, out for service, contaminated, retired),
QR label. Lifecycle events: routine inspection, advanced inspection (at least every 12 months),
routine cleaning, advanced cleaning (at least every 12 months and after exposure), specialized
cleaning, repairs, alterations, contamination (linked to an incident and, when the exposures
workstream records one, an exposure id), retirement (10 years from manufacture for ensembles,
or failed inspection), with photos. Due-date engine and compliance view (overdue advanced
inspections and cleanings, items reaching retirement). Assign/reassign gear to members with
history. Independent Service Provider support: service providers directory, work orders
(batch of items sent out, items returned with findings), per-item service charges and
invoices for billing, "verified ISP" flag. SCBA: annual flow tests (posi-check),
cylinder hydrostatic tests (every 5 years for composite; service life 15 years), facepiece
fit tests per member (annual), pack assignment to apparatus seats, out-of-service tracking.
My PPE (portal): my assigned gear, what's due, report damage or contamination.

### 2. `exposures` — Health & exposure records
Module `personnel`. Prefixes `exposure`, `healthRecord`. Page `ExposureRecordsPage.jsx`
("Health & Exposure"), portal `components/employee/MyExposures.jsx`. Permissions
`reportExposure` (own), `viewExposureRecords`, `manageExposureRecords`.

Exposure records: fire smoke/products of combustion, hazardous materials (chemical, CAS
number), bloodborne/airborne pathogens, carcinogens, noise, heat, PFAS from gear,
other. Fields: member, incident (NERIS report link or incident number), date/time,
duration, location, route of exposure, PPE worn and its condition, SCBA in use, decon done
(on-scene gross decon, shower within the hour), symptoms, medical evaluation, follow-up
actions and due dates, supervisor review, documents. Members log their own exposures from
the portal (and see only their own); officers/health-safety see all. Health records:
annual physicals (NFPA 1582), fitness evaluations, cancer screenings, vaccinations,
respirator medical clearances, with due dates. Export a member's full exposure history (PDF
or CSV) for presumptive-cancer claims. Confidential: rules must keep these out of everyone
without view permission; members' own via callables. Link gear contamination: accept a
list of gear item ids on the exposure record (the PPE workstream reads `exposureId`).

### 3. `incidentReviews` — Fire investigations and after action reviews
Investigations: module `investigations`, prefix `fireInvestigation`, page
`FireInvestigationsPage.jsx`, permissions `viewInvestigations`, `manageInvestigations`.
AARs: module `nerisFireReports`, prefix `afterAction`, page `AfterActionReviewsPage.jsx`,
permissions `viewAfterActionReviews`, `manageAfterActionReviews`.

Investigations (NFPA 921 / 1033): case file linked to the NERIS report, assigned
investigators, status (open, pending lab, referred to law enforcement, closed), scene
details, origin area and point, ignition source, first fuel ignited, ignition sequence,
cause classification (accidental, natural, incendiary, undetermined), hypotheses tested,
evidence log with chain of custody (each hand-off: from, to, date, purpose, seal number),
photo log, witness/interview log, lab submissions, arson referral, narrative with voice
dictation (`DictationButton`), printable case report. Pre-fill from the NERIS report's
fire module (cause, area of origin, heat source) and push nothing back automatically.

After action reviews: start one from a NERIS report; participants (members), a guided
review (what was supposed to happen, what happened, why there was a difference, what to
sustain, what to improve), timeline built from the report's unit times, action items with
owner, due date and status, publish to the department. **AI-facilitated**: participants
answer short prompts (typed or dictated) on their own; Claude merges them with the
report's facts into a draft AAR (themes, timeline, sustains, improves, suggested action
items) that the facilitator edits and publishes. A participant who isn't a manager can
add their own input to a review they are listed on.

### 4. `permits` — Permits and plan review
Module `inspections`. Prefixes `permit`, `planReview`. Pages `PermitsPage.jsx`,
`PlanReviewPage.jsx`. Permissions `viewPermits`, `managePermits`, `viewPlanReviews`,
`reviewPlans`; members with `editInspections` may also process (server accepts it).

Permits (IFC section 105): permit types (operational and construction, configurable per
department with fee, term and required inspections), applications (applicant, occupancy
link from the Occupancies master, description, documents), review → approve/deny,
fee (reuse the inspection fee schedule where it fits; record payment), issue with permit
number and printable permit, conditions, expiration and renewal reminders, revoke,
required inspection linked to the inspections module (create an inspection request; see
`src/lib/inspections/`). Plan review: submittal (project, address/occupancy, type: new
construction, tenant finish, sprinkler, fire alarm, suppression, hood, site/access, other),
plan sets uploaded (PDF), assigned reviewer, review cycles with comments tied to sheet and
code section (link to the Code Library), outcome per cycle (approved, approved with
conditions, revise and resubmit, denied), letters, turnaround times, acceptance inspection
at the end. Dashboards: open applications, permits expiring, plan reviews by age.

### 5. `controlledSubstances` — Controlled substances ledger (EMS E5)
Module `emsManagement`. Prefix `emsControlled`. Page `ControlledSubstancesPage.jsx`.
Permissions `viewControlledSubstances`, `useControlledSubstances`, `manageControlledSubstances`.
Read `docs/ems/REPOSITORY_DISCOVERY.md` (E5 row), `docs/ems/IMPLEMENTATION_REPORT.md`
(E4 section) and `functions/lib/emsMedications/`, `functions/lib/emsInventory/` first.

A separate, append-only ledger for Schedule II–V medications (E4 refuses them on the
supply ledger): safes/containers (vault, unit box, drug bag) with seal numbers; receiving
(with DEA Form 222 / CSOS reference for Schedule II), transfers between containers,
administration (linked to a patient care report id when there is one), waste with a second
person witnessing, returns, expired/damaged removal; shift counts and seal checks with two
signatures; discrepancies opened automatically when a count doesn't match, with
investigation and resolution; each ledger record hash-chained to the previous one (tamper
evidence); witness attestation by a second signed-in member (re-authenticated recently:
check `auth_time` within 5 minutes on the witness's own callable), never the same person;
reports: running balance per container and lot, usage by medication and unit, waste
report, discrepancy report, DEA biennial inventory. Medications come from the E4 catalog
(`controlledSchedule` set).

### 6. `performance` — Response performance, accreditation and ISO, EMS performance, my records
Module `analytics` (ISO training: `training` data; EMS: `ems` data). Prefixes
`responsePerf`, `accreditation`. Pages `ResponsePerformancePage.jsx`,
`AccreditationReportsPage.jsx`, `EmsPerformancePage.jsx`; portal
`components/employee/MyIncidentResponses.jsx`. Permissions `viewResponsePerformance`,
`viewAccreditationReports`, `viewEmsPerformance`. Allowed edits outside your files:
fix the two known bugs in `src/lib/neris/analytics.js` / `src/pages/NerisAnalyticsPage.jsx`
(call-processing compliance always 100%; casualties always 0) and add hours totals to the
portal's My Training panel in `src/pages/EmployeePortalPage.jsx` (keep that edit small).

Response performance from NERIS reports (and CAD times where present): NFPA 1710 (career:
alarm handling 64 s at 90% / 106 s for high-priority, turnout 60 s EMS / 80 s fire, first
engine travel 240 s, full first alarm 480 s) and NFPA 1720 (volunteer/combination: staffing
and response time by demand zone: urban 15 staff in 9 min 90%, suburban 10 in 10 min 80%,
rural 6 in 14 min 80%, remote by travel distance), configurable benchmarks per department,
90th percentiles by station, unit, shift, hour, call type and district, trend lines.
**Response time anomaly detection**: flag incidents whose segment times are far outside
the department's own distribution (robust z-score on log time per segment and station,
seasonal by hour), missing or impossible timestamps (out of order, negative, over 2 hours),
and units drifting worse over weeks (rolling 90th percentile change); a scheduled job
stores flags; a page lists them with a reason, and an optional Claude explanation of a
flagged pattern. Standards of cover / CFAI: baseline vs benchmark tables per CFAI format,
risk categories, concentration/distribution, effective response force. ISO FSRS report from
training records: company training (16 h/member/month, 192 h/yr), facilities training
(18 h/yr), officer (12 h), driver/operator (12 h), hazmat (6 h), recruit (240 h); credit
estimate and gaps per member. CFAI accreditation exhibit export. EMS performance: response
times for EMS calls, PCR completion times (closed within 24 h), QA review rates and
outcomes (from `pcrs/*/qaReviews`), protocol compliance indicators where the data allows
(cardiac arrest, STEMI, stroke, trauma scene times), refusals. My Incident Responses
(portal): incidents the member responded to (unit/crew lists on NERIS reports), with
role, times and counts by type.

### 7. `reportAgents` — NERIS report agent, embedded chatbot, voice narratives, dispatch audio
Module `aiAgents`. Prefixes `aiAgent`, `dispatchAudio`. Page `DispatchAudioPage.jsx`.
Permissions `useAiAgents`, `transcribeDispatchAudio`. Allowed edits outside your files:
`src/components/neris/` and `src/pages/NerisFireReportsPage.jsx` (add the agent panel
and dictation to the narrative), `src/components/pcr/` narrative field (dictation only),
and a launcher in the app shell is **not** yours (the Forge AI page already exists).

NERIS report agent: a chat panel beside the NERIS report editor. The firefighter describes
the call in plain words (typed or dictated); Claude asks only for what's missing, and
proposes field values as structured patches against the report model
(`src/lib/neris/reportModel.js`, value sets in `src/data/neris`), with each proposal
shown and accepted or rejected by the member before it is applied to the draft. It never
submits. RMS-embedded chatbot: the same agent answers questions about the open report and
NERIS rules (reuse the Forge AI NERIS validation knowledge in `functions/lib/forgeAi`).
Voice-to-text: add `DictationButton` to the NERIS narrative, the ePCR narrative and notes.
Dispatch audio transcription: upload a dispatch recording (or fetch one an Active911 alert
links to, if present), transcribe with Google Cloud Speech-to-Text v2 (the functions'
service account; add `@google-cloud/speech` to `functions/package.json` and note it in
your report since `package.json` changes go through the integrator — functions/package.json
is yours), store the transcript with timestamps, have Claude extract units, times, address,
nature and key events, and start a NERIS draft from it (as the agent's proposals).
Audio under `parity/{departmentId}/reportAgents/…` in Storage.

### 8. `aiStudio` — Monthly board reports, automated document capture, AI incident summary videos
Module `aiAgents`. Prefixes `boardReport`, `docCapture`, `incidentVideo`. Pages
`BoardReportsPage.jsx`, `DocumentCapturePage.jsx`, `IncidentVideosPage.jsx`.
Permissions `viewBoardReports`, `manageBoardReports`, `useAiAgents`.

Board reports: pick a month; the server gathers department figures (incident counts by
type, response times, EMS volume, training hours, inspections done and violations,
fleet out-of-service days, hydrant work, notable incidents) from existing collections;
Claude writes a chief's report to the governing board (executive summary, sections,
highlights, concerns, comparisons with last month and last year); charts rendered in the
page; editable; print/PDF; publish with version history. Document capture: upload a photo
or PDF of a paper record (training sign-in sheet, certification card, inspection form,
apparatus check sheet, receipt, hydrant test form); Claude (vision) classifies it and
extracts fields into a proposed record of the right type; a person reviews, fixes and
files it, which creates the record through the target module's existing service or a
note when no writer exists. Incident summary videos: from a NERIS report, Claude writes a
short narrated script (scenes: dispatch, arrival, actions, outcome, lessons) with no
names or patient details; the page plays it as an animated briefing (map of the address,
unit timeline, key facts, captions) with the browser's speech synthesis, and records it
to a WebM file with `MediaRecorder` + canvas capture for download. Store the script and
scene plan; no third-party video service.

### 9. `engagement` — Culture Check agents and community feedback agent
Module `aiAgents`. Prefixes `culture`, `communityFeedback`. Pages `CultureCheckPage.jsx`,
`CommunityFeedbackPage.jsx`, `CommunityFeedbackSurveyPage.jsx` (public, `/feedback/<token>`),
portal `components/employee/MyCheckIn.jsx`. Permissions `viewCultureInsights`,
`manageCultureCheck`, `viewCommunityFeedback`, `manageCommunityFeedback`.

Culture Check: the chief opens a check-in round (who's invited, dates); each invited
member has a short stay-interview conversation with an AI interviewer in the portal
(six areas: leadership and trust, communication, workload and staffing, training and
growth, wellness and mental health, belonging and morale); answers are stored so that no
one in the department can read an individual's answers (rules: `cultureInterviews` not
readable; only `cultureRounds`, `cultureSummaries`, `cultureSettings` are); Claude
summarizes across a round only when at least 5 members have finished (anonymity floor),
scoring each area, quoting nothing identifiable, and suggesting leadership actions; trends
across rounds. Members can see and delete their own answers until the round closes.
Community feedback: after an incident (fire or EMS) a survey invitation goes by SMS
(Twilio) or email (Resend) to the person the department chooses (sending is a staff
action or a rule the manager switches on; never automatic without the setting; respect
opt-outs and the demo guard in `functions/lib/demoGuard.js`); the public page at
`/feedback/<token>` shows a short survey and an optional AI follow-up conversation
(polite, two or three questions at most), with a public `onRequest` or unauthenticated
callable that validates the token; staff see responses, sentiment, themes and an AI
summary, and can reply. Tokens are single-use-per-survey, expire, and reveal nothing
about the incident beyond the date and type.

## Integration (after the workstreams)

The integrator merges each branch, adds requested indexes, permissions, menu items and
`package.json` test entries, runs every suite, and updates `README.md`'s module list.
