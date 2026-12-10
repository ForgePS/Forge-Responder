# Workstream 5: Controlled substances ledger (EMS slice E5)

Module `emsManagement`. Prefix `emsControlled`. Page **Controlled Substances** (`src/pages/ControlledSubstancesPage.jsx`).
Permissions `viewControlledSubstances`, `useControlledSubstances`, `manageControlledSubstances` (already registered by the scaffold).

## What a department can do

- **Containers**: safes/vaults, unit lock boxes, drug bags (and other), with station and unit. A container holding stock or with
  actions waiting for a witness can't be taken out of use.
- **Medications** come from the E4 catalog (`emsInventoryItems`, `itemClass: "medication"`, `controlledSchedule` II–V). The E4
  supply ledger still refuses them (unchanged; a regression test covers it).
- **Receive** (manager): lot, expiration, supplier, supplier DEA number (check digit verified), invoice, and for Schedule II a
  DEA Form 222 number or CSOS order number (required).
- **Transfer** between containers (crew), **administer** (crew) with dose, unit, route and a link to a patient care report
  (id and number only, never patient details) or a typed PCR/incident number, **waste** (crew), **remove expired/damaged/recalled**
  with reverse distributor and DEA 41 reference (manager), **return to supplier** (manager; Schedule II needs the 222 number).
- **Two-person actions**: waste, administration with a wasted remainder, removal, counts, seal checks and new seals start as a
  *pending action*. The units it takes are reserved (no one else can give them). It reaches the ledger only when a **different**
  active member witnesses it with their own callable after entering their password: the server checks the ID token's
  `auth_time` is within 5 minutes. The witness may decline (with a reason); the starter (or a manager) may cancel. Unwitnessed
  actions expire after the department's window (default 30 min, 5–240) and release their units, lazily on the next witness try
  and by a scheduled job every 15 minutes.
- **Counts** are blind (expected numbers aren't shown to the counter); stock found that isn't on the books can be added. A count is
  refused at witness time if the books changed after it was taken. A witnessed count that doesn't match, or a seal check that
  finds a wrong number or a broken seal, **opens a discrepancy automatically**.
- **Seals**: new seal (witnessed), seal check (witnessed). Any stock movement in or out of a sealed container records the seal as
  broken on the entry and marks the container open.
- **Discrepancies**: notes, under investigation, resolve with an outcome (count error, ledger corrected, loss confirmed, theft or
  significant loss with DEA Form 106 reference required, stock found, other), optionally posting an **adjustment entry** that brings
  the books to the count.
- **Corrections** are reversing entries (manager, reason required, once per entry; counts, seals and reversals can't be reversed;
  never below zero).
- **Tamper evidence**: every entry is hash-chained (see below). The page header shows the chain status (intact / intact up to the
  last check / FAILED) with **Verify now**, which recomputes every hash on the server and stores the result.
- **Attachments**: receipts, 222/CSOS, invoices, DEA 41/106 forms (PDF or image, under 15 MB) attached to an entry; upload once,
  never replaced or deleted.
- **Reports** (printable, and CSV): running balance per container and lot, on hand by container and lot, usage by medication and
  unit, waste (with both people), discrepancies (days open, outcome), DEA biennial inventory as of a date/time (Schedule II listed
  separately, registrant name/DEA number/address from settings, signature lines). Reports are rebuilt from the ledger in the browser.

## Ledger integrity

- One transaction per change: read the chain head, containers and balances; check the rules; create the entry; update balances,
  the head and the containers; write the audit event. Every ledger write goes through `emsControlledChain/head`, so entries are
  strictly ordered (`seq` 1, 2, 3 …).
- `hash = SHA-256(prevHash + "\n" + canonicalJson(entry without hash))`, canonical JSON = sorted keys, no undefined. The first
  entry's `prevHash` is 64 zeros. `verifyChain` reports changed contents, broken links, missing/duplicated sequence numbers, a
  head that doesn't match the last entry, and entries without a valid `seq`.
- Balances (`quantity`, `reserved`) per container + medication + lot are updated in the same transaction; each entry line stores
  the lot's balance after it (`after`), so the running balance needs no recomputation. Never below zero or below what's reserved.
- Retries: direct entries use id `R-<requestId>` (created once; a replay returns the first result; a reused id from someone else
  is refused). Pending actions `P-<requestId>`; their ledger entry `W-<pendingId>`.
- Audit events in `emsControlledAuditEvents`, written with each change.
- Attestations are recorded as authenticated user actions labelled "not a legal signature" (REPOSITORY_DISCOVERY §8.10).

## Data (under `departments/{id}/`, written only by the callables)

| Collection | Holds |
|---|---|
| `emsControlledSettings/main` | registrant name, DEA registration number, address, witness window minutes |
| `emsControlledContainers` | name, type, station, unit, seal `{number, status: none/sealed/open}`, version, last count / seal check |
| `emsControlledBalances/{container__item__lotKey}` | medication snapshot, lot, expiration, `quantity`, `reserved` |
| `emsControlledEntries` | the hash-chained ledger |
| `emsControlledChain/head`, `/verification` | chain head; last full check |
| `emsControlledPending` | actions waiting for a witness (status pending/witnessed/declined/cancelled/expired) |
| `emsControlledReversals/{entryId}` | marks an entry reversed |
| `emsControlledDiscrepancies` | discrepancy workflow |
| `emsControlledAttachments` | files attached to entries (path, kind, size, md5) |
| `emsControlledAuditEvents` | audit trail |

Storage: `parity/{departmentId}/controlledSubstances/{entryId}/{file}`.

## Callables (`functions/lib/parity/controlledSubstances.js`)

`controlledSubstancesSaveSettings`, `…SaveContainer`, `…ListMedications`, `…Record`, `…Witness`, `…CancelPending`, `…Reverse`,
`…UpdateDiscrepancy`, `…VerifyChain` (512 MiB, 300 s), `…AddAttachment`, and the scheduled `controlledSubstancesExpirePending`
(every 15 minutes). No AI.

## Permissions used

| Key | Allows |
|---|---|
| `viewControlledSubstances` | read everything including the audit trail; verify the chain; reports |
| `useControlledSubstances` | administer, transfer, waste, count, seal check/new seal, witness, attach files (reads everything but the audit trail) |
| `manageControlledSubstances` | the above plus receive, remove, return, reverse, containers, settings, discrepancies |

No new permissions are needed. Note the scaffold's defaults give firefighters `useControlledSubstances` without `view`, which
works (use can read), but they can't read the audit trail.

## Rules

- `firestore.rules` `parityControlledSubstancesReadable`: any of the three keys reads `emsControlled*`, except
  `emsControlledAuditEvents` (view or manage). Writes stay `false`.
- `storage.rules` block: read with any of the three keys; create once with use/manage (PDF/JPEG/PNG/WebP, < 15 MB, safe file
  names, not in the shared demo department); no update or delete.

## Indexes

`docs/parity/indexes/controlledSubstances.json`:
- `emsControlledPending` **collection group** `status` + `expiresAt` (required: the scheduled expiry job).
- `emsControlledPending` `containerIds` (array-contains) + `status`, and `emsControlledBalances` `containerId` + `itemId`:
  equality-only queries that Firestore can usually serve by merging single-field indexes; listed to be safe.
Ledger queries order by `seq` only (single-field, automatic).

## Tests

| File | Covers |
|---|---|
| `tests/unit/controlledSubstances.test.mjs` (26) | canonical JSON, chain linking, tamper detection (changed field, nested change, missing entry, rehash, truncated end), lot picking with reservations and expiry, balances never negative / below reserved, reservation release, transfers, reversals, lot keys equal E1/E4's, count comparison (short, over, found, uncounted), seal checks, auth_time window, same-person refusal, expiry, DEA check digit, 222 requirement, every report, CSV, client/server constants match |
| `tests/functions/controlledSubstances.test.mjs` (21, emulators) | containers, receiving rules, E4 still refuses scheduled meds, chain verified, **tampered entry and deleted entry detected**, PCR link without PHI, pending + reservation, **witness == actor refused**, **stale and missing auth_time refused**, viewer and other department can't witness, expiry (lazy and scheduled) releases units, decline/cancel, last-unit race, retries, matching/short/found counts → discrepancies → adjustment, count refused after stock changed, seals (new, check, wrong number, broken by movement), reversals (once, not of counts/reversals, never negative), permissions, other departments, plan without module, DEA number, attachments |
| `tests/rules/controlledSubstances.rules.test.mjs` (7) | reads per key, audit trail restricted, medication-only/other/other-department refused, plan without module, no browser writes, Storage upload-once/read/refusals |

Add to `package.json`: `tests/rules/controlledSubstances.rules.test.mjs` to `test:rules`, `tests/functions/controlledSubstances.test.mjs` to `test:functions`.

## Limits and left undone

- Not checked in a browser (no seeded emulator session); lint, unit tests and build pass.
- Re-authentication is password only. A member with a second factor must sign out and in again to witness (the page says so).
- The witness must use their own signed-in device; there's no "hand the tablet over" flow.
- Offline: actions need a connection (by design; REPOSITORY_DISCOVERY §6 says controlled-substance actions must not finalize offline).
- Reports load the whole ledger into the browser; fine for a department's volume, would need server-side reports at large scale.
- The biennial inventory is rebuilt from the ledger as of a time, not from a dedicated witnessed inventory count; it says to check
  against a physical count before signing.
- No notifications (pending witness, overdue counts, open discrepancies); E8 would add them. No required count schedule per container.
- No audit-trail screen; the audit collection is readable by view/manage for one to be added.
- ePCR medication reconciliation (E6) isn't done: administrations link to a PCR but the PCR doesn't read them back.
