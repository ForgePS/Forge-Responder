import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, BookOpenCheck, Boxes, FileBarChart, Lock, Settings, UserCheck } from "lucide-react";
import { useTenant } from "../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../lib/tenantPaths.js";
import {
  describeError, watchAttachments, watchBalances, watchChainHead, watchContainers, watchDiscrepancies, watchOpenPending,
  watchSettings, watchVerification,
} from "../lib/controlledSubstances/service.js";
import ChainStatus from "../components/controlledSubstances/ChainStatus.jsx";
import OnHandTab from "../components/controlledSubstances/OnHandTab.jsx";
import ActionModal from "../components/controlledSubstances/ActionModal.jsx";
import WitnessTab from "../components/controlledSubstances/WitnessTab.jsx";
import LedgerTab from "../components/controlledSubstances/LedgerTab.jsx";
import DiscrepanciesTab from "../components/controlledSubstances/DiscrepanciesTab.jsx";
import ReportsTab from "../components/controlledSubstances/ReportsTab.jsx";
import SetupTab from "../components/controlledSubstances/SetupTab.jsx";
import "../styles/ems-inventory.css";
import "../styles/controlledSubstances.css";

/**
 * Controlled substances (EMS slice E5): Schedule II–V medications from the EMS Medications
 * catalog, tracked in safes, unit lock boxes and drug bags on an append-only, hash-chained
 * ledger. Waste, removals, counts and seal changes need a second member to witness.
 */
export default function ControlledSubstancesPage({ permissions, isCreator, user }) {
  const { departmentId } = useTenant();
  const has = (key) => isCreator || permissions?.[key] === true;
  const canManage = has("manageControlledSubstances");
  const canUse = canManage || has("useControlledSubstances");
  const ready = departmentId && departmentId !== PLATFORM_SCOPE_ID;

  const [tab, setTab] = useState("onHand");
  const [containers, setContainers] = useState([]);
  const [balances, setBalances] = useState([]);
  const [pending, setPending] = useState([]);
  const [discrepancies, setDiscrepancies] = useState([]);
  const [attachments, setAttachments] = useState([]);
  const [head, setHead] = useState(null);
  const [verification, setVerification] = useState(null);
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [action, setAction] = useState(null);

  useEffect(() => {
    if (!ready) return undefined;
    const onError = (e) => setError(describeError(e));
    const stops = [
      watchContainers(departmentId, setContainers, onError),
      watchBalances(departmentId, setBalances, onError),
      watchOpenPending(departmentId, setPending, onError),
      watchDiscrepancies(departmentId, setDiscrepancies, onError),
      watchAttachments(departmentId, setAttachments, onError),
      watchChainHead(departmentId, setHead, onError),
      watchVerification(departmentId, setVerification, onError),
      watchSettings(departmentId, setSettings, () => setSettings(null)),
    ];
    return () => stops.forEach((stop) => stop());
  }, [departmentId, ready]);

  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(""), 10000);
    return () => clearTimeout(timer);
  }, [message]);

  const now = new Date().toISOString();
  const livePending = useMemo(() => pending.filter((p) => p.expiresAt > now), [pending, now]);
  const forMe = livePending.filter((p) => p.actor?.uid !== user?.uid).length;
  const openDiscrepancies = discrepancies.filter((d) => d.status !== "resolved").length;
  const containersById = useMemo(() => Object.fromEntries(containers.map((c) => [c.id, c])), [containers]);

  const tabs = [
    { id: "onHand", label: "On hand", icon: Boxes },
    { id: "witness", label: `Witness${livePending.length ? ` (${forMe}/${livePending.length})` : ""}`, icon: UserCheck },
    { id: "ledger", label: "Ledger", icon: BookOpenCheck },
    { id: "discrepancies", label: `Discrepancies${openDiscrepancies ? ` (${openDiscrepancies})` : ""}`, icon: AlertTriangle },
    { id: "reports", label: "Reports", icon: FileBarChart },
    ...(canManage ? [{ id: "setup", label: "Setup", icon: Settings }] : []),
  ];

  const done = (text) => { setAction(null); setMessage(text); };

  return (
    <div className="module-page ems-inventory-page cs-page">
      <section className="module-heading cs-no-print">
        <div>
          <span className="module-icon"><Lock size={22} /></span>
          <div>
            <h1>Controlled Substances</h1>
            <p>Schedule II–V medications by safe, unit box and drug bag. Every entry is permanent and linked to the one before it.</p>
          </div>
        </div>
        {ready ? <ChainStatus departmentId={departmentId} head={head} verification={verification} onMessage={setMessage} onError={setError} /> : null}
      </section>
      {!ready ? <p className="occupancy-muted">Choose a department in the workspace menu first.</p> : (
        <>
          <section className="cert-toolbar cs-no-print">
            <div className="segmented-control" role="tablist" aria-label="Controlled substance views">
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
          {error ? <div className="checklist-missing-alert cs-no-print" role="alert">{error} <button type="button" className="link-button" onClick={() => setError("")}>Dismiss</button></div> : null}
          {message ? <div className="df-success cs-no-print" role="status">{message}</div> : null}
          {tab === "onHand" ? (
            <OnHandTab containers={containers} balances={balances} pending={livePending} canUse={canUse} canManage={canManage}
              onAction={setAction} onShowWitness={() => setTab("witness")} />
          ) : null}
          {tab === "witness" ? (
            <WitnessTab departmentId={departmentId} pending={livePending} user={user} canUse={canUse} canManage={canManage}
              witnessMinutes={settings?.witnessMinutes} onMessage={setMessage} />
          ) : null}
          {tab === "ledger" ? (
            <LedgerTab departmentId={departmentId} containers={containers} attachments={attachments} canManage={canManage} canUse={canUse}
              onMessage={setMessage} />
          ) : null}
          {tab === "discrepancies" ? (
            <DiscrepanciesTab departmentId={departmentId} discrepancies={discrepancies} canManage={canManage} onMessage={setMessage} />
          ) : null}
          {tab === "reports" ? (
            <ReportsTab departmentId={departmentId} containers={containers} containersById={containersById} discrepancies={discrepancies} settings={settings} />
          ) : null}
          {tab === "setup" && canManage ? (
            <SetupTab departmentId={departmentId} containers={containers} balances={balances} settings={settings} onMessage={setMessage} />
          ) : null}
          {action ? (
            <ActionModal departmentId={departmentId} preset={action} containers={containers} balances={balances} canUse={canUse} canManage={canManage}
              user={user} onClose={() => setAction(null)} onDone={done} />
          ) : null}
        </>
      )}
    </div>
  );
}
