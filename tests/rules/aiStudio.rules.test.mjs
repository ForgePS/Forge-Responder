// aiStudio security rules (board reports, document capture, incident videos), against the
// local Firestore and Storage emulators. Browsers read; only Cloud Functions write records.
// The one browser write is the captured file, into the slot the capture callable opened.
// Run: npm run test:rules
import { after, before, beforeEach, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc } from "firebase/firestore";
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

const USERS = {
  viewer: { dept: "A", grant: { viewBoardReports: true } },
  manager: { dept: "A", grant: { manageBoardReports: true } },
  agent: { dept: "A", grant: { useAiAgents: true } },
  agent2: { dept: "A", grant: { useAiAgents: true } },
  none: { dept: "A", grant: { viewSchedule: true } },
  other: { dept: "B", grant: { viewBoardReports: true, manageBoardReports: true, useAiAgents: true } },
};
const as = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true });
const fs = (uid) => as(uid).firestore();
const st = (uid) => as(uid).storage();
const path = (name, id = "x1", dept = A) => `departments/${dept}/${name}/${id}`;

const CAPTURE = "DC-abcdefgh1234";
const filePath = (captureId = CAPTURE, ext = "png", dept = A) => `parity/${dept}/aiStudio/captures/${captureId}/source.${ext}`;
const png = (uid) => ({ contentType: "image/png", customMetadata: { uploadedBy: uid } });
const upload = (uid, p = filePath(), meta = png(uid), body = "img") => uploadString(ref(st(uid), p), body, "raw", meta);

async function seedCapture(extra = {}, captureId = CAPTURE, dept = A) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path("docCaptureRecords", captureId, dept)), {
      id: captureId, status: "awaiting_upload", createdBy: "agent", contentType: "image/png", storagePath: filePath(captureId, "png", dept), ...extra,
    });
  });
}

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
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [uid, u] of Object.entries(USERS)) {
      const dept = u.dept === "A" ? A : B;
      await setDoc(doc(d, `departments/${dept}/users/${uid}`), { uid, role: "firefighter", roleIds: ["firefighter"], status: "active", departmentId: dept });
      await setDoc(doc(d, `departments/${dept}/memberGrants/${uid}`), { permissions: u.grant });
    }
    for (const name of ["boardReportDrafts", "boardReportVersions", "boardReportPublished", "boardReportAuditEvents", "docCaptureRecords", "docCaptureAuditEvents", "incidentVideoScripts", "incidentVideoAuditEvents"]) {
      await setDoc(doc(d, path(name)), { id: "x1" });
    }
  });
});

describe("board report reads", () => {
  it("viewers read published reports only", async () => {
    await assertSucceeds(getDoc(doc(fs("viewer"), path("boardReportPublished"))));
    await assertSucceeds(getDocs(collection(fs("viewer"), `departments/${A}/boardReportPublished`)));
    for (const name of ["boardReportDrafts", "boardReportVersions", "boardReportAuditEvents"]) {
      await assertFails(getDoc(doc(fs("viewer"), path(name))));
    }
  });

  it("managers read drafts, versions, the audit trail and published reports", async () => {
    for (const name of ["boardReportDrafts", "boardReportVersions", "boardReportAuditEvents", "boardReportPublished"]) {
      await assertSucceeds(getDoc(doc(fs("manager"), path(name))));
    }
  });

  it("other members, other departments and AI-agent users without board permissions read nothing", async () => {
    for (const uid of ["none", "other", "agent"]) {
      for (const name of ["boardReportDrafts", "boardReportPublished"]) await assertFails(getDoc(doc(fs(uid), path(name))));
    }
  });
});

describe("capture and video reads", () => {
  it("members who use the AI agents read captures and videos; others don't", async () => {
    for (const name of ["docCaptureRecords", "docCaptureAuditEvents", "incidentVideoScripts", "incidentVideoAuditEvents"]) {
      await assertSucceeds(getDoc(doc(fs("agent"), path(name))));
      for (const uid of ["viewer", "manager", "none", "other"]) await assertFails(getDoc(doc(fs(uid), path(name))));
    }
  });

  it("nothing is readable when the plan leaves out AI agents", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { modules: ["schedule", "training"] });
    });
    await assertFails(getDoc(doc(fs("manager"), path("boardReportDrafts"))));
    await assertFails(getDoc(doc(fs("viewer"), path("boardReportPublished"))));
    await assertFails(getDoc(doc(fs("agent"), path("docCaptureRecords"))));
  });

  it("nobody writes from the browser", async () => {
    for (const [uid, name] of [["manager", "boardReportDrafts"], ["manager", "boardReportPublished"], ["manager", "boardReportVersions"], ["agent", "docCaptureRecords"], ["agent", "incidentVideoScripts"], ["agent", "docCaptureAuditEvents"]]) {
      await assertFails(setDoc(doc(fs(uid), path(name, "new1")), { id: "new1" }));
      await assertFails(setDoc(doc(fs(uid), path(name)), { id: "x1", status: "published" }));
      await assertFails(deleteDoc(doc(fs(uid), path(name))));
    }
  });
});

describe("captured files", () => {
  it("the uploader adds exactly the file the capture was opened for", async () => {
    await seedCapture();
    await assertSucceeds(upload("agent"));
    // Never replaced or deleted from the browser.
    await assertFails(upload("agent"));
    await assertFails(deleteObject(ref(st("agent"), filePath())));
  });

  it("refuses another member's capture, another type or name, missing metadata and a missing record", async () => {
    await seedCapture();
    await assertFails(upload("agent2", filePath(), png("agent2")));
    await assertFails(upload("agent", filePath(), { contentType: "image/png", customMetadata: { uploadedBy: "agent2" } }));
    await assertFails(upload("agent", filePath(), { contentType: "image/png" }));
    await assertFails(upload("agent", filePath(CAPTURE, "pdf"), { contentType: "application/pdf", customMetadata: { uploadedBy: "agent" } }));
    await assertFails(upload("agent", filePath(), { contentType: "image/gif", customMetadata: { uploadedBy: "agent" } }));
    await assertFails(upload("agent", `parity/${A}/aiStudio/captures/${CAPTURE}/other.png`));
    await assertFails(upload("agent", filePath("DC-nothere12345")));
  });

  it("refuses captures that are no longer waiting for the file, and oversized files", async () => {
    await seedCapture({ status: "review" });
    await assertFails(upload("agent"));
    await seedCapture({}, "DC-bigfile123456");
    await assertFails(upload("agent", filePath("DC-bigfile123456"), png("agent"), "x".repeat(5 * 1024 * 1024 + 10)));
  });

  it("members without the AI agents permission and other departments can't upload", async () => {
    await seedCapture({ createdBy: "none" });
    await assertFails(upload("none", filePath(), png("none")));
    await seedCapture({ createdBy: "other" }, CAPTURE, B);
    await assertFails(upload("other", filePath(CAPTURE, "png", A), png("other")));
  });

  it("AI-agent users in the department read captured files; others don't", async () => {
    await seedCapture();
    await assertSucceeds(upload("agent"));
    await assertSucceeds(getBytes(ref(st("agent2"), filePath())));
    for (const uid of ["viewer", "none", "other"]) await assertFails(getBytes(ref(st(uid), filePath())));
  });
});
