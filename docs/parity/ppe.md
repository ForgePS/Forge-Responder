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

**My PPE (portal)**: the member's assigned gear with status and what's due, their latest fit test,
and reporting damage ("not safe to wear" takes it out of service) or contamination on their own
gear, with photos. Members with no PPE permission get this through callables only.

## Collections (all under `departments/{id}/`, written only by Cloud Functions)

| Collection | Contents |
|---|---|
| `ppeItems/{itemId}` | gear and SCBA parts; `assignee`, `assigneePersonId`, `assigneeUid`, `status`, `last` (care dates), `due`, `nextDueDate`, `contamination`, `openProblem`, `seat`/`seatKey`, `workOrderId`, photos, documents, `version` |
| `ppeEvents/{eventId}` | append-only history; id `E-<requestId>` (or `E-<requestId>-<itemId>` for work orders) |
| `ppeSettings/config` | `intervals` |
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
`scba*` collections, except `ppeAuditEvents` (managers only); nothing is writable.

## Callables (`functions/lib/parity/ppe.js`)

| Export | Permission | What it does |
|---|---|---|
| `ppeSaveSettings` | managePpe | intervals; recomputes every item's due dates |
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
- `tests/functions/ppe.test.mjs` → add to **`test:functions`** (26 tests, auth/firestore/storage emulators).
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
- No bulk import of existing gear (CSV) yet; items are added one at a time.
- No scheduled reminders or notifications for due dates; the compliance view and badges show them.
- No AI features in this workstream.
- The UI was checked by rendering every PPE component server-side with sample data and by the
  production build; it was not clicked through in a browser against emulators.
