// Rewrites functions/lib/defaultRolePermissions.json (the server's copy of the built-in
// roles, used by functions/lib/memberGrants.js) from src/data/defaultRoles.js.
// Run after changing a built-in role: node scripts/sync-default-role-permissions.mjs
import { writeFileSync } from "node:fs";
import { defaultRoles } from "../src/data/defaultRoles.js";

const out = Object.fromEntries(defaultRoles.map((role) => [role.id,
  Object.fromEntries(Object.entries(role.permissions || {}).map(([key, value]) => [key, Boolean(value)]))]));
writeFileSync(new URL("../functions/lib/defaultRolePermissions.json", import.meta.url), `${JSON.stringify(out, null, 2)}\n`);
console.log(`Wrote ${Object.keys(out).length} roles.`);
