# Workstream `ppe`: PPE & SCBA (NFPA 1850)

Plan module `ppe`. Pages **PPE & Gear** (`src/pages/PpePage.jsx`), **SCBA** (`src/pages/ScbaPage.jsx`)
and the portal page **My PPE** (`src/components/employee/MyPpe.jsx`). Permissions `viewPpe`,
`servicePpe`, `managePpe` (already in the scaffold; nothing new requested).

## What was built

**Gear lifecycle (PPE & Gear page).** Items of every kind NFPA 1850 covers (coats, pants, helmets,
hoods, gloves, boots, wildland, technical rescue, station wear, other) plus SCBA packs, cylinders and
facepieces, each with ID number (unique per department), manufacturer, model, serial, size,
manufacture and in-service dates, NFPA edition on the label, cylinder type and rating, purchase
details and notes. Status: in service, out for service, contaminated, retired. Assign to a member
(validated against Personnel, with the linked member account found automatically) or a station
pool, with the history of every assignment. Lifecycle records: routine and advanced inspections
(pass/fail with findings; a failure takes the item out for service), routine, advanced and
specialized cleaning, repairs, alterations, contamination (incident number and/or the exposures
workstream's exposure record id) and damage reports, retirement (and reinstatement with a reason),
each with up to six photos. Photos and PDF documents per item. Printable QR label sheets (selected
or filtered items); the label opens the item on the right page (`?page=ppe-and-gear&gear=<id>` or
`?page=scba&gear=<id>`). Search accepts a pasted label link.

**Due-date and retirement engine** (`functions/lib/parity/ppe/logic.js`, pure): advanced inspection
every 12 months, advanced cleaning every 12 months and due the day of contamination until a cleaning
is recorded, ensemble retirement 10 years from manufacture (estimated from the in-service date when
the manufacture date is missing, and flagged), SCBA packs and facepieces 15 years, annual flow test
for packs, hydrostatic test every 5 years for cylinders, composite cylinder service life 15 years,
annual fit tests. Every interval is a department setting whose upper limit is the NFPA maximum, so a
department can be stricter but never looser. The server stores each item's due dates (`due`,
`nextDueDate`) whenever the item or the settings change; saving settings recomputes every item.

**Compliance view**: percentage of active items with nothing overdue; lists of overdue advanced
inspections, overdue advanced cleanings, overdue flow and hydro tests, past and reaching retirement
(180-day window by default), contaminated, out for service, and due soon.

**Independent Service Providers**: directory with contact details, services offered, and the
verified ISP flag (verified by whom, through when; lapsed verification shown). Work orders: send a
batch of items (up to 100) to a provider with the work requested; each item goes Out for service on
the work order; record items coming back (some or all) with the work done, inspection result,
findings, per-item charge and what happens next (back in service, kept out, retired); every service
updates the item's care dates; cancel a work order nothing has come back on. Billing: record the
provider's invoice (number, date, amount, invoiced or paid, adjust per-item charges, attach the PDF),
and a billing summary by provider (charged, invoiced unpaid, paid).

**SCBA page**: packs, cylinders and facepieces list with seats; compliance; flow tests (pass/fail,
test bench, technician, readings; a failure takes the pack out of service); hydrostatic tests
(retester ID, facility, test pressure; a failure condemns and retires the cylinder); member fit tests
(quantitative with fit factor or qualitative, facepiece, tester; per-member status current / due
soon / overdue / failed, and who has never been tested); pack seat assignments on Fleet apparatus
(one pack per seat, enforced in the transaction); out-of-service tracking through the status
filters and compliance lists; history.

**Due-date reminders** (`functions/lib/parity/ppe/reminders.js`, rules in `reminderLogic.js`). A
manager turns them on in PPE & Gear > Settings (lead time 1–90 days, default 14; optional digest
recipients, else every active member with Manage PPE, leaving out platform staff memberships). Every
morning at 05:40 Central (`ppeRemindersDaily`), for each department with the `ppe` module, an active
subscription and reminders on, it finds gear whose advanced inspection, advanced cleaning, flow test,
hydrostatic test or retirement date is within the lead time or past (paged query on `nextDueDate`,
capped at 5,000 items), and members whose latest passing fit test comes due. Each assigned member gets
one email listing their own items (account email, else their Personnel email; pools and unassigned gear
only go in the digest); the managers get one digest of everything newly due or newly overdue, with
totals. `ppeReminderLog` keeps one document per item (or member), due kind, due date and state
("soon" / "overdue"), with the result for the member and for the digest, so a reminder goes out once
when something comes due and once when it becomes overdue; recording the work moves the due date and
starts a new cycle. Failed or unconfigured sends are retried next run; "no email" is not. A lease on
`ppeSettings/reminders` stops two runs overlapping, and the daily run skips a department already done
that day. The Settings tab shows the last run (when, due count, member emails, digest, no-email and
failures) and has **Send now** (`ppeSendRemindersNow`, same rules and log, at most every 10 minutes).
Email goes through `lib/mailer.js` (Resend, `RESEND_API_KEY`; `EMAIL_DELIVERY=log` on staging and the
emulators logs instead) and the demo department is never emailed (`lib/demoGuard.js`). Links use
`RMS_APP_ORIGIN` through `safeAppOrigin` (`?page=my-ppe` for members, `?page=ppe-and-gear` for managers).
The job stops starting departments after 8 minutes (540 s timeout); any left run the next day.

**Spreadsheet import** (PPE & Gear > Import, managers; `functions/lib/parity/ppe/imports.js`, rules in
`importLogic.js`, following the EMS equipment import). Download the CSV template (23 columns; headers
matched by name and common aliases, any order, extra columns ignored). The browser reads CSV or XLSX
with the bundled `xlsx` library (loaded on demand) into a header row and cell text, and sends that as is.
The server checks the shape and limits (2,000 rows, 40 columns, 2,000 characters a cell, 3 MB in all)
and every row: Kind and an ID or serial number required, kinds/statuses/cylinder types from the lists
(with common names such as "bunker pants" or "bottle"), dates as YYYY-MM-DD or MM/DD/YYYY, purchase
cost, last advanced inspection / cleaning / flow / hydro dates (not in the future, not before
manufacture, only where they apply), duplicate ID and serial numbers within the file and against
existing gear, and the member each row assigns gear to (Employee ID against Personnel id, badge,
agency, payroll, employee or firefighter id; else the name as "First Last" or "Last, First"; ambiguous
names are refused) or a station pool. `ppeImportPreview` returns every row's errors and notes and the
next due date without writing. `ppeImportApply` checks everything again and writes the valid rows in
batches of 150 (item, "registered" event and audit event together), tagged with the import; rows with
errors are skipped and listed on the `ppeImports` record. Item ids come from the request id and row
number, so retrying the same request resumes a stopped import or returns the finished one. Gear can
be imported as in service, out for service or retired. `ppeImportRollback` deletes the items nobody has
changed since (version 1, not on a work order or seat) with their event and an audit event each; changed
items are kept and counted ("partly rolled back").

**My PPE (portal)**: the member's assigned gear with status and what's due, their latest fit test,
and reporting damage ("not safe to wear" takes it out of service) or contamination on their own
gear, with photos. Members with no PPE permission get this through callables only.

## Collections (all under `departments/{id}/`, written only by Cloud Functions)

| Collection | Contents |
|---|---|
| `ppeItems/{itemId}` | gear and SCBA parts; `assignee`, `assigneePersonId`, `assigneeUid`, `status`, `last` (care dates), `due`, `nextDueDate`, `contamination`, `openProblem`, `seat`/`seatKey`, `workOrderId`, photos, documents, `version` |
| `ppeEvents/{eventId}` | append-only history; id `E-<requestId>` (or `E-<requestId>-<itemId>` for work orders) |
| `ppeSettings/config` | `intervals`, `reminders` (`enabled`, `leadDays`, `recipients`) |
| `ppeSettings/reminders` | reminders' last run (`lastRun`), `lastCompletedDate`, lease |
| `ppeReminderLog/{key}` | one per item (or member's fit test), due kind, due date and state; `member` and `managers` send results (managers read) |
| `ppeImports/{IMP-<requestId>}` | spreadsheet imports: file, counts, row errors, status, rollback result |
| `ppeProviders/{id}` | service providers directory |
| `ppeWorkOrders/{WO-<requestId>}` | lines per item, totals, `billingStatus`, `invoice` |
| `scbaTests/{FT-… or HT-…}` | flow and hydrostatic tests |
| `scbaFitTests/{FIT-<requestId>}` | fit tests per member with `nextDue` |
| `ppeAuditEvents/{id}` | audit trail (one per change, in the same transaction) |

Storage (`storage.rules`, block `parity:ppe`): `parity/{d}/ppe/items/{itemId}/{file}` (servicers and
managers upload, PPE permissions read), `parity/{d}/ppe/reports/{uid}/{file}` (a member's own report
photos; the member and PPE staff read), `parity/{d}/ppe/workOrders/{id}/{file}` (managers upload
invoices). Images or PDF, 25 MB (10 MB, images only, for member reports), file names
`[A-Za-z0-9_-]{8,64}.(jpg|jpeg|png|webp|heic|pdf)`, `uploadedBy` metadata required, never replaced or
deleted from the browser (the server deletes on Remove). Callables check every path is in the
record's folder, exists, and is an image where a photo is expected.

Firestore rules (`parityPpeReadable`): any of `viewPpe`/`servicePpe`/`managePpe` reads the `ppe*` and
`scba*` collections, except `ppeAuditEvents` and `ppeReminderLog` (managers only); nothing is writable.

## Callables (`functions/lib/parity/ppe.js`)

| Export | Permission | What it does |
|---|---|---|
| `ppeSaveSettings` | managePpe | intervals (recomputes every item's due dates) and/or reminder settings |
| `ppeSendRemindersNow` | managePpe | run reminders for the department now |
| `ppeRemindersDaily` | (scheduled) | every day 05:40 America/Chicago, 512 MiB, 540 s, `RESEND_API_KEY` |
| `ppeImportPreview` | managePpe | check a spreadsheet; writes nothing |
| `ppeImportApply` | managePpe | import the valid rows (request id) |
| `ppeImportRollback` | managePpe | remove an import's unchanged items |
| `ppeSaveItem` | managePpe | add (id from the request id) or edit details |
| `ppeAssignItem` | managePpe | member / station pool / nobody |
| `ppeRecordService` | servicePpe or managePpe | inspection, cleaning, repair, alteration (in-house or by a provider), photos |
| `ppeReportContamination` | servicePpe or managePpe | incident number, exposure id, date, photos |
| `ppeReportProblem` | servicePpe or managePpe | damage; optionally take out of service |
| `ppeSetStatus` | managePpe | in service / out for service / retired (reason), reinstate |
| `ppeAddFile`, `ppeRemoveFile` | service+ / managePpe | item photos and documents |
| `ppeMyGear` | any member (plan includes `ppe`) | the caller's gear and fit tests |
| `ppeReportMyGear` | any member, own gear only | damage or contamination |
| `ppeSaveProvider` | managePpe | provider directory, verified ISP |
| `ppeCreateWorkOrder` | managePpe | send items out |
| `ppeReturnWorkOrderItems` | servicePpe or managePpe | record items back with work, results, charges |
| `ppeRecordInvoice` | managePpe | invoice, payment, per-item charges, PDF |
| `ppeCancelWorkOrder` | managePpe | only with nothing returned |
| `scbaRecordFlowTest` | servicePpe or managePpe | packs |
| `scbaRecordHydroTest` | servicePpe or managePpe | cylinders |
| `scbaRecordFitTest` | servicePpe or managePpe | per member |
| `scbaAssignSeat` | managePpe | pack on an apparatus seat, or off |

Every callable uses `common.resolveCaller` (membership, permission, plan module `ppe`), runs one
transaction for the record(s), history event(s) and audit event, and takes a browser request id where
a retry could act twice (all item actions, new items, work orders and returns, SCBA tests, fit tests);
a retried request returns the first result, and a request id reused for something else is refused.

## Tests

- `tests/unit/ppeLogic.test.mjs` (runs in `npm run test:unit`): the engine, service rules, status
  guards, fit tests, seats, work order totals, and the browser helpers matching the server.
- `tests/unit/ppeReminders.test.mjs`, `tests/unit/ppeImport.test.mjs` (in `npm run test:unit`): due-date
  selection, dedupe, settings and email text; sheet limits, header matching, row checks, duplicates,
  member matching, the browser template matching the server.
- `tests/functions/ppe.test.mjs` → add to **`test:functions`** (26 tests, auth/firestore/storage emulators).
- `tests/functions/ppeReminders.test.mjs` (14 tests) and `tests/functions/ppeImport.test.mjs` (10 tests), in `test:functions`.
- `tests/rules/ppe.rules.test.mjs` → add to **`test:rules`** (9 tests, firestore/storage emulators).

## Requests for the integrator

- **Index** (`docs/parity/indexes/ppe.json`): `ppeEvents` (`itemId` ASC, `at` DESC), for an item's
  history in the detail view. Everything else uses single-field indexes.
- `package.json`: add the two emulator test files above.
- No new permissions, menu items or plan modules.

## Notes and limits

- Exposure link: the contamination record stores the exposures workstream's record id as given (a
  valid document id); it is not checked against that workstream's collection, whose name wasn't
  fixed when this was built. The integrator may want to verify it exists once `exposures` lands.
- A member's gear is found by `assigneePersonId` (their membership's `personnelId`, else a unique
  verified-email match in Personnel) or `assigneeUid`. Members whose sign-in isn't linked see a note.
- Saving settings recomputes up to 5,000 items in batches outside the settings transaction; a
  department with more items would need a background job.
- Import checks ID and serial numbers against existing gear when it starts; a gear item added by hand
  with the same number in the seconds an import is writing isn't caught. Serial numbers are unique
  across all kinds of gear.
- Reminders: one email when something comes due and one when it becomes overdue, no repeats after
  that; the digest lists only what's new since the last digest (with current totals).
- No AI features in this workstream.
- The UI was checked by rendering every PPE component server-side with sample data and by the
  production build; it was not clicked through in a browser against emulators.
