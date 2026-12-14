import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Armchair, Building2, ClipboardList, FileSpreadsheet, Gauge, History, ScanFace, Settings, ShieldCheck, Shirt, Wind,
} from "lucide-react";
import { useTenant } from "../../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../../lib/tenantPaths.js";
import { buildStationDetailsFromProfile, stationNamesFromDetails } from "../../lib/stationProfile.js";
import { listFleetAssets } from "../../lib/fleet/fleetAssetService.js";
import { pageSlug } from "../../lib/pageUrl.js";
import { FleetSummary } from "../shell/ui.jsx";
import {
  DEFAULT_SETTINGS, GEAR_CATEGORIES, GEAR_PAGE, GEAR_PARAM, SCBA_CATEGORIES, SCBA_PAGE, complianceSummary, fitTestStatus,
} from "../../lib/ppe/ppeDisplay.js";
import {
  describeError, watchFitTests, watchItems, watchProviders, watchScbaTests, watchSettings, watchWorkOrders,
} from "../../lib/ppe/ppeService.js";
import GearTable from "./GearTable.jsx";
import GearDetailModal from "./GearDetailModal.jsx";
import GearFormModal from "./GearFormModal.jsx";
import ComplianceTab from "./ComplianceTab.jsx";
import ProvidersTab from "./ProvidersTab.jsx";
import WorkOrdersTab from "./WorkOrdersTab.jsx";
import PpeHistoryTab from "./PpeHistoryTab.jsx";
import PpeSettingsTab from "./PpeSettingsTab.jsx";
import PpeRemindersPanel from "./PpeRemindersPanel.jsx";
import GearImportTab from "./GearImportTab.jsx";
import FitTestsTab from "./FitTestsTab.jsx";
import ScbaTestsTab from "./ScbaTestsTab.jsx";
import SeatsTab from "./SeatsTab.jsx";
import "../../styles/ems-inventory.css";
import "../../styles/ems-equipment.css";
import "../../styles/ppe.css";

/** Keep ?gear=<id> in the address while an item is open, so it can be shared and survives a reload. */
function setGearParam(id) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (id) url.searchParams.set(GEAR_PARAM, id);
  else url.searchParams.delete(GEAR_PARAM);
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
    window.history.replaceState(window.history.state, "", next);
  }
}
const gearParam = () => (typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get(GEAR_PARAM) || "");

/**
 * The PPE & Gear page (variant "gear") and the SCBA page (variant "scba"): one set of
 * gear items, filtered to the page's kinds, with the tabs each page needs.
 */
export default function PpeWorkspace({ variant, permissions, isCreator, personnel = [] }) {
  const { departmentId, profile } = useTenant();
  const has = (key) => isCreator || permissions?.[key] === true;
  const can = { view: has("viewPpe"), service: has("servicePpe") || has("managePpe"), manage: has("managePpe") };
  const ready = departmentId && departmentId !== PLATFORM_SCOPE_ID;
  const departmentName = profile?.shortName || profile?.name || "";
  const scbaPage = variant === "scba";
  const categories = scbaPage ? SCBA_CATEGORIES : GEAR_CATEGORIES;

  const [tab, setTab] = useState("items");
  const [items, setItems] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [settingsDoc, setSettingsDoc] = useState({});
  const [providers, setProviders] = useState([]);
  const [workOrders, setWorkOrders] = useState([]);
  const [fitTests, setFitTests] = useState([]);
  const [scbaTests, setScbaTests] = useState([]);
  const [fleetAssets, setFleetAssets] = useState([]);
  const [openId, setOpenId] = useState(gearParam);
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const settings = useMemo(() => ({ ...DEFAULT_SETTINGS, ...settingsDoc }), [settingsDoc]);

  useEffect(() => {
    if (!ready) return undefined;
    const fail = (e) => { setError(describeError(e)); setLoaded(true); };
    const stops = [
      watchItems(departmentId, (rows) => { setItems(rows); setLoaded(true); }, fail),
      watchSettings(departmentId, setSettingsDoc, () => setSettingsDoc({})),
      watchProviders(departmentId, setProviders, () => setProviders([])),
      ...(scbaPage
        ? [watchFitTests(departmentId, setFitTests, fail), watchScbaTests(departmentId, setScbaTests, fail)]
        : [watchWorkOrders(departmentId, setWorkOrders, fail)]),
    ];
    return () => stops.forEach((stop) => stop());
  }, [departmentId, ready, scbaPage]);

  useEffect(() => {
    if (!ready) return undefined;
    let live = true;
    listFleetAssets(departmentId).then((rows) => { if (live) setFleetAssets(rows || []); }).catch(() => {});
    return () => { live = false; };
  }, [departmentId, ready]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 6000);
    return () => clearTimeout(timer);
  }, [message]);

  // Leaving the page drops ?gear from the address (checked after the app has updated ?page).
  useEffect(() => () => {
    window.setTimeout(() => {
      const page = new URLSearchParams(window.location.search).get("page");
      if (![pageSlug(GEAR_PAGE), pageSlug(SCBA_PAGE)].includes(page)) setGearParam("");
    }, 0);
  }, []);

  const open = useCallback((id) => { setOpenId(id); setGearParam(id); }, []);
  const close = useCallback(() => { setOpenId(""); setGearParam(""); }, []);
  const stations = stationNamesFromDetails(buildStationDetailsFromProfile(profile || {}));
  const item = openId ? items.find((i) => i.id === openId) : null;

  const summary = useMemo(() => {
    const scoped = items.filter((i) => categories.includes(i.category));
    const c = complianceSummary(scoped, undefined, settings);
    const base = [
      ["Active items", c.activeCount, "info"],
      ["Nothing overdue", `${c.compliancePercent}%`, c.compliancePercent >= 95 ? "success" : "warning"],
      ["Contaminated", c.lists.contaminated.length, c.lists.contaminated.length ? "critical" : "success"],
      ["Out for service", c.lists.outForService.length, "warning"],
    ];
    if (scbaPage) {
      const fits = fitTestStatus(fitTests, undefined, settings);
      return [...base,
        ["Flow or hydro test overdue", c.lists.flowTestOverdue.length + c.lists.hydroTestOverdue.length, "critical"],
        ["Fit tests overdue or failed", fits.filter((f) => ["overdue", "failed"].includes(f.state)).length, "critical"]];
    }
    return [...base,
      ["Advanced inspection overdue", c.lists.inspectionOverdue.length, "critical"],
      ["Reaching or past retirement", c.lists.retirementSoon.length + c.lists.retirementPast.length, "warning"]];
  }, [items, categories, settings, scbaPage, fitTests]);

  const tabs = scbaPage
    ? [
      { id: "items", label: "Packs, cylinders, facepieces", icon: Wind },
      { id: "compliance", label: "Compliance", icon: ShieldCheck },
      { id: "fit", label: "Fit tests", icon: ScanFace },
      { id: "tests", label: "Flow and hydro tests", icon: Gauge },
      { id: "seats", label: "Seats", icon: Armchair },
      { id: "history", label: "History", icon: History },
    ]
    : [
      { id: "items", label: "Gear", icon: Shirt },
      { id: "compliance", label: "Compliance", icon: ShieldCheck },
      { id: "workOrders", label: "Work orders and billing", icon: ClipboardList },
      { id: "providers", label: "Service providers", icon: Building2 },
      { id: "history", label: "History", icon: History },
      ...(can.manage ? [{ id: "import", label: "Import", icon: FileSpreadsheet }, { id: "settings", label: "Settings", icon: Settings }] : []),
    ];

  return (
    <div className="module-page ems-inventory-page ems-equipment-page ppe-page">
      <section className="module-heading">
        <div>
          <span className="module-icon">{scbaPage ? <Wind size={22} /> : <Shirt size={22} />}</span>
          <div>
            <h1>{scbaPage ? "SCBA" : "PPE & Gear"}</h1>
            <p>{scbaPage
              ? "SCBA packs, cylinders and facepieces: annual flow tests, hydrostatic tests and service life, member fit tests, and seat assignments (NFPA 1850)."
              : "Turnout gear and other PPE: who has it, inspections, cleanings, contamination, repairs, retirement and service providers (NFPA 1850)."}</p>
          </div>
        </div>
      </section>
      {!ready ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p> : (
        <>
          <FleetSummary items={summary} />
          <section className="cert-toolbar">
            <div className="segmented-control" role="tablist" aria-label={scbaPage ? "SCBA views" : "PPE views"}>
              {tabs.map((t) => {
                const Icon = t.icon;
                return (
                  <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? "active" : ""} onClick={() => setTab(t.id)}>
                    <Icon size={14} /> {t.label}
                  </button>
                );
              })}
            </div>
          </section>
          {error ? <div className="checklist-missing-alert" role="alert">{error}</div> : null}
          {message ? <div className="df-success" role="status">{message}</div> : null}
          {openId && loaded && !item ? (
            <div className="checklist-missing-alert" role="alert">
              That item isn't in this department, or you don't have access to it.
              <button type="button" className="link-button" onClick={close}>Dismiss</button>
            </div>
          ) : null}
          {!loaded && !error ? <div className="page-loading" role="status">Loading…</div> : null}

          {tab === "items" ? (
            <GearTable title={scbaPage ? "SCBA" : "Gear"} icon={scbaPage ? Wind : Shirt} items={items} categories={categories} settings={settings}
              canManage={can.manage} departmentName={departmentName} onOpen={open} onAdd={() => setEditing({})} showSeat={scbaPage} />
          ) : null}
          {tab === "compliance" ? <ComplianceTab items={items} categories={categories} settings={settings} onOpen={open} /> : null}
          {tab === "workOrders" ? (
            <WorkOrdersTab departmentId={departmentId} items={items} providers={providers} workOrders={workOrders} can={can} onMessage={setMessage} onOpenItem={open} />
          ) : null}
          {tab === "providers" ? <ProvidersTab departmentId={departmentId} providers={providers} canManage={can.manage} onMessage={setMessage} /> : null}
          {tab === "history" ? <PpeHistoryTab departmentId={departmentId} categories={categories} onOpen={open} /> : null}
          {tab === "settings" && can.manage ? (
            <>
              <PpeSettingsTab key={JSON.stringify(settingsDoc)} departmentId={departmentId} settings={settings} onMessage={setMessage} />
              <PpeRemindersPanel departmentId={departmentId} onMessage={setMessage} />
            </>
          ) : null}
          {tab === "import" && can.manage ? <GearImportTab departmentId={departmentId} onMessage={setMessage} /> : null}
          {tab === "fit" ? (
            <FitTestsTab departmentId={departmentId} fitTests={fitTests} personnel={personnel} items={items} settings={settings} canRecord={can.service} onMessage={setMessage} />
          ) : null}
          {tab === "tests" ? <ScbaTestsTab tests={scbaTests} onOpen={open} /> : null}
          {tab === "seats" ? <SeatsTab items={items} fleetAssets={fleetAssets} settings={settings} onOpen={open} /> : null}

          {item && !editing ? (
            <GearDetailModal departmentId={departmentId} item={item} can={can} settings={settings} providers={providers} personnel={personnel}
              stations={stations} fleetAssets={fleetAssets} departmentName={departmentName} onClose={close} onEdit={() => setEditing(item)} onMessage={setMessage} />
          ) : null}
          {editing ? (
            <GearFormModal departmentId={departmentId} record={editing.id ? editing : null}
              categories={editing.id ? [...new Set([editing.category, ...categories])] : categories}
              personnel={personnel} stations={stations} onClose={() => setEditing(null)}
              onDone={(text, id) => { setEditing(null); setMessage(text); if (id) open(id); }} />
          ) : null}
        </>
      )}
    </div>
  );
}
