# Live Fire Training (Training → Live Fire)

Plans, approves, runs and closes out live-fire burns, and tracks acquired structures from
first contact with the owner to demolition. Everything is tenant-scoped under
`departments/{departmentId}` like the rest of Training.

| Piece | File |
| --- | --- |
| Rules, checklists, go/no-go, workflow (pure) | `src/lib/training/liveFire.js` |
| Firestore writes (transactions + audit) | `src/lib/training/liveFireService.js` |
| Tab shell, overview, settings | `src/components/training/TrainingLiveFire.jsx` |
| Burn plans | `src/components/training/LiveFireBurns.jsx` |
| Acquired structures | `src/components/training/LiveFireStructures.jsx` |
| Unit tests | `tests/unit/trainingLiveFire.test.mjs` |
| Rules tests | `tests/rules/training.rules.test.mjs` (live fire blocks) |

## Collections

- `trainingLiveFireStructures` — acquired structures.
- `trainingLiveFireBurns` — burn plans (acquired structure, burn building, gas-fired prop or exterior prop).
- Settings live on `trainingSettings/main.liveFire`.
- Files: `departments/{id}/training/liveFire/{structureId}/…` (existing department storage rule).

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
