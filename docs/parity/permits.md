# Parity workstream `permits`: permits and plan review

Module `inspections`. Pages `src/pages/PermitsPage.jsx` ("Permits") and
`src/pages/PlanReviewPage.jsx` ("Plan Review") replace the placeholders.

## What was built

### Permits (IFC 105)
- **Permit types** per department: name, operational or construction, description, term
  in days (0 = no set expiration), fee (none, flat amount, or a line from the inspection
  fee schedule `inspectionFeeSchedules`), required inspection types, default conditions,
  active or archived. A list of common IFC 105.5 / 105.6 types fills the form as a starting point.
- **Settings** (`permitSettings/main`): application and permit number prefixes, padding,
  reminder days before expiry (up to 4, default 30 and 7), time zone, issuing official
  and title, permit footer.
- **Applications**: applicant and contractor contacts, linked occupancy (address and name
  copied from `occupancies`) or a typed address, description, requested start and end
  dates, documents. Numbered `PA-YYYY-NNNN` from a server counter in the same transaction.
- **Review**: start review, approve or deny (deny needs a reason), conditions (edited
  until issue; type defaults copied on create), fee set from the type or changed by hand
  with a reason, payments (cash, check, card, ACH, online, other), void a payment with a
  reason, waive the fee with a reason. Fee status and balance are kept on the record.
- **Required inspections**: when staff request them (in review, approved or issued), the
  server creates inspections in the Inspections module with the
  Admin SDK, in the app's inspection shape (see "Inspection records" below), linked back
  to the permit. Issue is refused until the fee is settled and every required inspection
  type has a completed inspection with a result starting "Pass".
- **Issue**: permit number `FP-YYYY-NNNN` from the counter, effective date, expiration
  from the term (or the operational end date if sooner), issuing official.
- **Revoke** (reason), **withdraw** (reason), **renew** (a new application copying the
  permit; issuing it links both ways: `renewalId` / `renewedById`).
- **Expiration and reminders**: scheduled job `permitsDailyExpirations` (every day 06:15
  America/Chicago) marks issued permits past `expiresOn` as expired and sends each
  configured reminder once, as in-app notifications (`departments/{d}/notifications`,
  ids `NTF-PRM-…`) to members whose `memberGrants` have `managePermits`.
- **Printables** (`src/lib/permits/permitPrint.js`, opened in a print window; "Save as
  PDF" makes the PDF): the permit, the approval / denial letter, and the fee receipt.
- **Dashboard**: open applications, waiting to be issued, active permits, expiring in 30
  days, fees due; tables of open applications (oldest first) and permits expiring.

### Plan review
- **Submittals**: project name and type (new construction, tenant finish, sprinkler,
  alarm, special suppression, hood, site/fire access, other), applicant, contractor,
  occupancy or address, valuation, building permit number, optional link to a fire
  construction permit. Numbered `PR-YYYY-NNNN` from a server counter.
- **Plan sets**: PDFs (up to 100 MB) uploaded to Storage per cycle, then recorded by the
  callable after checking the object's size, type and `uploadedBy` metadata.
- **Reviewer**: assign yourself or a person from personnel.
- **Review cycles** (`planReviewCycles`, `{submittalId}_C{n}`): received date, target
  date from the department's turnaround target (per project type if set), comments.
- **Comments**: sheet, detail, discipline, required or advisory, text, and a cited code
  section from the Code Library (`codeNodes` / `codePublications` via the department's
  enabled publications, or the citation held from the Code Library page) or a typed
  section. Resolve with the applicant's response and resolution, reopen. Open comments
  carry to the next cycle.
- **Outcome per cycle**: approved, approved with conditions, revise and resubmit, denied.
  Required open comments block approval. The decision snapshots the letter onto the
  cycle (comments, conditions, plan sets, reviewer, footer) so a reprint never changes.
- **Letters**: one per decided cycle, printable any time.
- **Turnaround**: days from receipt to decision per cycle, on time or late against the
  target; dashboard shows average and 90th percentile, plan reviews by age (0–7, 8–14,
  15–30, over 30 days), past target, and waiting on the applicant.
- **Resubmittal** opens the next cycle. **Withdraw** with a reason.
- **Acceptance inspection**: after approval, creates an inspection in the Inspections
  module linked to the submittal (type from settings or chosen each time).

## Collections (all under `departments/{d}/`, read-only to the browser)
`permitTypes`, `permitRecords`, `permitSettings`, `permitCounters`, `permitAuditEvents`,
`planReviewSubmittals`, `planReviewCycles`, `planReviewComments`, `planReviewSettings`,
`planReviewCounters`, `planReviewAuditEvents`.

Also written by the server: `inspections` (+ `inspectionAuditEvents`) and `counters/inspection-YYYY`
(the Inspections module's own counter), and `notifications`.

Storage: `parity/{d}/permits/permits/{permitId}/{fileId}.{pdf|jpg|png}` (25 MB) and
`parity/{d}/permits/planReviews/{submittalId}/{fileId}.pdf` (100 MB).

## Callables
Each takes `{ departmentId, action, ... }`, checks membership, permission and the
department's plan (`common.resolveCaller`, module `inspections`), and writes the record and
its audit event in one transaction. Creates are idempotent on the browser's `requestId`.

- `permitsApi`: `saveSettings`, `saveType`, `createApplication`, `updateApplication`,
  `startReview`, `decide`, `updateConditions`, `setFee`, `recordPayment`, `voidPayment`,
  `waiveFee`, `requestInspections`, `issue`, `revoke`, `withdraw`, `renew`,
  `attachDocument`, `removeDocument`.
- `planReviewApi`: `saveSettings`, `createSubmittal`, `updateSubmittal`, `assignReviewer`,
  `startReview`, `addComment`, `updateComment`, `decideCycle`, `resubmit`, `withdraw`,
  `requestAcceptanceInspection`, `attachPlanSet`, `removePlanSet`.
- Scheduled: `permitsDailyExpirations`.

## Permissions
- Read permits: `viewPermits`, `managePermits`, `viewInspections`, `editInspections`.
- Process permits: `managePermits` or `editInspections`. Configure types and settings:
  `managePermits` or `manageInspectionConfig`.
- Read plan reviews: `viewPlanReviews`, `reviewPlans`, `viewInspections`, `editInspections`.
- Review plans: `reviewPlans` or `editInspections`. Plan review settings: `reviewPlans` or
  `manageInspectionConfig`.

`editInspections` is accepted for processing so departments where inspectors already run
fire prevention work without new grants. For the same reason `firestore.rules` and
`storage.rules` let `editInspections` read (the scaffold had `viewInspections` only).
Remove it from `shared.js` and the two rules blocks if the integrator prefers the new
permissions only.

## Inspection records (caveat)
Inspections are created with the Admin SDK in the shape the app's
`normalizeInspectionWorkflowRecord` produces: status `draft` (or `scheduled` with a date),
`source: "permit" | "planReview"`, `permitId` / `permitNumber` or `planReviewId` /
`submittalNumber`, the occupancy link, and a checklist from the type's published template
version (or the template's sections). The number comes from `counters/inspection-YYYY`
with a floor from the highest existing number this year. The platform's default form is
**not** applied server-side and occupancy details are filled when the inspection is
opened in the app, as for other inspections created outside the scheduler.

## Indexes needed
`docs/parity/indexes/permits.json`: collection-group index on `permitRecords`
(`status` ASC, `expiresOn` ASC) for the daily job. Other queries are single-field or
equality-only.

## Tests
- Unit: `tests/unit/permits.test.mjs` (server rules in `functions/lib/parity/permits/logic.js`,
  browser lists match the server's, dashboards, print escaping).
- Callables (emulators): `tests/functions/permits.test.mjs` — add to `test:functions`.
- Rules (emulators): `tests/rules/permits.rules.test.mjs` — add to `test:rules`.

## Requests for the integrator
- Add the two emulator test files to `package.json` as above.
- Add the index in `docs/parity/indexes/permits.json` to `firestore.indexes.json`.
- Menu items for Permits and Plan Review and the four permissions were already in the scaffold;
  nothing else needed.

## Limits and not done
- No email or text to applicants: letters and permits are printed or saved as PDF and
  sent by staff. Reminders go to staff in-app only.
- No online payment processing; payments are recorded by staff.
- Storage rules check membership and permissions but not the department's plan (the
  callable that records a file does).
- Personnel list for reviewer assignment uses the department's `personnel` list; if a
  member can't read it, "Assign to me" still works.
- No applicant portal; applications are entered by staff.
