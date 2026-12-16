// Engagement security rules (Culture Check and community feedback), against the local
// Firestore emulator. Individual Culture Check answers and round keys are readable by
// nobody in the browser: not the chief, not a department admin, not a platform creator.
// Rounds, summaries and settings are readable with a Culture Check permission. Survey
// tokens, contacts, opt-outs and the contact frequency ledger are server-only; surveys, settings and summaries are
// readable with a community feedback permission. Nobody writes any of it.
// Run: npm run test:rules
import { after, before, beforeEach, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, collectionGroup, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from "firebase/firestore";

const PROJECT_ID = "demo-forge-rms";
const FIRESTORE_RULES = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8");
const [EMU_HOST, EMU_PORT] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080").split(":");
const A = "dept-a";
const B = "dept-b";
const CULTURE_READABLE = ["cultureRounds", "cultureSummaries", "cultureSettings"];
const CULTURE_PRIVATE = ["cultureInterviews", "cultureRoundKeys", "cultureAuditEvents"];
const FEEDBACK_READABLE = ["communityFeedbackSurveys", "communityFeedbackSettings", "communityFeedbackSummaries"];
const FEEDBACK_PRIVATE = ["communityFeedbackTokens", "communityFeedbackContacts", "communityFeedbackOptOuts", "communityFeedbackContactLedger", "communityFeedbackAuditEvents"];
const ALL = [...CULTURE_READABLE, ...CULTURE_PRIVATE, ...FEEDBACK_READABLE, ...FEEDBACK_PRIVATE];
let env;

const SECOND_FACTOR = { firebase: { sign_in_provider: "password", sign_in_second_factor: "totp" } };
const db = (uid, extra = {}) => env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true, ...extra }).firestore();

const USERS = {
  // A fire chief is a department admin: every permission, still no individual answers.
  chief: { dept: A, roleIds: ["fireChief"], grant: { viewCultureInsights: true, manageCultureCheck: true, manageCommunityFeedback: true } },
  insights: { dept: A, roleIds: ["firefighter"], grant: { viewCultureInsights: true } },
  feedbackViewer: { dept: A, roleIds: ["firefighter"], grant: { viewCommunityFeedback: true } },
  member: { dept: A, roleIds: ["firefighter"], grant: { viewSchedule: true } },
  other: { dept: B, roleIds: ["fireChief"], grant: { viewCultureInsights: true, manageCultureCheck: true, viewCommunityFeedback: true, manageCommunityFeedback: true } },
};

const path = (c, id = "x1", d = A) => `departments/${d}/${c}/${id}`;

before(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: FIRESTORE_RULES, host: EMU_HOST, port: Number(EMU_PORT) } });
});
after(async () => { await env?.cleanup(); });

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, "platformCreators/creator"), { status: "active" });
    for (const [uid, u] of Object.entries(USERS)) {
      await setDoc(doc(d, `departments/${u.dept}/users/${uid}`), { uid, role: u.roleIds[0], roleIds: u.roleIds, status: "active", departmentId: u.dept });
      await setDoc(doc(d, `departments/${u.dept}/memberGrants/${uid}`), { permissions: u.grant });
    }
    for (const c of ALL) await setDoc(doc(d, path(c)), { id: "x1", roundId: "R1", tokenHash: "h", contact: "+16015550101" });
  });
});

describe("Culture Check reads", () => {
  it("nobody reads individual interviews or round keys from the browser: not the chief, not a creator", async () => {
    for (const reader of [db("chief"), db("chief", SECOND_FACTOR), db("insights"), db("member"), db("creator", SECOND_FACTOR), db("other")]) {
      for (const c of CULTURE_PRIVATE) {
        await assertFails(getDoc(doc(reader, path(c))));
        await assertFails(getDocs(collection(reader, `departments/${A}/${c}`)));
      }
      await assertFails(getDocs(query(collection(reader, `departments/${A}/cultureInterviews`), where("roundId", "==", "R1"))));
      await assertFails(getDocs(query(collectionGroup(reader, "cultureInterviews"), where("roundId", "==", "R1"))));
    }
  });

  it("Culture Check permissions read rounds, summaries and settings; others don't", async () => {
    for (const uid of ["chief", "insights"]) {
      for (const c of CULTURE_READABLE) await assertSucceeds(getDoc(doc(db(uid), path(c))));
    }
    for (const uid of ["feedbackViewer", "member", "other"]) {
      for (const c of CULTURE_READABLE) await assertFails(getDoc(doc(db(uid), path(c))));
    }
  });

  it("nothing is readable when the plan leaves out AI Agents", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `platformEntitlements/${A}`), { modules: ["schedule"] });
    });
    for (const c of [...CULTURE_READABLE, ...FEEDBACK_READABLE]) await assertFails(getDoc(doc(db("insights"), path(c))));
    await assertFails(getDoc(doc(db("feedbackViewer"), path("communityFeedbackSurveys"))));
  });
});

describe("community feedback reads", () => {
  it("feedback permissions read surveys, settings and summaries; not tokens, contacts or opt-outs", async () => {
    for (const uid of ["chief", "feedbackViewer"]) {
      for (const c of FEEDBACK_READABLE) await assertSucceeds(getDoc(doc(db(uid), path(c))));
      for (const c of FEEDBACK_PRIVATE) await assertFails(getDoc(doc(db(uid), path(c))));
    }
    for (const c of FEEDBACK_PRIVATE) await assertFails(getDoc(doc(db("creator", SECOND_FACTOR), path(c))));
    await assertFails(getDocs(query(collectionGroup(db("feedbackViewer"), "communityFeedbackTokens"), where("tokenHash", "==", "h"))));
  });

  it("members without a feedback permission, other departments and signed-out visitors read nothing", async () => {
    for (const reader of [db("member"), db("insights"), db("other"), env.unauthenticatedContext().firestore()]) {
      for (const c of [...FEEDBACK_READABLE, ...FEEDBACK_PRIVATE]) await assertFails(getDoc(doc(reader, path(c))));
    }
  });
});

describe("engagement writes", () => {
  it("no browser writes anything, a chief or creator included", async () => {
    for (const writer of [db("chief", SECOND_FACTOR), db("creator", SECOND_FACTOR), db("member")]) {
      for (const c of ALL) {
        await assertFails(setDoc(doc(writer, path(c, "new1")), { id: "new1" }));
        await assertFails(updateDoc(doc(writer, path(c)), { status: "x" }));
        await assertFails(deleteDoc(doc(writer, path(c))));
      }
    }
  });
});
