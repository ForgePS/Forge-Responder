# Inspections / Prevention — Administrator Guide

Prevention data lives under `departments/{departmentId}/…`.

## Surfaces

- Occupancies, inspections, violations, preplans
- Notices, enforcement, fire protection systems, fees
- Reports, offline & sync, automation & integrations
- Import & hardening (CSV + readiness)

## Default inspection form

Every department starts with starter inspection types (Annual fire inspection, Complaint inspection, and others).
A platform creator can pick the checklist those starter types use for every department: open Digital Forms → Manage
in the department that has the form and choose **Make platform default** on a published form. Re-publishing that
form shows **Update platform default to vN**.

A department keeps the platform default until it changes the starter form itself: edits or publishes it in
Configuration Studio, or uses one of its own forms for that type (Digital Forms → Use for inspections). Changed forms
are never overwritten. Inspections already started keep the checklist they began with.

To edit the default for one department, open Digital Forms → Manage in that department and choose **Edit for my
department**. That copies the default into the department's own forms, points every starter type still on the
default at the copy, and opens it in the form editor. Publishing a new version of a form updates every inspection
type that uses it.

## Deleting records

Administrators can delete these records, picking a reason from the list (and adding notes when the reason is Other):

| Record | Where the Delete button is | Who sees it |
| --- | --- | --- |
| Inspection | An open inspection | Manage inspection settings or System settings |
| Preplan | An open preplan, next to Close | Manage preplan settings, Manage inspection settings or System settings |
| Occupancy | The occupancy's detail panel on Occupancies | Manage inspection settings or System settings |
| Violation | The violation's detail panel on Open Violations | Manage inspection settings or System settings |
| Fire protection system | **Delete system** in the system's detail panel | Manage inspection settings or System settings |
| Hydrant | **Delete** in the hydrant's info on Hydrant Overview | Edit hydrants, Manage water companies, Manage water districts or System settings |

- Deleting a preplan also deletes its revisions and restricted answers. Deleting a fire protection system also deletes
  its test reports, impairments and deficiencies.
- An occupancy can't be deleted while inspections, preplans, fire protection systems or violations still point at
  it. The message says how many of each are left.
- A hydrant can also come from the hydrant file shipped with the app, so deleting one leaves a marker in its record
  that hides it from every hydrant list and map. Its inspections, flow tests and damage reports are kept. Hydrant
  administrators who don't also manage inspections see only deleted hydrants on Deleted Records.
- Before anything is removed, the server keeps a copy of everything deleted, with who deleted it, when and why, in
  `deletedRecords` (administrators only), and writes the deletion to the audit log. These records can't be deleted
  any other way. Deleting is turned off in the public demo.

**Prevention → Administration → Deleted Records** lists every deleted record with who deleted it, when and why.
Administrators can filter by kind, search, see details from the saved copy and **Restore** a record. Restoring puts it
back exactly as it was, with the records deleted with it, and is recorded in the audit log. A record restores once, and
never over a record that exists again under the same ID.

## Permissions

Grant paired `view*` / `edit*` (or `manage*`) keys per area. Export the matrix from **Import & Hardening**.

## Imports

1. Download the occupancy or violation CSV template  
2. Upload, map columns, preview errors/duplicates  
3. Commit — a reconciliation batch stores created/updated/skipped/error counts  
4. Rollback is a **flag only** (no automatic deletes)

## Offline

Download packs before field work. Drafts queue locally and sync on reconnect. Conflicts never silently overwrite completed inspections.

## Cutover

Run readiness checks, import legacy CSV samples, confirm fee/automation dry-runs, then deploy hosting + Firestore rules.
