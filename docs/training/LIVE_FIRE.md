# Live Fire Training (Training → Live Fire)

Plans, approves, runs and closes out live-fire burns, and tracks acquired structures from
first contact with the owner to demolition. Everything is tenant-scoped under
`departments/{departmentId}` like the rest of Training.

| Piece | File |
| --- | --- |
| Per-tenant rules: baseline, normalize, validate, import/export, lead-time dates | `src/lib/training/liveFireConfig.js` |
| Readiness, go/no-go, workflow (pure, driven by the tenant rules) | `src/lib/training/liveFire.js` |
| Rules & regulations editor | `src/components/training/LiveFireRules.jsx` |
| Firestore writes (transactions + audit) | `src/lib/training/liveFireService.js` |
| Tab shell, overview, settings | `src/components/training/TrainingLiveFire.jsx` |
| Burn plans | `src/components/training/LiveFireBurns.jsx` |
| Acquired structures | `src/components/training/LiveFireStructures.jsx` |
| Unit tests | `tests/unit/trainingLiveFire.test.mjs` |
| Rules tests | `tests/rules/training.rules.test.mjs` (live fire blocks) |

## Collections

- `trainingLiveFireStructures` — acquired structures.
- `trainingLiveFireBurns` — burn plans (acquired structure, burn building, gas-fired prop or exterior prop).
- Each tenant's rules live on `trainingSettings/main.liveFire` (versioned; saved only by `manageTrainingConfig`).
- Files: `departments/{id}/training/liveFire/{structureId}/…` (existing department storage rule).

## Per-tenant rules (Live Fire → Rules & regulations)

Nothing the module enforces is hard-coded for every department. Each tenant configures:

- **Jurisdiction & regulations** — state, county/city, AHJ, standard and edition adopted, a list of
  regulations (name, citation, link, what it requires), instructor notes, and who reviewed the rules
  against local regulations and when (with a review-every-N-days reminder on the Overview).
- **Limits & sites** — students per instructor, sustained wind, gusts, minimum humidity, maximum heat
  index, how long final inspections stay valid; which burn-site types are allowed (e.g. no acquired
  structures); construction types, with any marked "not allowed".
- **Acquired-structure checklist** — sections and items (add, reword, reorder, turn off, make
  optional/required), each with a citation and guidance, and flags: needs a reference #, needs a date,
  **expires** (must still be valid on the burn date) and a **lead time** in calendar or business days
  (must be completed that long before the burn — e.g. a state asbestos-notice period).
- **Roles** — add/rename/require roles and define which pairs one person can't hold.
- **Pre-burn and post-burn checks** — the department's own lists, with citations.
- **Prohibited fuels.**
- **Import / export** — JSON export to share a county or state template; import into a draft;
  start over from the Forge Responder baseline.

Departments that haven't saved rules run on the baseline, and the Overview says so. Locked items that
drive the workflow (owner agreement; IIC and safety-officer final inspections; IIC, safety officer and
ignition officer roles) can be reworded and cited but not removed or made optional. When a burn is
approved it is stamped with the rules version, standard and jurisdiction it was checked against; open
plans are re-checked whenever the rules change. Saves are version-checked so two officers editing at
once can't overwrite each other.

## Acquired structures

Pipeline: **Prospect → Under agreement → Preparing → Ready to burn → Burned → Closed out** (or Withdrawn).

Checklist sections (each item: done, date, who, reference #, note): Acquisition & legal,
Permits & notifications, Environmental & hazards, Utilities, Structure preparation,
Exposures & site, Final inspection. Items that take a permit / confirmation number need
one before they count. "Ready to burn" is blocked until every required item is done, the
owner and address are recorded and exposures are listed. Optional items (lienholder
consent, attorney review, lead paint, mutual-aid notice, …) can be made required in
Settings. Also tracked: building dimensions (with NFA fire-flow estimate), owner, exposures,
nearby water sources, documents/photos, demolition and close-out.

Closing out a burn on a ready structure moves the structure to **Burned** in the same
transaction; recording demolition (or how the site was returned) allows **Closed out**.

## Burn plans

Workflow: **Planning → Go (approved) → Burn in progress → Completed (post-burn) → Closed**;
Cancelled from planning/approved (reason required), reopenable.

The go/no-go groups: plan (channels, hospital, evacuation signal, evolutions), site
(structure ready; IIC and safety-officer final inspections within N days of the burn; or
burn-building inspection not expired), command & safety roles (required roles named;
safety officer can't also be IIC / ignition officer / RIC leader; ignition officer can't be
IIC; no command role listed as a student), students & instructors (prerequisites and SCBA
fit verified; students-per-instructor limit), water supply (required fire flow with NFA
calculator; attack and backup lines; backup ≥ largest attack line; separate independent
sources with enough flow), fuel (Class A only, prohibited list confirmed) and weather
(wind / humidity limits, red-flag).

- **Approve go** — approver only, never the plan's author, only when every group is clear.
- After approval only day-of fields change (weather, roster/briefing/walkthrough, pre-burn
  checks). Any other edit sends the plan back to planning for re-approval.
- **Start burn** — on the planned date, after every student is briefed and walked through
  and all pre-burn checks (PPE/SCBA, accountability, RIC, EMS, lines flowed, radio check,
  evacuation signal, rehab, decon, zones, fuel, one-fire rule) are done.
- **Ignition log** — per evolution: scenario, crews, fire room, fuel, ignition / knockdown /
  PAR times. Warns on a second fire before knockdown, a different igniter than the
  ignition officer, or a fire room on a declared exit path.
- **Post-burn** — fire out, inspection, PAR, gross decon, gear bagged, hygiene, exposure
  logged, medical release, debrief, site secured; injuries/near misses and debrief notes.
- **Close out** — approver only. Then **Create training record** opens the normal record
  editor pre-filled as a "Live fire" record (roster, instructors, hours, roles, the existing
  live-fire checklist mapped from the burn) so hours flow into compliance and transcripts
  through the usual approval workflow. The record id is linked back to the burn.

## Security rules

`firestore.rules` mirrors the workflow: view keys read; edit keys write; creation only in
the first status as yourself; go/no-go approval and close-out need `approveTraining` and
the approver can't be the author; an approved plan accepts only day-of fields; closed
burns accept only the training-record link; closed-out structures are frozen; deletes are
limited to config managers on early-stage documents.

## Standards note

The checklist wording is written for Forge Responder and is not text from NFPA 1403 (2018)
or NFPA 1400 Ch. 16–21. Departments set the standard reference in Settings and should
confirm each item against the edition they've adopted and state/local rules (burn permits,
air quality and asbestos notification lead times vary).
