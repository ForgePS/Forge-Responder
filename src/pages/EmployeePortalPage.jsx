import { Suspense, useEffect, useMemo, useState } from "react";
import {
  Activity,
  CalendarDays,
  Check,
  ChevronRight,
  CirclePlus,
  Clock3,
  ClipboardCheck,
  FileCheck2,
  FileText,
  Mail,
  Truck,
  UserRound,
  UserPlus,
  Wrench,
  X
} from "lucide-react";
import InternalEmailBoard from "../components/InternalEmailBoard.jsx";
import HelpDeskPage from "./HelpDeskPage.jsx";
import LeaveRequestForm from "../components/employee/LeaveRequestForm.jsx";
import LeaveRequestsPanel from "../components/scheduling/LeaveRequestsPanel.jsx";
import VacancyPickupPanel from "../components/employee/VacancyPickupPanel.jsx";
import MaintenanceIssueForm from "../components/employee/MaintenanceIssueForm.jsx";
import EmployeeTimeCard from "../components/employee/EmployeeTimeCard.jsx";
import ShiftTradeForm from "../components/employee/ShiftTradeForm.jsx";
import DailyLogPage from "./DailyLogPage.jsx";
import PersonnelActivityLogView from "../components/personnel/PersonnelActivityLogView.jsx";
import { createNotification, createPersonnelNotification } from "../lib/notificationService.js";
import { sendInternalEmail } from "../lib/internalEmailService.js";
import {
  buildBattalionChiefRecipientTokens,
  buildMaintenanceIssueMessageBody,
  buildMaintenanceWorkOrderRecord,
  defaultMaintenanceIssueForm,
  resolveAllBattalionChiefs,
  validateMaintenanceIssueForm,
} from "../lib/maintenanceIssueWorkflow.js";
import { createPortalDamageFormRecord } from "../lib/damageFormService.js";
import { createFleetWorkOrder } from "../lib/fleet/fleetWorkOrderService.js";
import { createDefect } from "../lib/fleet/fleetDefectService.js";
import { resolveFleetAsset } from "../lib/fleet/resolveFleetAsset.js";
import { portalReportToFleetWorkOrderInput } from "../lib/fleet/workOrderLoopLogic.js";
import { writeAuditLog } from "../lib/auditService.js";
import { findPersonnelForLeaveRequest } from "../lib/leaveAccrualIntegration.js";
import {
  appendActivityLogToPersonnel,
  buildShiftTradeActivityEntry,
  personHasActivityLogEntry,
} from "../lib/personnelActivityLog.js";
import {
  recordBelongsToEmployee,
  resolveEmployeeApparatus,
  resolveEmployeePerson,
  resolveEmployeeScheduleContext,
  tradeInvolvesEmployee,
  trainingBelongsToEmployee
} from "../lib/employeePortalUtils.js";
import { listMyAcademyTraining } from "../lib/academyIntegrations.js";
import {
  advanceShiftTradeApproval,
  buildLeaveApprovalMeta,
  isRotationShift,
  buildShiftTradeApprovalHint,
  buildShiftTradeApprovalMeta,
  buildShiftTradeDateWindow,
  leaveStatusDetail,
  advanceLeaveApproval,
  isLeaveAwaitingPerson,
  buildVacationDateWindow,
  calculateEndTime,
  formatSelectableDateRange,
  formatTimeLabel,
  isDayWithinRange,
  isVacationLeaveType,
  resolveShiftTradeActionRole,
  shiftTradeStatusDetail,
  validateSelectedDatesInRange,
} from "../lib/employeePortalWorkflow.js";
import { resolveShiftRotation, formatDayId, parseDayId } from "../lib/shiftCalendar.js";
import { buildWeekScheduleSnapshots } from "../lib/schedulingRoster.js";
import { buildSchedulingUnitOptions } from "../lib/schedulingSettings.js";
import { buildEmployeeDayDecorators } from "../lib/scheduleCalendarView.js";
import EmployeeScheduleHub from "../components/employee/EmployeeScheduleHub.jsx";
import EmployeeDailyRoster from "../components/employee/EmployeeDailyRoster.jsx";
import { resolveEmployeeVacancyDays, formatVacancyPickupSummary, buildVacancyPickupNotificationMessage } from "../lib/vacancyPickupWorkflow.js";
import { hasPermission } from "../lib/permissions.js";
import { formatRoleLabel } from "../lib/departmentMembership.js";
import MyProfile from "../components/profile/MyProfile.jsx";
import DashboardQuickLinks from "../components/employee/DashboardQuickLinks.jsx";
import { quickLinksPreferenceKey } from "../lib/dashboardQuickLinks.js";
import { saveUserPreferences } from "../lib/userPreferences.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useTenant } from "../context/TenantContext.jsx";
import { uniqueRecordId } from "../lib/recordIds.js";
import { acknowledgementKeys, hasAcknowledged, pendingForPerson, withAcknowledgement } from "../lib/documentAcknowledgement.js";
import DocumentViewerDialog from "../components/DocumentViewerDialog.jsx";
import { loadDepartmentMembership } from "../lib/departmentMembership.js";
import { uploadDamageReportPhotos } from "../lib/damageReportPhotos.js";
import { processLeaveDecision } from "../lib/leaveAccrualIntegration.js";

const CERT_ALERT_DAYS = 90;

/** Expired, due, or expiring within 90 days. */
function isCertificationAlert(item) {
  if (/due|expired|overdue/i.test(item?.status || "")) return true;
  const expires = new Date(item?.expires || "");
  if (Number.isNaN(expires.getTime())) return false;
  return expires.getTime() - Date.now() <= CERT_ALERT_DAYS * 86400000;
}

/** "2026-01-01" -> "Jan 1, 2026"; other values pass through. */
function formatShortDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ""));
  if (!match) return value || "";
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
import CallShiftOffers from "../components/employee/CallShiftOffers.jsx";
import EmployeeApparatusCheck from "../components/employee/EmployeeApparatusCheck.jsx";
import { PARITY_PORTAL_BY_NAME, parityComponent } from "../data/parityModules.js";
import MyTrainingHours from "../components/performance/MyTrainingHours.jsx";

const defaultLeaveForm = {
  type: "Vacation",
  selectedDates: [],
  dates: "",
  startTime: "0700",
  totalHours: "12",
  finishTime: "1900",
  finishTimeLabel: "19:00",
};

const defaultTradeForm = {
  give: "",
  receive: "",
  giveDayId: "",
  receiveDayId: "",
  giveShift: "",
  receiveShift: "",
  coverage: "",
};

function Panel({ title, icon: Icon, action, children }) {
  return (
    <section className="panel">
      <header><div><Icon size={15} /><strong>{title}</strong></div>{action}</header>
      <div className="panel-body">{children}</div>
    </section>
  );
}

function buildLeaveApprovalHint(person, personnel, leaveType, options = {}) {
  const meta = buildLeaveApprovalMeta(person, personnel, leaveType, options);
  const kind = leaveType || "Leave";
  if (meta.approvalRoute === "auto") {
    return `As Fire Chief, your ${kind.toLowerCase()} requests don't need approval. They're approved when you submit them.`;
  }
  if (meta.approvalRoute === "chief") {
    return meta.coveringFor
      ? `Your shift's Battalion Chief (${meta.coveringFor}) is on leave, so ${kind.toLowerCase()} requests are sent to ${meta.assignedApprover} for approval.`
      : `${kind} requests are sent to ${meta.assignedApprover} for approval.`;
  }
  const chief = meta.assignedBattalionChief;
  const chiefPerson = personnel.find((p) => p?.id === meta.assignedBattalionChiefId);
  const sameShift = chiefPerson && String(chiefPerson.shift || "").toLowerCase() === String(person?.shift || "").toLowerCase();
  // "your shift's Battalion Chief (Battalion C. Demo)" for platoon members; day staff
  // aren't on a shift, so just name the chief.
  const chiefLabel = sameShift ? `your shift's Battalion Chief (${chief})` : `${chief} (Battalion Chief)`;
  if (meta.approvalRoute === "officer-then-battalion") {
    return `${kind} requests go to your officer, ${meta.assignedOfficer}, first, then to ${chiefLabel} for final approval.`;
  }
  return `${kind} requests are sent to ${chiefLabel} for approval.`;
}

const LEAVE_STAGE_ROLE = { officer: "officer", battalionChief: "Battalion Chief", chief: "chief officer" };

/** "Waiting for your approval": leave and shift trades this member can approve now. */
function ApprovalQueue({ leaveActions = [], tradeActions = [], onDecideLeave, onDecideTrade }) {
  const total = leaveActions.length + tradeActions.length;
  return (
    <section className="panel employee-approval-queue">
      <header><div><Check size={15} /><strong>Waiting for your approval</strong></div><span className="employee-approval-count">{total}</span></header>
      <div className="panel-body">
        {leaveActions.map((request) => (
          <div className="employee-approval-row" key={request.id}>
            <div>
              <strong>{request.person} · {request.type}</strong>
              <span>{request.dates}{request.hours ? ` · ${request.hours}` : ""} · as {LEAVE_STAGE_ROLE[request.approvalStage] || "approver"}{request.coveringFor ? ` (covering for ${request.coveringFor})` : ""}</span>
            </div>
            <div className="inline-actions">
              <button type="button" className="primary-button" onClick={() => onDecideLeave(request.id, "Approved")}><Check size={13} /> Approve</button>
              <button type="button" className="secondary-button" onClick={() => onDecideLeave(request.id, "Denied")}><X size={13} /> Deny</button>
            </div>
          </div>
        ))}
        {tradeActions.map(({ trade, role }) => (
          <div className="employee-approval-row" key={trade.id}>
            <div>
              <strong>{trade.requestedBy} · Shift trade</strong>
              <span>{trade.give} → {trade.receive} · as {shiftTradeActionLabel(role)}</span>
            </div>
            <div className="inline-actions">
              <button type="button" className="primary-button" onClick={() => onDecideTrade(trade.id, "Approved")}><Check size={13} /> Approve</button>
              <button type="button" className="secondary-button" onClick={() => onDecideTrade(trade.id, "Denied")}><X size={13} /> Deny</button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function shiftTradeActionLabel(role = "") {
  if (role === "coverageMember") return "coverage member";
  if (role === "battalionChief") return "Battalion Chief";
  return "approver";
}

export default function EmployeePortalPage({
  current,
  onNavigate,
  membership,
  user,
  permissions = {},
  // Pages this person can pin as Dashboard quick links (from their menu).
  quickLinkOptions = [],
  // Render only the personal part of the dashboard (shown on the Command Dashboard).
  embedded = false,
  showInternalEmail = true,
  personnel = [],
  certifications = [],
  setCertifications,
  training = [],
  documents = [],
  setDocuments,
  leaveRequests = [],
  setLeaveRequests,
  shiftTrades = [],
  setShiftTrades,
  vacancyPickups = [],
  setVacancyPickups,
  callShifts = [],
  setCallShifts,
  scheduleDays = [],
  roster = [],
  apparatus = [],
  schedulingSettings = {},
  dailyLogs = [],
  setDailyLogs,
  shiftChangeTime,
  isCreator = false,
  workOrders = [],
  setWorkOrders,
  setPersonnel,
  shiftRotation,
  profileShifts = [],
  payPeriod = null,
  portalRules = null,
  payRules = null,
  departmentTitle = "",
  departmentLogoUrl = "",
  stationNames = [],
  timeCards = [],
  setTimeCards,
  previewPerson = null,
  onClearPreviewPerson,
  onPreviewPerson,
  // The Field App, built by App.jsx (null when this member can't open it).
  fieldApp = null,
}) {
  const { departmentId } = useTenant();
  const { patchMembership } = useAuth();
  const quickLinksKey = quickLinksPreferenceKey(membership);
  const savedQuickLinks = membership?.preferences?.[quickLinksKey];
  async function saveQuickLinks(next) {
    const previous = savedQuickLinks ?? null;
    const patch = { [quickLinksKey]: next ?? null };
    patchMembership({ preferences: patch });
    try {
      await saveUserPreferences(membership?.departmentId || departmentId, user?.uid, patch);
    } catch (error) {
      console.error("Failed to save quick links", error);
      patchMembership({ preferences: { [quickLinksKey]: previous } });
      setMessage("Couldn't save your quick links. Check your connection and try again.");
    }
  }
  const [message, setMessage] = useState("");
  const [viewingDocId, setViewingDocId] = useState("");
  const [academyTraining, setAcademyTraining] = useState([]);
  const [leaveForm, setLeaveForm] = useState(defaultLeaveForm);
  const [tradeForm, setTradeForm] = useState(defaultTradeForm);
  const [maintenanceForm, setMaintenanceForm] = useState(defaultMaintenanceIssueForm);
  const [submittingMaintenance, setSubmittingMaintenance] = useState(false);
  const calendarToday = new Date();
  const [scheduleCalendarYear, setScheduleCalendarYear] = useState(calendarToday.getFullYear());
  const [scheduleCalendarMonth, setScheduleCalendarMonth] = useState(calendarToday.getMonth());
  const [scheduleCalendarDayId, setScheduleCalendarDayId] = useState(formatDayId(calendarToday));
  const [scheduleHubTab, setScheduleHubTab] = useState("daily");
  const [weekRosterStartId, setWeekRosterStartId] = useState(formatDayId(calendarToday));

  const isScheduleSection = current === "My Schedule" || current === "Leave Requests" || current === "Shift Trades";

  useEffect(() => {
    if (current === "Leave Requests") {
      setScheduleHubTab("leave");
      onNavigate?.("My Schedule");
    } else if (current === "Shift Trades") {
      setScheduleHubTab("trades");
      onNavigate?.("My Schedule");
    }
  }, [current, onNavigate]);

  useEffect(() => {
    if (scheduleHubTab === "week") {
      setWeekRosterStartId(formatDayId(new Date()));
    }
  }, [scheduleHubTab]);

  const rotation = useMemo(
    () => resolveShiftRotation(shiftRotation, profileShifts),
    [shiftRotation, profileShifts]
  );

  const myPerson = useMemo(
    () => previewPerson || resolveEmployeePerson(personnel, membership, user),
    [previewPerson, personnel, membership, user]
  );

  useEffect(() => {
    let cancelled = false;

    async function loadAcademyCourses() {
      if (!departmentId || !myPerson?.forgePersonId) {
        setAcademyTraining([]);
        return;
      }
      try {
        const result = await listMyAcademyTraining(departmentId, {
          personnelId: myPerson.id,
          forgePersonId: myPerson.forgePersonId,
        });
        if (!cancelled) {
          setAcademyTraining(Array.isArray(result.training) ? result.training : []);
        }
      } catch {
        if (!cancelled) setAcademyTraining([]);
      }
    }

    loadAcademyCourses();
    return () => {
      cancelled = true;
    };
  }, [departmentId, myPerson?.id, myPerson?.forgePersonId, current]);

  useEffect(() => {
    let cancelled = false;

    async function syncPersonnelLink() {
      if (!departmentId || !user?.uid || previewPerson) return;

      const remoteMembership = await loadDepartmentMembership(departmentId, user.uid);
      if (cancelled || !remoteMembership?.personnelId) return;
      if (remoteMembership.personnelId === membership?.personnelId) return;

      patchMembership({ personnelId: remoteMembership.personnelId });
    }

    syncPersonnelLink();
    return () => { cancelled = true; };
  }, [
    departmentId,
    user?.uid,
    membership?.personnelId,
    patchMembership,
    previewPerson,
  ]);

  const leaveApprovalHint = useMemo(
    () => (myPerson
      ? buildLeaveApprovalHint(myPerson, personnel, leaveForm.type, { leaveRequests, rotation, dayIds: leaveForm.selectedDates })
      : ""),
    [myPerson, personnel, leaveForm.type, leaveForm.selectedDates, leaveRequests, rotation]
  );

  // Trade partners work a different platoon: they take your shift and you take theirs.
  const coverageOptions = useMemo(() => {
    if (!myPerson?.shift) return [];
    const shift = String(myPerson.shift).trim().toLowerCase();
    return personnel
      .filter(Boolean)
      .filter((person) => (
        person.id !== myPerson.id
        && String(person.shift || "").trim().toLowerCase() !== shift
        && isRotationShift(person.shift, rotation)
        && !/inactive|terminated/i.test(String(person.status || ""))
      ))
      .sort((a, b) => String(a.shift).localeCompare(String(b.shift)) || String(a.name).localeCompare(String(b.name)))
      .map((person) => ({ value: person.name, label: `${person.name} · ${person.shift}${person.rank ? ` · ${person.rank}` : ""}`, shift: person.shift }));
  }, [personnel, myPerson, rotation]);

  const scheduleContext = useMemo(
    () => resolveEmployeeScheduleContext(scheduleDays, myPerson, membership, rotation),
    [scheduleDays, myPerson, membership, rotation]
  );
  const myShift = scheduleContext.nextWorkDay;

  const myCerts = useMemo(
    () => certifications.filter((item) => recordBelongsToEmployee(item, membership, myPerson)),
    [certifications, membership, myPerson]
  );

  const myTraining = useMemo(() => {
    const fromList = training.filter((item) => trainingBelongsToEmployee(item, membership, myPerson));
    const merged = [...fromList];
    for (const row of academyTraining) {
      const already = merged.some(
        (item) =>
          item.id === row.id
          || (row.registrationId && item.registrationId === row.registrationId)
      );
      if (!already) merged.push(row);
    }
    return merged.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  }, [training, academyTraining, membership, myPerson]);

  const myAckIdentity = useMemo(() => ({
    personnelId: myPerson?.id || membership?.personnelId || "",
    uid: user?.uid || "",
    name: myPerson?.name || membership?.displayName || user?.displayName || user?.email || "",
  }), [myPerson, membership, user]);
  const myDocs = useMemo(
    () => pendingForPerson(documents, acknowledgementKeys(myAckIdentity)),
    [documents, myAckIdentity]
  );
  // Looked up from all documents so the viewer stays open after acknowledging.
  const viewingDoc = viewingDocId ? documents.find((item) => item.id === viewingDocId) || null : null;

  const myLeave = useMemo(
    () => leaveRequests.filter((item) => recordBelongsToEmployee(item, membership, myPerson)),
    [leaveRequests, membership, myPerson]
  );

  const myTrades = useMemo(
    () => shiftTrades.filter((item) => tradeInvolvesEmployee(item, membership, myPerson)),
    [shiftTrades, membership, myPerson]
  );

  const pendingTradeActions = useMemo(
    () => shiftTrades
      .filter((trade) => resolveShiftTradeActionRole(trade, myPerson, membership))
      .map((trade) => ({
        trade,
        role: resolveShiftTradeActionRole(trade, myPerson, membership),
      })),
    [shiftTrades, myPerson, membership]
  );

  // Leave requests waiting on this member (as officer, Battalion Chief, or Deputy/Fire Chief).
  const pendingLeaveActions = useMemo(
    () => leaveRequests.filter((request) => isLeaveAwaitingPerson(request, myPerson)),
    [leaveRequests, myPerson]
  );
  const approvalCount = pendingLeaveActions.length + pendingTradeActions.length;

  const tradeApprovalHint = useMemo(
    () => buildShiftTradeApprovalHint(tradeForm),
    [tradeForm]
  );

  const myPendingLeave = useMemo(
    () => myLeave.filter((item) => /pending/i.test(item.status || "")),
    [myLeave]
  );

  const apparatusUnitOptions = useMemo(
    () => [...new Set((apparatus || []).map((item) => item?.unit).filter(Boolean))]
      .sort((left, right) => left.localeCompare(right, undefined, { sensitivity: "base" })),
    [apparatus]
  );

  const submittedByName = myPerson?.name || membership?.displayName || "Employee";

  const myUnit = useMemo(
    () => resolveEmployeeApparatus(apparatus, myPerson, membership),
    [apparatus, myPerson, membership]
  );

  useEffect(() => {
    if (!myUnit?.unit) return;
    setMaintenanceForm((current) => (
      current.location ? current : { ...current, location: myUnit.unit }
    ));
  }, [myUnit?.unit]);

  const trainingDue = myTraining.filter((item) => item.status !== "Complete").length;
  const pendingTrades = myTrades.filter((item) => /pending|awaiting/i.test(item.status || "")).length;
  const myCertAlerts = myCerts.filter(isCertificationAlert);
  const certAlerts = myCertAlerts.length;
  const onRotation = Boolean(scheduleContext.onRotation);
  // Admins who aren't on a shift can preview the schedule tabs as a shift member.
  const shiftMembersForPreview = useMemo(
    () => (hasPermission(permissions, "accessAdminRms")
      ? personnel
        .filter((person) => person && isRotationShift(person.shift, rotation) && !/inactive|terminated/i.test(String(person.status || "")))
        .sort((a, b) => String(a.shift).localeCompare(String(b.shift)) || String(a.name).localeCompare(String(b.name)))
      : []),
    [permissions, personnel, rotation]
  );

  const canSubmitLeave = hasPermission(permissions, "submitLeaveRequests") || hasPermission(permissions, "accessAdminRms");
  const canSubmitTrades = hasPermission(permissions, "submitShiftTrades") || hasPermission(permissions, "accessAdminRms");
  const canSubmitMaintenance = hasPermission(permissions, "submitMaintenanceIssues") || hasPermission(permissions, "accessAdminRms");
  const canSubmitVacancyPickups = hasPermission(permissions, "submitVacancyPickups")
    || hasPermission(permissions, "submitLeaveRequests")
    || hasPermission(permissions, "accessAdminRms");
  const canViewInternalEmail = showInternalEmail && hasPermission(permissions, "viewInternalEmail");
  const canViewDailyLog = hasPermission(permissions, "viewDailyLog");
  const canEditDailyLog = hasPermission(permissions, "editDailyLog")
    || hasPermission(permissions, "editSchedule")
    || hasPermission(permissions, "accessAdminRms");
  const canUnlockDailyLog = isCreator || hasPermission(permissions, "manageSystemSettings");

  const vacancyDays = useMemo(
    () => {
      if (!myPerson?.shift) return [];
      return resolveEmployeeVacancyDays({
        personnel,
        person: myPerson,
        rotation,
        leaveRequests,
        roster,
        schedulingSettings,
        apparatus,
        scheduleDays,
      });
    },
    [personnel, myPerson, rotation, leaveRequests, roster, schedulingSettings, apparatus, scheduleDays]
  );

  const scheduleUnitOptions = useMemo(
    () => buildSchedulingUnitOptions(apparatus, schedulingSettings),
    [apparatus, schedulingSettings]
  );

  const employeeCalendarDecorators = useMemo(
    () => buildEmployeeDayDecorators({
      myPerson,
      membership,
      rotation,
      roster,
      personnel,
      leaveRequests,
      knownUnits: scheduleUnitOptions,
      shiftChangeTime,
      vacancyDays,
    }),
    [
      myPerson,
      membership,
      rotation,
      roster,
      personnel,
      leaveRequests,
      scheduleUnitOptions,
      shiftChangeTime,
      vacancyDays,
    ]
  );

  const rosterSnapshotOptions = useMemo(() => ({
    scheduleDays,
    rotation,
    roster,
    personnel,
    leaveRequests,
    schedulingSettings,
    apparatus,
  }), [scheduleDays, rotation, roster, personnel, leaveRequests, schedulingSettings, apparatus]);

  const weekSnapshots = useMemo(
    () => buildWeekScheduleSnapshots({
      ...rosterSnapshotOptions,
      referenceDayId: weekRosterStartId,
    }),
    [rosterSnapshotOptions, weekRosterStartId]
  );

  function shiftSelectedWeek(delta) {
    const date = parseDayId(weekRosterStartId);
    date.setDate(date.getDate() + (delta * 7));
    const nextId = formatDayId(date);
    setWeekRosterStartId(nextId);
    setScheduleCalendarDayId(nextId);
    setScheduleCalendarYear(date.getFullYear());
    setScheduleCalendarMonth(date.getMonth());
  }

  async function submitVacancyPickup(record) {
    if (!setVacancyPickups) return;
    setVacancyPickups((current) => [record, ...current]);
    await writeAuditLog(departmentId, {
      action: "create",
      module: "Scheduling",
      recordId: record.id,
      summary: formatVacancyPickupSummary(record),
      actorUid: user?.uid,
      actorName: membership?.displayName,
    });

    const notificationMessage = buildVacancyPickupNotificationMessage(record);
    if (record.assignedBattalionChiefId) {
      await createPersonnelNotification(departmentId, record.assignedBattalionChiefId, {
        title: "Vacancy pickup request",
        message: notificationMessage,
        module: "Scheduling",
        recordId: record.id,
      });
    } else {
      await createNotification(departmentId, {
        userId: "all",
        title: "Vacancy pickup request",
        message: notificationMessage,
        module: "Scheduling",
        recordId: record.id,
      });
    }
  }

  async function logAction(action, module, summary, recordId = "") {
    await writeAuditLog(departmentId, {
      action,
      module,
      recordId,
      summary,
      actorUid: user?.uid,
      actorName: membership?.displayName
    });
    await createNotification(departmentId, {
      userId: "all",
      title: `${module} update`,
      message: summary,
      module,
      recordId
    });
  }

  async function submitLeave() {
    if (!canSubmitLeave) {
      setMessage("Your role cannot submit leave requests.");
      return;
    }
    if (!leaveForm.selectedDates?.length) {
      setMessage("Select at least one day on the calendar for your leave request.");
      return;
    }

    const totalHours = parseFloat(leaveForm.totalHours);
    if (!totalHours || totalHours <= 0) {
      setMessage("Enter the total hours for your leave request.");
      return;
    }

    if (isVacationLeaveType(leaveForm.type)) {
      const vacationWindow = buildVacationDateWindow(new Date(), portalRules);
      const dateCheck = validateSelectedDatesInRange(
        leaveForm.selectedDates,
        vacationWindow.minDate,
        vacationWindow.maxDate
      );
      if (!dateCheck.valid) {
        setMessage(
          `Vacation requests can only include dates through ${formatSelectableDateRange(vacationWindow.minDate, vacationWindow.maxDate)} (${vacationWindow.maxAdvanceDays} days out).`
        );
        return;
      }
    }

    const endTime = calculateEndTime(leaveForm.startTime, totalHours);
    const approvalMeta = buildLeaveApprovalMeta(myPerson || {}, personnel, leaveForm.type, {
      leaveRequests,
      rotation,
      dayIds: leaveForm.selectedDates,
    });
    const id = uniqueRecordId("L");
    const record = {
      id,
      person: myPerson?.name || membership?.displayName || "Employee",
      personnelId: myPerson?.id || membership?.personnelId || "",
      type: leaveForm.type,
      dates: leaveForm.dates,
      selectedDates: leaveForm.selectedDates,
      startTime: leaveForm.startTime,
      totalHours: String(totalHours),
      finishTime: endTime.time,
      finishTimeLabel: endTime.label,
      hours: `${totalHours} hrs`,
      submittedAt: new Date().toISOString(),
      ...approvalMeta,
    };

    setLeaveRequests((current) => [record, ...current]);
    await logAction("create", "Employee Portal", `Leave request submitted by ${record.person}`, id);
    setMessage(`Leave request submitted — ${record.status}`);
    setLeaveForm(defaultLeaveForm);
  }

  async function submitTrade() {
    if (!canSubmitTrades) {
      setMessage("Your role cannot submit shift trades.");
      return;
    }
    if (!tradeForm.coverage?.trim()) {
      setMessage("Select the member you are trading with.");
      return;
    }
    if (!tradeForm.giveDayId || !tradeForm.receiveDayId) {
      setMessage("Select both the shift you are giving and the shift you want to receive on the calendars.");
      return;
    }

    const tradeWindow = buildShiftTradeDateWindow(myPerson || {}, rotation, new Date(), portalRules);
    const tradeDatesValid = [tradeForm.giveDayId, tradeForm.receiveDayId].every(
      (dayId) => isDayWithinRange(dayId, tradeWindow.minDate, tradeWindow.maxDate)
    );
    if (!tradeDatesValid) {
      setMessage(
        `Shift trades can only be scheduled from your earliest work date through ${formatSelectableDateRange(tradeWindow.minDate, tradeWindow.maxDate)}.`
      );
      return;
    }

    const approvalMeta = buildShiftTradeApprovalMeta(personnel, tradeForm, rotation);
    const id = uniqueRecordId("TR");
    const record = {
      id,
      requestedBy: myPerson?.name || membership?.displayName || "Employee",
      personnelId: myPerson?.id || membership?.personnelId || "",
      give: tradeForm.give,
      receive: tradeForm.receive,
      giveDayId: tradeForm.giveDayId,
      receiveDayId: tradeForm.receiveDayId,
      giveShift: tradeForm.giveShift,
      receiveShift: tradeForm.receiveShift,
      coverage: tradeForm.coverage,
      submitted: new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      submittedAt: new Date().toISOString(),
      ...approvalMeta,
    };
    setShiftTrades((current) => [record, ...current]);
    await logAction(
      "create",
      "Employee Portal",
      `Shift trade submitted by ${record.requestedBy} — awaiting ${record.assignedCoverageMember}`,
      id
    );
    setMessage(`Shift trade submitted — awaiting ${record.assignedCoverageMember}'s approval`);
    setTradeForm(defaultTradeForm);
  }

  /** Same steps as Scheduling → Leave Requests: advance the stage, deduct accruals when final. */
  async function decideLeaveApproval(requestId, decision) {
    const request = leaveRequests.find((item) => item.id === requestId);
    if (!request || !isLeaveAwaitingPerson(request, myPerson)) {
      setMessage("You can't act on this leave request.");
      return;
    }
    const approverName = myPerson?.name || membership?.displayName || "";
    const decidedBy = { decidedBy: approverName, decidedById: myPerson?.id || "", decidedAt: new Date().toISOString() };
    let patch;
    let resultMessage;
    if (decision === "Denied") {
      const result = processLeaveDecision(request, "Denied", personnel);
      patch = { ...result.leavePatch, approvalStage: "complete", ...decidedBy };
      resultMessage = result.message;
      if (result.personnelChanged && setPersonnel) setPersonnel(result.personnel);
    } else {
      const step = advanceLeaveApproval(request, "Approved");
      if (step.isFinal) {
        const result = processLeaveDecision({ ...request, ...step.leavePatch }, "Approved", personnel);
        patch = { ...step.leavePatch, ...result.leavePatch, ...decidedBy };
        resultMessage = result.message || step.message;
        if (result.personnelChanged && setPersonnel) setPersonnel(result.personnel);
      } else {
        patch = { ...step.leavePatch, officerApprovedBy: approverName };
        resultMessage = step.message;
      }
    }
    setLeaveRequests((current) => current.map((item) => (item.id === requestId ? { ...item, ...patch } : item)));
    await logAction(
      decision === "Approved" ? "approve" : "deny",
      "Employee Portal",
      `Leave request for ${request.person} ${decision.toLowerCase()} by ${approverName}`,
      requestId
    );
    setMessage(resultMessage || `Leave request ${decision.toLowerCase()}.`);
  }

  async function decideTradeApproval(tradeId, decision) {
    const trade = shiftTrades.find((item) => item.id === tradeId);
    if (!trade) return;

    const role = resolveShiftTradeActionRole(trade, myPerson, membership);
    if (!role) {
      setMessage("You cannot act on this shift trade.");
      return;
    }

    const approver = {
      personnelId: myPerson?.id || membership?.personnelId || "",
      name: myPerson?.name || membership?.displayName || "",
      shift: myPerson?.shift || membership?.assignedShift || "",
    };
    const step = advanceShiftTradeApproval(trade, decision, approver);
    const mergedTrade = { ...trade, ...step.tradePatch };

    setShiftTrades((current) => current.map((item) => (
      item.id === tradeId ? mergedTrade : item
    )));

    if (step.isFinal && decision === "Approved" && setPersonnel) {
      const entry = buildShiftTradeActivityEntry(mergedTrade);
      const person = findPersonnelForLeaveRequest(personnel, {
        personnelId: trade.personnelId,
        person: trade.requestedBy,
      });
      if (person && entry && !personHasActivityLogEntry(person, entry.id)) {
        setPersonnel((current) => appendActivityLogToPersonnel(current, person.id, entry));
      }
    }

    await logAction(
      decision === "Approved" ? "approve" : "deny",
      "Employee Portal",
      `Shift trade ${decision.toLowerCase()} by ${approver.name} (${shiftTradeActionLabel(role)})`,
      tradeId
    );
    setMessage(step.message);
  }

  async function submitMaintenanceIssue() {
    if (!canSubmitMaintenance) {
      setMessage("Your role cannot submit maintenance issues.");
      return;
    }

    const validationError = validateMaintenanceIssueForm(maintenanceForm);
    if (validationError) {
      setMessage(validationError);
      return;
    }

    setSubmittingMaintenance(true);
    try {
      // One id for the classic list row and the Fleet work order, so the Fleet sync never
      // copies this report twice (and two members submitting at once never share an id).
      const reportId = `WO-P${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;

      // Photos go up first: if they fail, nothing is sent and the member can try again.
      let photos = [];
      if ((maintenanceForm.photos || []).length) {
        try {
          photos = await uploadDamageReportPhotos(departmentId, reportId, maintenanceForm.photos);
        } catch (photoError) {
          console.error("Damage report photos failed to upload", photoError);
          setMessage("The photos couldn't be uploaded, so the report wasn't sent. Check your connection and submit again.");
          return;
        }
      }
      const report = { ...maintenanceForm, photos };

      const record = {
        ...buildMaintenanceWorkOrderRecord(report, submittedByName, workOrders.length),
        id: reportId,
      };

      // Fleet Work Orders is the one place work orders are handled. If this fails, the classic
      // row below is still saved and Fleet copies it the next time Fleet Work Orders loads.
      let fleetWorkOrder = null;
      let fleetDefect = null;
      const fleetActor = { actorUid: user?.uid || "", actorName: submittedByName };
      try {
        const { concern, ...fleetInput } = portalReportToFleetWorkOrderInput(report, record, submittedByName);
        const asset = await resolveFleetAsset(departmentId, fleetInput.unit).catch(() => null);
        const isFleetAsset = Boolean(asset?.id && String(asset.source || "").startsWith("fleet_"));
        if (concern && isFleetAsset) {
          fleetDefect = await createDefect(departmentId, {
            fleetAssetId: asset.id,
            fleetNumber: asset.fleetNumber,
            unitDesignation: asset.unitDesignation,
            source: "employee_portal",
            description: fleetInput.complaint,
            severity: concern === "out_of_service" ? "immediate_oos" : "critical",
            categoryName: "Damage report",
            status: "submitted",
          }, fleetActor).catch((defectError) => {
            console.warn("Damage report: defect not created", defectError);
            return null;
          });
        }
        fleetWorkOrder = await createFleetWorkOrder(departmentId, {
          ...fleetInput,
          id: reportId,
          workOrderNumber: reportId,
          fleetAssetId: isFleetAsset ? asset.id : "",
          workOrderType: fleetDefect ? "defect" : fleetInput.workOrderType,
          defectId: fleetDefect?.id || "",
        }, fleetActor);
      } catch (fleetError) {
        console.error("Damage report: Fleet work order not created", fleetError);
      }

      setWorkOrders((current) => [record, ...current]);

      const chiefs = resolveAllBattalionChiefs(personnel);
      const recipients = buildBattalionChiefRecipientTokens(personnel);
      const chiefLabel = chiefs.length
        ? chiefs.map((chief) => chief.name).join(", ")
        : "command staff";
      const subject = `Damage report — ${maintenanceForm.location}${
        maintenanceForm.equipment ? `: ${maintenanceForm.equipment}` : ""
      }`;

      await sendInternalEmail(departmentId, {
        subject,
        body: buildMaintenanceIssueMessageBody(report, submittedByName),
        category: "maintenance",
        priority: "high",
        recipients,
        recipientLabel: chiefLabel,
        fromUid: user?.uid || "",
        fromName: submittedByName,
        fromEmail: membership?.email || user?.email || "",
      });

      await writeAuditLog(departmentId, {
        action: "create",
        module: "Maintenance",
        recordId: record.id,
        summary: `Damage report submitted by ${submittedByName} for ${maintenanceForm.location}`,
        actorUid: user?.uid,
        actorName: membership?.displayName,
      });

      await createPortalDamageFormRecord(departmentId, report, record, submittedByName);

      const unitLabel = fleetWorkOrder?.unitDesignation || fleetWorkOrder?.fleetNumber || maintenanceForm.location;
      setMessage(fleetWorkOrder
        ? `Damage report submitted. Work order ${fleetWorkOrder.workOrderNumber} was opened for ${unitLabel}${
          fleetDefect ? " and the unit was flagged with a safety defect" : ""
        }, and ${chiefLabel} ${chiefs.length > 1 ? "were" : "was"} notified.`
        : `Damage report sent to ${chiefLabel}. The fleet work order could not be opened right now; it will be added automatically the next time an officer opens Fleet Work Orders.`);
      for (const photo of maintenanceForm.photos || []) {
        if (photo.previewUrl) URL.revokeObjectURL(photo.previewUrl);
      }
      setMaintenanceForm(defaultMaintenanceIssueForm());
    } catch (error) {
      console.error("Failed to submit maintenance issue", error);
      setMessage("Could not send the damage report. Try again or contact command staff.");
    } finally {
      setSubmittingMaintenance(false);
    }
  }

  async function acknowledgeDocument(docId) {
    const doc = documents.find((item) => item.id === docId);
    if (!doc || !setDocuments) return;
    setDocuments((current) =>
      current.map((item) => item.id === docId ? withAcknowledgement(item, myAckIdentity) : item)
    );
    await logAction("approve", "Documents", `Document acknowledged: ${doc.title}`, docId);
    setMessage(`Acknowledged ${doc.title}`);
  }

  // Dashboard pieces, shared by the full personal dashboard and the personal
  // part shown on the Command Dashboard (`embedded`) for people with department access.
  const quickLinksBlock = previewPerson ? null : (
    <DashboardQuickLinks
      options={quickLinkOptions}
      saved={savedQuickLinks}
      onSave={saveQuickLinks}
      onNavigate={onNavigate}
    />
  );
  const approvalsBlock = approvalCount ? (
    <ApprovalQueue
      leaveActions={pendingLeaveActions}
      tradeActions={pendingTradeActions}
      onDecideLeave={decideLeaveApproval}
      onDecideTrade={decideTradeApproval}
    />
  ) : null;
  const certPanel = (
    <Panel title="Certification Alerts" icon={FileCheck2}>
      <div className="operational-notes employee-cert-list">
        {myCertAlerts.map((item) => <p key={item.id}><time>{item.expires}</time><b>{item.type}</b><span>{item.status}</span></p>)}
        {!myCertAlerts.length && (
          <p className="operational-notes-empty">
            <b>All clear</b>
            <span>{myCerts.length ? `${myCerts.length} certification${myCerts.length === 1 ? "" : "s"} current; none expire in the next 90 days` : "No certifications on file"}</span>
          </p>
        )}
      </div>
    </Panel>
  );
  const requestsPanel = (
    <Panel title="Pending Requests" icon={CalendarDays}>
      <div className="operational-notes employee-leave-history">
        {myPendingLeave.map((item) => (
          <p key={item.id}>
            <time>{item.dates}</time>
            <b>{item.type}</b>
            <span>{leaveStatusDetail(item)}</span>
          </p>
        ))}
        {myTrades.filter((item) => /pending|awaiting/i.test(item.status || "")).map((item) => (
          <p key={item.id}><time>{item.submitted}</time><b>Shift trade</b><span>{shiftTradeStatusDetail(item)}</span></p>
        ))}
        {!myPendingLeave.length && !pendingTrades && <p className="operational-notes-empty"><b>No pending requests</b><span>Leave and trades will appear here</span></p>}
      </div>
    </Panel>
  );
  const docsPanel = (
    <Panel title="Documents to Acknowledge" icon={FileText}>
      <div className="operational-notes employee-doc-ack-list">
        {myDocs.map((item) => <p key={item.id} className="is-clickable" role="button" tabIndex={0} title="Open to read and acknowledge" onClick={() => setViewingDocId(item.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setViewingDocId(item.id); } }}><time>{formatShortDate(item.effectiveDate)}</time><b>{item.title}</b><span>{item.category}</span></p>)}
        {!myDocs.length && <p className="operational-notes-empty"><b>All caught up</b><span>No pending acknowledgements</span></p>}
      </div>
    </Panel>
  );
  const docViewer = viewingDoc ? (
    <DocumentViewerDialog
      doc={viewingDoc}
      acknowledged={hasAcknowledged(viewingDoc, acknowledgementKeys(myAckIdentity))}
      onAcknowledge={() => acknowledgeDocument(viewingDoc.id)}
      onClose={() => setViewingDocId("")}
    />
  ) : null;
  const pendingRequestCount = myPendingLeave.length + pendingTrades;

  if (embedded) {
    // Only what needs this person's attention; "all clear" panels stay off the Command Dashboard.
    const myPanels = [
      myCertAlerts.length ? ["certs", certPanel] : null,
      pendingRequestCount ? ["requests", requestsPanel] : null,
      myDocs.length ? ["docs", docsPanel] : null,
    ].filter(Boolean);
    return (
      <div className="employee-portal employee-portal-embedded">
        {message && <div className="success-banner">{message}<button onClick={() => setMessage("")}>×</button></div>}
        {quickLinksBlock}
        {approvalsBlock}
        {myPanels.length ? (
          <section className={`dashboard-grid my-work-grid my-work-grid-${myPanels.length}`} aria-label="Responder Hub">
            <h2 className="my-work-heading">Responder Hub</h2>
            {myPanels.map(([key, panel]) => <div key={key} className="dashboard-column">{panel}</div>)}
          </section>
        ) : null}
        {docViewer}
      </div>
    );
  }

  return (
    <div className="employee-portal">
      <section className="module-heading employee-portal-heading">
        <div>
          <span className="module-icon"><UserRound size={22} /></span>
          <div>
            <h1>{current || "Dashboard"}</h1>
            <p>
              {myPerson?.name || membership?.displayName || "Member"}
              {myPerson?.rank ? ` · ${myPerson.rank}` : ""}
              {myPerson?.shift ? ` · ${myPerson.shift}` : ""}
            </p>
          </div>
        </div>
      </section>

      {previewPerson ? (
        <div className="employee-preview-banner">
          <span>
            Viewing employee portal profile for <strong>{previewPerson.name || previewPerson.id}</strong>
          </span>
          {onClearPreviewPerson ? (
            <button type="button" className="secondary-button" onClick={onClearPreviewPerson}>
              Back to System Admin
            </button>
          ) : null}
        </div>
      ) : null}

      {message && <div className="success-banner">{message}<button onClick={() => setMessage("")}>×</button></div>}

      {current === "Dashboard" && (
        <>
          <section className="training-summary">
            {[["Next Shift", scheduleContext.isWorkDayToday && myPerson?.shift ? `Today · ${myPerson.shift}` : myShift ? `${myShift.date} · ${myShift.shift}` : (!onRotation && (myPerson?.shift || membership?.assignedShift) ? "Day staff" : "—"), "info"], ["Certification Alerts", certAlerts, certAlerts ? "warning" : "success"], ["Training Due", trainingDue, trainingDue ? "warning" : "success"], ["Documents", myDocs.length, myDocs.length ? "warning" : "success"], ["Pending Trades", pendingTrades, pendingTrades ? "warning" : "info"]].map(([label, value, tone]) => (
              <div key={label} className={`fleet-stat stat-${tone}`}><strong>{value}</strong><span>{label}</span></div>
            ))}
          </section>
          {quickLinksBlock}
          {approvalsBlock}
          <section className="dashboard-grid">
            <div className="dashboard-column">{certPanel}</div>
            <div className="dashboard-column">{requestsPanel}</div>
            <div className="dashboard-column">{docsPanel}</div>
          </section>
        </>
      )}

      {current === "My Profile" && (
        <Panel title="My Profile" icon={UserRound}>
          {myPerson ? (
            <>
              <MyProfile
                person={myPerson}
                setPersonnel={setPersonnel}
                certifications={myCerts}
                setCertifications={setCertifications}
                canEditCertifications={isCreator || hasPermission(permissions, "editCertifications")}
                isSelf={!previewPerson}
                user={previewPerson ? null : user}
                membership={previewPerson ? null : membership}
                roleLabel={previewPerson ? "" : formatRoleLabel(membership?.role, membership)}
                departmentId={departmentId}
                canEditAll={isCreator || ["editPersonnel", "manageUsers", "manageSystemSettings"].some((key) => hasPermission(permissions, key))}
                onNavigate={onNavigate}
              />
              <div style={{ marginTop: 24 }}>
                <h3 style={{ marginBottom: 8 }}>Leave & Shift History</h3>
                <p className="auth-help">Approved vacation, sick, military leave, and shift trades appear here automatically.</p>
                <PersonnelActivityLogView entries={myPerson.activityLog || []} />
              </div>
            </>
          ) : (
            <p className="auth-help">No personnel profile linked. Ask an admin to link your user to a personnel record in System Admin → Users.</p>
          )}
        </Panel>
      )}

      {isScheduleSection && (
        <Panel title="My Schedule" icon={CalendarDays}>
          <EmployeeScheduleHub
            activeTab={scheduleHubTab}
            onTabChange={setScheduleHubTab}
            calendarProps={{
              year: scheduleCalendarYear,
              month: scheduleCalendarMonth,
              onMonthChange: (year, month) => {
                setScheduleCalendarYear(year);
                setScheduleCalendarMonth(month);
              },
              referenceDayId: scheduleCalendarDayId,
              scheduleDays,
              rotation,
              profileShifts,
              selectedId: scheduleCalendarDayId,
              selectionMode: "single",
              onSelectDay: (cell) => setScheduleCalendarDayId(cell.id),
              decorateDay: employeeCalendarDecorators,
              leaveRequests,
              personnel,
              roster,
              showFilter: true,
              showLegend: true,
              showTodayButton: true,
            }}
            weekRosterProps={{
              weekSnapshots,
              selectedId: weekRosterStartId,
              onSelectDay: (cell) => setScheduleCalendarDayId(cell.id),
              rotation,
              onWeekChange: shiftSelectedWeek,
              apparatus,
              stationNames,
              departmentName: departmentTitle || "Fire and EMS",
              shiftChangeTime,
              personnel,
              schedulingSettings,
            }}
            summaryPanel={(
              <>
                <div className="cert-detail-grid employee-schedule-summary">
                  <div><span>Status</span><strong>{scheduleContext.isWorkDayToday ? "On duty today" : scheduleContext.offUntilLabel || (onRotation ? "—" : "Day staff")}</strong></div>
                  <div><span>Your Shift</span><strong>{myPerson?.shift || membership?.assignedShift || "—"}</strong></div>
                </div>
                {vacancyDays.length > 0 && (
                  <div className="employee-schedule-vacancies">
                    <h3>{onRotation ? "Open shifts on other platoons" : "Open shifts"}</h3>
                    <div className="operational-notes employee-vacancy-list">
                      {vacancyDays.slice(0, 5).map((day) => (
                        <p key={day.id}>
                          <time>{day.weekday} {day.date}</time>
                          <b>{day.vacancies.length} open slot{day.vacancies.length === 1 ? "" : "s"}</b>
                          <span>{day.vacancies.map((vacancy) => vacancy.label).join(" · ")}</span>
                        </p>
                      ))}
                    </div>
                    <button type="button" className="secondary-button" style={{ marginTop: 8 }} onClick={() => onNavigate?.("Open Vacancies")}>
                      Request vacancy pickup
                    </button>
                  </div>
                )}
              </>
            )}
            dailyRosterPanel={(
              <EmployeeDailyRoster
                scheduleDays={scheduleDays}
                rotation={rotation}
                roster={roster}
                personnel={personnel}
                leaveRequests={leaveRequests}
                shiftTrades={shiftTrades}
                schedulingSettings={schedulingSettings}
                apparatus={apparatus}
                stationNames={stationNames}
                departmentTitle={departmentTitle}
                shiftChangeTime={shiftChangeTime}
              />
            )}
            leavePanel={(
              <>
                {pendingLeaveActions.length ? (
                  <ApprovalQueue leaveActions={pendingLeaveActions} onDecideLeave={decideLeaveApproval} onDecideTrade={decideTradeApproval} />
                ) : null}
                {canSubmitLeave ? (
                  <>
                    <LeaveRequestForm
                      value={leaveForm}
                      onChange={setLeaveForm}
                      myPerson={myPerson}
                      scheduleDays={scheduleDays}
                      rotation={rotation}
                      approvalHint={leaveApprovalHint}
                      payPeriod={payPeriod}
                      portalRules={portalRules}
                      leaveRequests={leaveRequests}
                      personnel={personnel}
                      roster={roster}
                    />
                    <button className="primary-button" style={{ marginTop: 12 }} onClick={submitLeave}>
                      <CirclePlus size={14} /> Submit Leave Request
                    </button>
                  </>
                ) : (
                  <p className="auth-help">Your role can view leave history but cannot submit new requests.</p>
                )}
                <LeaveRequestsPanel
                  showEmbedded
                  leaveRequests={myLeave}
                  setLeaveRequests={setLeaveRequests}
                  personnel={personnel}
                  setPersonnel={setPersonnel}
                  canManage={hasPermission(permissions, "accessAdminRms") || hasPermission(permissions, "editSchedule")}
                  allowSelfDeletePending={canSubmitLeave}
                  selfPersonnelId={myPerson?.id || membership?.personnelId || ""}
                  title="My Leave Requests"
                />
              </>
            )}
            tradesPanel={(
              <>
                {!onRotation ? (
                  <div className="employee-trade-not-on-shift">
                    <strong>Shift trades are for A, B and C Shift members</strong>
                    <span>
                      {`You're on ${myPerson?.shift || membership?.assignedShift || "day staff"}, so you don't have rotation shifts to trade. `}
                      {pendingTradeActions.length ? "Trades waiting for your approval are listed below." : "Trades that need your approval will show here."}
                    </span>
                    {onPreviewPerson && shiftMembersForPreview.length ? (
                      <label className="employee-trade-preview">
                        <span>To check the setup, see this tab as a shift member:</span>
                        <select
                          value=""
                          onChange={(event) => { if (event.target.value) onPreviewPerson(event.target.value); }}
                        >
                          <option value="">Preview as…</option>
                          {shiftMembersForPreview.map((person) => (
                            <option key={person.id} value={person.id}>{person.name} · {person.shift}{person.rank ? ` · ${person.rank}` : ""}</option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>
                ) : canSubmitTrades ? (
                  <>
                    <ShiftTradeForm
                      value={tradeForm}
                      onChange={setTradeForm}
                      myPerson={myPerson}
                      scheduleDays={scheduleDays}
                      rotation={rotation}
                      coverageOptions={coverageOptions}
                      payPeriod={payPeriod}
                      portalRules={portalRules}
                      leaveRequests={leaveRequests}
                      personnel={personnel}
                      roster={roster}
                      approvalHint={tradeApprovalHint}
                    />
                    <button className="primary-button" style={{ marginTop: 12 }} onClick={submitTrade}>
                      <CirclePlus size={14} /> Submit Trade
                    </button>
                  </>
                ) : (
                  <p className="auth-help">Your role can view trades but cannot submit new requests.</p>
                )}
                {pendingTradeActions.length ? (
                  <div className="operational-notes employee-trade-approvals" style={{ marginTop: 16 }}>
                    <p><b>Pending your approval</b><span>Review shift trades that need your sign-off</span></p>
                    {pendingTradeActions.map(({ trade, role }) => (
                      <div className="employee-trade-approval-row" key={trade.id}>
                        <p>
                          <time>{trade.submitted}</time>
                          <b>{trade.requestedBy}: {trade.give} → {trade.receive}</b>
                          <span>Awaiting your approval as {shiftTradeActionLabel(role)}</span>
                        </p>
                        <div className="inline-actions">
                          <button type="button" className="primary-button" onClick={() => decideTradeApproval(trade.id, "Approved")}>
                            <Check size={13} /> Approve
                          </button>
                          <button type="button" className="secondary-button" onClick={() => decideTradeApproval(trade.id, "Denied")}>
                            <X size={13} /> Deny
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
                <div className="operational-notes employee-trade-history" style={{ marginTop: 16 }}>
                  {myTrades.map((item) => (
                    <p key={item.id}>
                      <time>{item.submitted}</time>
                      <b>{item.give} → {item.receive}</b>
                      <span>{shiftTradeStatusDetail(item)}</span>
                    </p>
                  ))}
                  {!myTrades.length && <p><b>No shift trades</b><span>Submitted trades will appear here</span></p>}
                </div>
              </>
            )}
          />
        </Panel>
      )}

      {current === "Time Card" && (
        <Panel title="Time Card" icon={Clock3}>
          <EmployeeTimeCard
            myPerson={myPerson}
            membership={membership}
            payPeriod={payPeriod}
            payRules={payRules}
            scheduleDays={scheduleDays}
            leaveRequests={leaveRequests}
            roster={roster}
            personnel={personnel}
            schedulingSettings={schedulingSettings}
            apparatus={apparatus}
            shiftRotation={shiftRotation}
            shiftTrades={shiftTrades}
            departmentTitle={departmentTitle || "Fire and EMS"}
            departmentLogoUrl={departmentLogoUrl}
            shiftChangeTime={shiftChangeTime}
            timeCards={timeCards}
            setTimeCards={setTimeCards}
          />
        </Panel>
      )}

      {current === "Daily Log" && canViewDailyLog && (
        <DailyLogPage
          records={dailyLogs}
          setRecords={setDailyLogs}
          personnel={personnel}
          apparatus={apparatus}
          roster={roster}
          leaveRequests={leaveRequests}
          shiftTrades={shiftTrades}
          scheduleDays={scheduleDays}
          schedulingSettings={schedulingSettings}
          profileShifts={profileShifts}
          shiftRotation={shiftRotation}
          shiftChangeTime={shiftChangeTime}
          actingPerson={myPerson}
          canEdit={canEditDailyLog}
          canUnlock={canUnlockDailyLog}
        />
      )}

      {current === "My Certifications" && (
        <Panel title="My Certifications" icon={FileCheck2}>
          <div className="cert-table">
            <div className="cert-row cert-head"><span>Type</span><span>Expires</span><span>Renewal</span><span>Status</span></div>
            {myCerts.map((item) => <div className="cert-row" key={item.id}><span>{item.type}</span><span>{item.expires}</span><span>{item.renewal}</span><span>{item.status}</span></div>)}
            {!myCerts.length && <p className="empty-table">No certifications on file for your profile.</p>}
          </div>
          <p className="auth-help">Upload renewal documents through the admin Certifications module or request admin assistance.</p>
        </Panel>
      )}

      {PARITY_PORTAL_BY_NAME[current] && (() => {
        // Parity modules (docs/parity/PLAN.md): My PPE, My Exposures, My Incident Responses, My After Action Reviews, My Check-in.
        const PortalPage = parityComponent(PARITY_PORTAL_BY_NAME[current]);
        return (
          <Suspense fallback={<div className="page-loading" role="status">Loading…</div>}>
            <PortalPage person={myPerson} membership={membership} user={user} permissions={permissions} isCreator={isCreator} onNavigate={onNavigate} />
          </Suspense>
        );
      })()}

      {current === "My Training" && (
        <Panel title="My Training" icon={Activity}>
          <MyTrainingHours />
          <div className="training-table">
            <div className="training-row training-head"><span>Course</span><span>Date</span><span>Completion</span><span>Status</span></div>
            {myTraining.map((item) => (
              <div className="training-row" key={item.id}>
                <span>
                  {item.course}
                  {item.source === "forge_academy" ? <small className="muted"> · Academy</small> : null}
                </span>
                <span>{item.date}</span>
                <span>{item.completion}%</span>
                <span>{item.status}</span>
              </div>
            ))}
            {!myTraining.length && <p className="empty-table">No training assigned to your shift or profile yet.</p>}
          </div>
        </Panel>
      )}

      {current === "My Documents" && (
        <Panel title="My Documents" icon={FileText}>
          <div className="document-library">
            {myDocs.map((item) => (
              <button type="button" className="doc-row employee-doc-row" key={item.id} onClick={() => setViewingDocId(item.id)}>
                <span><strong>{item.title}</strong><small>{item.category}</small></span>
                <span className="employee-doc-row-action">Read &amp; acknowledge <ChevronRight size={16} aria-hidden="true" /></span>
              </button>
            ))}
            {!myDocs.length && <p className="empty-table">No pending document acknowledgements.</p>}
          </div>
        </Panel>
      )}

      {current === "Open Vacancies" && (
        <CallShiftOffers
          callShifts={callShifts}
          setCallShifts={setCallShifts}
          person={myPerson}
          onResponded={(record, response) => {
            logAction("update", "Scheduling", `${myPerson?.name || "A member"} ${response} the shift broadcast for ${record.dateLabel || record.dayId}`, record.id);
            setMessage(response === "accepted" ? "Thanks — your supervisor will confirm." : "Got it — you declined this shift.");
          }}
        />
      )}
      {current === "Open Vacancies" && (
        <Panel title="Opposite-Shift Vacancies & Pickup Requests" icon={UserPlus}>
          <VacancyPickupPanel
            person={myPerson}
            personnel={personnel}
            vacancyDays={vacancyDays}
            pickupRequests={vacancyPickups}
            onSubmitPickup={submitVacancyPickup}
            canSubmit={canSubmitVacancyPickups}
            rotation={rotation}
          />
        </Panel>
      )}

      {current === "Apparatus Checks" && (
        <Panel title="Apparatus Checks" icon={Truck}>
          <EmployeeApparatusCheck
            departmentId={departmentId}
            myUnit={myUnit}
            actor={{ actorUid: user?.uid || "", actorName: myPerson?.name || membership?.displayName || user?.email || "" }}
            permissions={permissions}
            isCreator={isCreator}
            onMessage={setMessage}
          />
        </Panel>
      )}

      {current === "Field App" && fieldApp}

      {current === "Help Desk" && <HelpDeskPage embedded />}

      {current === "Messages" && canViewInternalEmail && (
        <Panel title="Messages" icon={Mail}>
          <InternalEmailBoard compact onMessage={setMessage} personnelRecords={personnel} />
        </Panel>
      )}

      {current === "Maintenance Issues" && (
        <Panel title="Report Maintenance Issue" icon={Wrench}>
          {canSubmitMaintenance ? (
            <MaintenanceIssueForm
              value={maintenanceForm}
              onChange={setMaintenanceForm}
              apparatusOptions={apparatusUnitOptions}
              submittedByName={submittedByName}
              onSubmit={submitMaintenanceIssue}
              submitting={submittingMaintenance}
            />
          ) : (
            <p className="auth-help">Your role cannot submit maintenance issues.</p>
          )}
        </Panel>
      )}

      {docViewer}
    </div>
  );
}
