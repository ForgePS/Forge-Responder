// Fire investigations and after action reviews: Firestore read rules and Storage rules,
// against the local emulators. Investigation records are read by investigators and viewers;
// AAR working records (reviews, participants' raw answers, action items, audit) only by AAR
// managers; published AARs by anyone with viewAfterActionReviews. Nobody writes from the
// browser. Investigation photos are added by investigators and never replaced or deleted.
// Run: npx firebase emulators:exec --only auth,firestore,storage --project demo-forge-rms \
//   "node --test --test-concurrency=1 tests/rules/incidentReviews.rules.test.mjs"
import { after, before, beforeEach, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from "firebase/firestore";
import { deleteObject, getBytes, ref, uploadString } from "firebase/storage";

const PROJECT_ID = "demo-forge-rms";
const FIRESTORE_RULES = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");
const STORAGE_RULES = readFileSync(new URL("../../storage.rules", import.meta.url), "utf8");
function emulatorAddress(name, fallbackPort) {
  const [host, port] = (process.env[name] || `127.0.0.1:${fallbackPort}`).split(":");
  return { host, port: Number(port) };
}
// The Storage emulator keeps files between tests, so every test gets its own departments.
let run = 0;
let A = "dept-a-0";
let B = "dept-b-0";
let env;

const INVESTIGATIONS = [
  "fireInvestigationCases", "fireInvestigationEvidence", "fireInvestigationCustody", "fireInvestigationPhotos",
  "fireInvestigationInterviews", "fireInvestigationLabSubmissions", "fireInvestigationAuditEvents",
];
const AAR_PRIVATE = ["afterActionReviews", "afterActionInputs", "afterActionItems", "afterActionAuditEvents"];
const AAR_PUBLIC = ["afterActionPublished"];

const USERS = {
  invViewer: { dept: "A", grant: { viewInvestigations: true } },
  investigator: { dept: "A", grant: { manageInvestigations: true } },
  aarViewer: { dept: "A", grant: { viewAfterActionReviews: true } },
  aarManager: { dept: "A", grant: { manageAfterActionReviews: true } },
  member: { dept: "A", grant: { viewSchedule: true } },
  other: { dept: "B", grant: { manageInvestigations: true, manageAfterActionReviews: true } },
};
const as = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true });
const fs = (uid) => as(uid).firestore();
const st = (uid) => as(uid).storage();
const path = (c, id = "x1") => `departments/${A}/${c}/${id}`;
const photoPath = (name = "abcdefgh1234.jpg", caseId = "FI-1") => `parity/${A}/incidentReviews/investigations/${caseId}/${name}`;
const aarPath = (name = "abcdefgh1234.pdf", reviewId = "AAR-1") => `parity/${A}/incidentReviews/afterActions/${reviewId}/${name}`;
const jpeg = (uid) => ({ contentType: "image/jpeg", customMetadata: { uploadedBy: uid } });
const pdf = (uid) => ({ contentType: "application/pdf", customMetadata: { uploadedBy: uid } });
const upload = (uid, p, meta) => uploadString(ref(st(uid), p), "data", "raw", meta);

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: FIRESTORE_RULES, ...emulatorAddress("FIRESTORE_EMULATOR_HOST", 8080) },
    storage: { rules: STORAGE_RULES, ...emulatorAddress("FIREBASE_STORAGE_EMULATOR_HOST", 9199) },
  });
});
after(async () => { await env?.cleanup(); });

beforeEach(async () => {
  run += 1;
  A = `dept-a-${run}`;
  B = `dept-b-${run}`;
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [uid, u] of Object.entries(USERS)) {
      const dept = u.dept === "A" ? A : B;
      await setDoc(doc(d, `departments/${dept}/users/${uid}`), { uid, role: "firefighter", roleIds: ["firefighter"], status: "active", departmentId: dept });
      await setDoc(doc(d, `departments/${dept}/memberGrants/${uid}`), { permissions: u.grant });
    }
    for (const c of [...INVESTIGATIONS, ...AAR_PRIVATE, ...AAR_PUBLIC]) await setDoc(doc(d, path(c)), { id: "x1", caseId: "FI-1", status: "open" });
  });
});

describe("fire investigation reads", () => {
  it("investigators and viewers read every investigation record", async () => {
    for (const uid of ["invViewer", "investigator"]) {
      for (const c of INVESTIGATIONS) await assertSucceeds(getDoc(doc(fs(uid), path(c))));
    }
    await assertSucceeds(getDocs(query(collection(fs("invViewer"), `departments/${A}/fireInvestigationCustody`), where("caseId", "==", "FI-1"))));
  });

  it("AAR members, other members and other departments read none", async () => {
    for (const uid of ["aarManager", "aarViewer", "member", "other"]) {
      for (const c of INVESTIGATIONS) await assertFails(getDoc(doc(fs(uid), path(c))));
    }
  });

  it("nothing is readable when the plan leaves out Fire Investigations", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { modules: ["nerisFireReports"] });
    });
    for (const c of INVESTIGATIONS) await assertFails(getDoc(doc(fs("investigator"), path(c))));
  });
});

describe("after action review reads", () => {
  it("published reviews are read by viewers and managers", async () => {
    for (const uid of ["aarViewer", "aarManager"]) await assertSucceeds(getDoc(doc(fs(uid), path("afterActionPublished"))));
    for (const uid of ["member", "investigator", "other"]) await assertFails(getDoc(doc(fs(uid), path("afterActionPublished"))));
  });

  it("working reviews, raw answers, action items and the audit log are for managers only", async () => {
    for (const c of AAR_PRIVATE) {
      await assertSucceeds(getDoc(doc(fs("aarManager"), path(c))));
      for (const uid of ["aarViewer", "member", "investigator", "other"]) await assertFails(getDoc(doc(fs(uid), path(c))));
    }
  });

  it("nothing is readable when the plan leaves out NERIS reports", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { modules: ["investigations"] });
    });
    for (const c of [...AAR_PRIVATE, ...AAR_PUBLIC]) await assertFails(getDoc(doc(fs("aarManager"), path(c))));
  });
});

describe("writes", () => {
  it("no browser creates, edits or deletes any of these records (a forged custody edit included)", async () => {
    for (const uid of ["investigator", "aarManager", "other"]) {
      for (const c of [...INVESTIGATIONS, ...AAR_PRIVATE, ...AAR_PUBLIC]) {
        await assertFails(setDoc(doc(fs(uid), path(c, "new1")), { id: "new1" }));
        await assertFails(updateDoc(doc(fs(uid), path(c)), { status: "closed", to: "someone else" }));
        await assertFails(deleteDoc(doc(fs(uid), path(c))));
      }
    }
  });
});

describe("storage", () => {
  it("investigators upload case photos and PDFs; never replace or delete them", async () => {
    await assertSucceeds(upload("investigator", photoPath(), jpeg("investigator")));
    await assertSucceeds(upload("investigator", photoPath("labreport1.pdf"), pdf("investigator")));
    await assertFails(upload("investigator", photoPath(), jpeg("investigator")));
    await assertFails(deleteObject(ref(st("investigator"), photoPath())));
    await assertSucceeds(getBytes(ref(st("invViewer"), photoPath())));
  });

  it("refuses uploads from viewers, other departments, AAR managers, the wrong type or name, or someone else's name on it", async () => {
    await assertFails(upload("invViewer", photoPath("viewer123.jpg"), jpeg("invViewer")));
    await assertFails(upload("aarManager", photoPath("aarmgr123.jpg"), jpeg("aarManager")));
    await assertFails(upload("other", photoPath("otherdpt1.jpg"), jpeg("other")));
    await assertFails(upload("investigator", photoPath("script12.html"), { contentType: "text/html", customMetadata: { uploadedBy: "investigator" } }));
    await assertFails(upload("investigator", photoPath("bad name.jpg"), jpeg("investigator")));
    await assertFails(upload("investigator", photoPath("forged123.jpg"), jpeg("someone")));
  });

  it("only investigators and viewers read case files", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await uploadString(ref(ctx.storage(), photoPath()), "data", "raw", jpeg("investigator"));
    });
    for (const uid of ["aarManager", "aarViewer", "member", "other"]) await assertFails(getBytes(ref(st(uid), photoPath())));
  });

  it("AAR managers attach files to a review; AAR viewers read them; nobody deletes", async () => {
    await assertSucceeds(upload("aarManager", aarPath(), pdf("aarManager")));
    await assertSucceeds(getBytes(ref(st("aarViewer"), aarPath())));
    await assertFails(upload("aarViewer", aarPath("viewer1234.pdf"), pdf("aarViewer")));
    await assertFails(upload("investigator", aarPath("investig12.pdf"), pdf("investigator")));
    await assertFails(getBytes(ref(st("investigator"), aarPath())));
    await assertFails(deleteObject(ref(st("aarManager"), aarPath())));
  });

  it("uploads stop when the plan leaves the module out", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { modules: ["nerisFireReports"] });
    });
    await assertFails(upload("investigator", photoPath("planoff12.jpg"), jpeg("investigator")));
    await assertSucceeds(upload("aarManager", aarPath("planon1234.pdf"), pdf("aarManager")));
  });
});
