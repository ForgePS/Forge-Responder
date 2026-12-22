import { useEffect, useRef, useState } from "react";
import { BarChart3, Building2, CirclePlus, CalendarRange, Headset, Layers, LifeBuoy, Mail, MailCheck, ScrollText, Send, Settings, ShieldCheck } from "lucide-react";
import PlatformUsagePanel from "../components/platform/PlatformUsagePanel.jsx";
import PlatformAuditLogPanel from "../components/platform/PlatformAuditLogPanel.jsx";
import PlatformSecurityPanel from "../components/platform/PlatformSecurityPanel.jsx";
import NemsisStatePanel from "../components/platform/NemsisStatePanel.jsx";
import CreateDepartmentPanel from "../components/CreateDepartmentPanel.jsx";
import DepartmentBranchesPanel from "../components/DepartmentBranchesPanel.jsx";
import ArchivedDepartmentsPanel from "../components/ArchivedDepartmentsPanel.jsx";
import CreatorWorkspaceHero from "../components/CreatorWorkspaceHero.jsx";
import PlatformSubscriptionsPanel from "../components/PlatformSubscriptionsPanel.jsx";
import InternalEmailBoard from "../components/InternalEmailBoard.jsx";
import DepartmentModulesPanel from "../components/DepartmentModulesPanel.jsx";
import PlatformConfigPanel from "../components/PlatformConfigPanel.jsx";
import HelpDeskBoard from "../components/helpDesk/HelpDeskBoard.jsx";
import HelpDeskSettingsPanel from "../components/helpDesk/HelpDeskSettingsPanel.jsx";
import SupportStaffPanel from "../components/support/SupportStaffPanel.jsx";
import { ticketIdFromLocation } from "../lib/helpDesk/launch.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useTenant } from "../context/TenantContext.jsx";
import { readStoredWorkspaceId, writeStoredWorkspaceId } from "../lib/creatorConsoleWorkspace.js";
import {
  listPlatformDepartments,
  loadDepartmentProfile,
  loadDepartmentSettings,
  pruneGhostDepartmentBranches
} from "../lib/platformService.js";
import { PLATFORM_SCOPE_ID, isPlatformScope } from "../lib/tenantPaths.js";
import { resolveDepartmentBranchState } from "../lib/departmentBranchUtils.js";
import { normalizeSubscription } from "../lib/subscriptionUtils.js";

function workspaceCardSubtitle(department = {}) {
  return `Portal · /${department.id || ""}`;
}

function Panel({ title, icon: Icon, children, className = "" }) {
  return (
    <section className={`panel ${className}`.trim()}>
      <header><div><Icon size={15} /><strong>{title}</strong></div></header>
      <div className="panel-body">{children}</div>
    </section>
  );
}

const PLATFORM_TABS = [
  ["platform", "Platform Settings", Settings],
  ["modules", "Department Modules", Layers],
  ["departments", "Departments", Building2],
  ["subscriptions", "Subscriptions", CalendarRange],
  ["usage", "Usage", BarChart3],
  ["audit", "Audit Log", ScrollText],
  ["security", "Security", ShieldCheck],
  ["nemsisState", "State NEMSIS", Send],
  ["helpDesk", "Help Desk", LifeBuoy],
  ["supportStaff", "Support Staff", Headset],
  ["internalEmail", "Messages", Mail]
];

export default function CreatorConsolePage() {
  const { user, membership, isCreator } = useAuth();
  const { departmentId, setDepartmentId, platformConfig, profile, refreshDepartment } = useTenant();
  const [workspaceId, setWorkspaceId] = useState(readStoredWorkspaceId);
  // Links in help desk emails: /creator-console?helpDeskTicket=<id>
  const [helpDeskTicketId] = useState(() => ticketIdFromLocation());
  const [tab, setTab] = useState(() => (
    helpDeskTicketId ? "helpDesk" : isPlatformScope(readStoredWorkspaceId()) ? "platform" : "modules"
  ));
  const [departments, setDepartments] = useState([]);
  const [message, setMessage] = useState("");
  const [highlightCreate, setHighlightCreate] = useState(false);
  // Bumped on "Refresh department list" so the archived list reloads too.
  const [archivedRefreshKey, setArchivedRefreshKey] = useState(0);
  const workspaceChangeSourceRef = useRef("init");
  const createPanelRef = useRef(null);

  const inPlatformWorkspace = isPlatformScope(workspaceId);

  async function reload() {
    try {
      if (isCreator) {
        await pruneGhostDepartmentBranches();
      }

      const items = await listPlatformDepartments();

      const enriched = await Promise.all(items.map(async (department) => {
        const [settings, profile] = await Promise.all([
          loadDepartmentSettings(department.id),
          loadDepartmentProfile(department.id),
        ]);
        const subscription = normalizeSubscription(settings.subscription || department.subscription || {});
        return {
          ...department,
          address: profile.address || department.address || "",
          stateId: resolveDepartmentBranchState(department, profile),
          subscription: subscription.expirationDate ? subscription : null,
        };
      }));
      setDepartments(enriched);
    } catch (error) {
      console.error("Failed to load platform departments", error);
      const items = await listPlatformDepartments();
      setDepartments(items);
    }
  }

  useEffect(() => {
    reload();
  }, [isCreator]);

  useEffect(() => {
    if (inPlatformWorkspace && tab === "internalEmail") {
      setTab("departments");
    }
  }, [inPlatformWorkspace, tab]);

  useEffect(() => {
    if (workspaceChangeSourceRef.current === "local") {
      workspaceChangeSourceRef.current = "idle";
      return;
    }
    if (departmentId === workspaceId) return;
    setWorkspaceId(departmentId);
    setTab((current) => (current === "helpDesk" ? current : isPlatformScope(departmentId) ? "platform" : "modules"));
  }, [departmentId, workspaceId]);

  function selectWorkspace(nextWorkspaceId) {
    workspaceChangeSourceRef.current = "local";
    setWorkspaceId(nextWorkspaceId);
    writeStoredWorkspaceId(nextWorkspaceId);
    setDepartmentId(nextWorkspaceId);
    setTab(isPlatformScope(nextWorkspaceId) ? "platform" : "modules");
    setHighlightCreate(false);
  }

  function openCreateDepartment() {
    setTab("departments");
    setHighlightCreate(true);
    requestAnimationFrame(() => {
      createPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  async function handleDepartmentCreated(id) {
    await reload();
    await refreshDepartment();
    selectWorkspace(id);
    setTab("modules");
  }

  function openDepartment(id) {
    selectWorkspace(id);
    setMessage(`Switched to ${departments.find((item) => item.id === id)?.name || id}`);
  }

  function openDepartmentSubscriptions() {
    selectWorkspace(PLATFORM_SCOPE_ID);
    setTab("subscriptions");
    setMessage("Open Subscriptions to manage plans, billing status, and renewals.");
  }

  function openPlatformWorkspace() {
    selectWorkspace(PLATFORM_SCOPE_ID);
    setMessage("Switched to FORGE platform workspace");
  }

  const platformTitle = platformConfig?.platformTitle || "FORGE RMS";
  const activeDepartment = departments.find((item) => item.id === workspaceId);
  const activeLabel = inPlatformWorkspace
    ? platformTitle
    : (activeDepartment?.shortName || activeDepartment?.name || workspaceId);
  const visibleTabs = (inPlatformWorkspace
    ? PLATFORM_TABS.filter(([id]) => id !== "internalEmail")
    : PLATFORM_TABS.filter(([id]) => !["platform", "subscriptions", "usage", "audit", "security", "nemsisState", "supportStaff"].includes(id))
  ).filter(([id]) => isCreator || !["subscriptions", "usage", "audit", "security", "nemsisState", "helpDesk"].includes(id));

  return (
    <div className="module-page platform-admin-page">
      <CreatorWorkspaceHero
        workspaceId={workspaceId}
        departments={departments}
        platformConfig={platformConfig}
        profile={profile}
      />

      {!inPlatformWorkspace && (
        <div className="platform-scope-banner">
          <strong>You are editing a department branch.</strong>
          <span>Switch to the main FORGE platform workspace to change company-wide branding, create new departments, or edit the module catalog.</span>
          <button className="primary-button" type="button" onClick={openPlatformWorkspace}>
            Open FORGE platform workspace
          </button>
        </div>
      )}

      {inPlatformWorkspace && (
        <div className="platform-scope-banner platform-create-banner">
          <strong>Add agency branches from the FORGE platform workspace.</strong>
          <span>Each department gets its own portal URL, profile, module controls, and messages board.</span>
          <button className="primary-button" type="button" onClick={openCreateDepartment}>
            <CirclePlus size={14} /> Create new department platform
          </button>
        </div>
      )}

      <section className="platform-workspace-grid">
        <button
          type="button"
          className={`platform-workspace-card ${inPlatformWorkspace ? "active" : ""}`}
          onClick={openPlatformWorkspace}
        >
          <span className="platform-workspace-kind">Main platform</span>
          <strong>{platformTitle}</strong>
          <span>{platformConfig?.name || "FORGE PUBLIC SAFETY"}</span>
          {inPlatformWorkspace && <em>Active workspace</em>}
        </button>
        {departments.map((department) => (
          <button
            key={department.id}
            type="button"
            className={`platform-workspace-card ${department.id === workspaceId && !inPlatformWorkspace ? "active" : ""}`}
            onClick={() => openDepartment(department.id)}
          >
            <span className="platform-workspace-kind">Department branch</span>
            <strong>{department.shortName || department.name || department.id}</strong>
            <span>{workspaceCardSubtitle(department)}</span>
            {department.id === workspaceId && !inPlatformWorkspace && <em>Active workspace</em>}
          </button>
        ))}
        <button
          type="button"
          className={`platform-workspace-card platform-workspace-card-new ${highlightCreate ? "active" : ""}`}
          onClick={openCreateDepartment}
        >
          <span className="platform-workspace-kind">Provision</span>
          <strong>+ New department</strong>
          <span>Create another agency platform</span>
        </button>
      </section>

      {message && (
        <div className="success-banner">
          {message}
          <button type="button" className="text-button" onClick={() => setMessage("")}>Dismiss</button>
        </div>
      )}

      <section className="training-summary">
        <div className="fleet-stat stat-info"><strong>{departments.length}</strong><span>Department Branches</span></div>
        <div className="fleet-stat stat-success"><strong>{activeLabel}</strong><span>Active Workspace</span></div>
        <div className="fleet-stat stat-info"><strong>{platformConfig?.availableModules?.length || 0}</strong><span>Platform Modules</span></div>
      </section>

      <section className="cert-toolbar admin-tab-toolbar">
        <div className="segmented-control admin-tab-bar platform-admin-tabs">
          {visibleTabs.map(([id, label]) => (
            <button key={id} type="button" className={tab === id ? "active" : ""} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>
      </section>

      {tab === "platform" && (
        <Panel title="Platform Settings" icon={Settings}>
          <PlatformConfigPanel onMessage={setMessage} />
        </Panel>
      )}

      {tab === "modules" && (
        <Panel title="Department Module Controls" icon={Layers}>
          <DepartmentModulesPanel onMessage={setMessage} onOpenDepartment={openDepartment} />
        </Panel>
      )}

      {tab === "departments" && (
        <section className="platform-departments-workspace">
          <div ref={createPanelRef} className={highlightCreate ? "create-department-highlight" : ""}>
            <Panel title="Create Department Platform" icon={CirclePlus}>
              <CreateDepartmentPanel
                user={user}
                departments={departments}
                onCreated={handleDepartmentCreated}
                onMessage={setMessage}
              />
            </Panel>
          </div>

          <Panel title="Department Branches" icon={Building2} className="platform-departments-branches-panel">
            <DepartmentBranchesPanel
              departments={departments}
              workspaceId={workspaceId}
              inPlatformWorkspace={inPlatformWorkspace}
              isCreator={isCreator}
              onReload={() => {
                setArchivedRefreshKey((current) => current + 1);
                return reload();
              }}
              onOpenDepartment={openDepartment}
              onManageSubscriptions={() => setTab("subscriptions")}
              onSetSubscriptionDates={openDepartmentSubscriptions}
            />
            {isCreator && (
              <ArchivedDepartmentsPanel
                user={user}
                refreshKey={archivedRefreshKey}
                onMessage={setMessage}
                onRestored={async () => {
                  await reload();
                  await refreshDepartment();
                }}
              />
            )}
          </Panel>
        </section>
      )}

      {tab === "subscriptions" && inPlatformWorkspace && isCreator && (
        <Panel title="Department Subscriptions" icon={CalendarRange}>
          <PlatformSubscriptionsPanel onMessage={setMessage} onOpenDepartment={openDepartment} />
        </Panel>
      )}

      {tab === "usage" && inPlatformWorkspace && isCreator && (
        <Panel title="Department Usage" icon={BarChart3}>
          <PlatformUsagePanel onMessage={setMessage} />
        </Panel>
      )}

      {tab === "audit" && inPlatformWorkspace && isCreator && (
        <Panel title="Audit Log" icon={ScrollText}>
          <PlatformAuditLogPanel />
        </Panel>
      )}

      {tab === "security" && inPlatformWorkspace && isCreator && (
        <Panel title="Two-factor login" icon={ShieldCheck}>
          <PlatformSecurityPanel />
        </Panel>
      )}

      {tab === "nemsisState" && inPlatformWorkspace && isCreator && (
        <Panel title="State NEMSIS submission" icon={Send}>
          <NemsisStatePanel departments={departments} />
        </Panel>
      )}

      {tab === "supportStaff" && inPlatformWorkspace && isCreator && (
        <Panel title="Forge Support staff" icon={Headset}>
          <SupportStaffPanel />
        </Panel>
      )}

      {tab === "helpDesk" && isCreator && (
        <>
          <Panel title={inPlatformWorkspace ? "Help Desk: every department" : `Help Desk: ${activeLabel}`} icon={LifeBuoy} className="hd-console-panel">
            {!inPlatformWorkspace ? (
              <p className="auth-help">Requests from <strong>{activeLabel}</strong> only. Switch to the platform workspace to see every department's queue.</p>
            ) : null}
            <HelpDeskBoard
              key={workspaceId}
              mode={inPlatformWorkspace ? "platform" : "department"}
              departmentId={inPlatformWorkspace ? "" : workspaceId}
              departmentName={inPlatformWorkspace ? "" : activeLabel}
              initialTicketId={helpDeskTicketId}
              canCreate={false}
              compact
            />
          </Panel>
          <Panel title={inPlatformWorkspace ? "Platform notification list" : `${activeLabel} notification list`} icon={MailCheck}>
            <HelpDeskSettingsPanel key={workspaceId} scope={inPlatformWorkspace ? "platform" : workspaceId} />
          </Panel>
        </>
      )}

      {tab === "internalEmail" && !inPlatformWorkspace && (
        <Panel title="Department Messages" icon={Mail}>
          <p className="auth-help">
            Preview the inbox for <strong>{activeLabel}</strong>. Personnel use this inside the department portal under
            Dashboard → Messages. Enable or disable the module under <strong>Department Modules</strong>.
          </p>
          <InternalEmailBoard compact onMessage={setMessage} />
        </Panel>
      )}

      <p className="auth-help platform-admin-hint">
        Signed in as {membership?.displayName || user?.email}. Use the workspace cards, top-bar selector, or <strong>Departments</strong> tab to add and manage agency platforms.
      </p>
    </div>
  );
}
