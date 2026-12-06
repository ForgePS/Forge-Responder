/**
 * FORGE FIELD quick cards: the categories on the home screen and the tools in
 * each one. Daily log and supply check-offs stay in the RMS.
 * A tool the person's role can't use is left out; "soon" marks tools not built
 * yet; "href" opens an outside site.
 */
import { useMemo } from "react";
import {
  Biohazard,
  BookOpen,
  BookMarked,
  Building,
  ClipboardCheck,
  ClipboardList,
  Droplets,
  FileSearch,
  FileWarning,
  Flame,
  Phone,
  Pill,
  Plus,
  Siren,
  Stethoscope,
  Syringe,
  Users,
  Waves,
} from "lucide-react";
import { useField } from "./fieldContext.jsx";
import { refItems } from "./fieldRefData.js";
import { localDate } from "./fieldValidation.js";
import { rmsPathFromFieldPath } from "./fieldPaths.js";
import { usableContacts, usableDrugDosages } from "./fieldAppConfig.js";
import { PILL_IDENTIFIER_URL } from "./fieldReference.js";
import { isShiftActive, normalizeCrewMembers, normalizeDevices, normalizeUnits, resolveShift, shiftSummary } from "../lib/pcr/crewUnitLists.js";


export function useQuickCards() {
  const { caps, config, refData, records, navigate, online, emsShift } = useField();
  const referenceDocs = refItems(refData, "referenceDocs");
  const emsDocs = referenceDocs.filter((doc) => doc.kind === "ems").length;
  const hazmatDocs = referenceDocs.filter((doc) => doc.kind === "hazmat").length;
  const doses = usableDrugDosages(config?.drugDosages).length;
  const contactCount = usableContacts(config?.contacts).length;
  const today = localDate();
  const assets = refItems(refData, "assets");

  const checkedToday = useMemo(() => {
    const ids = new Set();
    assets.forEach((asset) => {
      if (asset.lastCheckAt && localDate(new Date(asset.lastCheckAt)) === today) ids.add(asset.id);
    });
    records.forEach((record) => {
      if (record.kind === "truckCheck" && record.status !== "draft" && record.data?.completedAt && localDate(new Date(record.data.completedAt)) === today) {
        ids.add(record.data.assetId);
      }
    });
    return ids;
  }, [assets, records, today]);

  const hoseThisYear = refItems(refData, "hoseTests").length
    + records.filter((record) => record.kind === "hoseTest" && record.status !== "synced").reduce((sum, record) => sum + (record.data?.hoseIds?.length || 0), 0);
  const checkoffLists = refItems(refData, "checkoffLists");
  const emsLists = checkoffLists.filter((list) => list.kind === "ems");
  const doneToday = (kind) => new Set(records
    .filter((record) => record.kind === "checkoff" && record.status !== "draft" && record.data?.list?.kind === kind && record.data?.completedAt && localDate(new Date(record.data.completedAt)) === today)
    .map((record) => record.data.listId)).size;
  const assignedInspections = refItems(refData, "inspections");
  const planCount = refItems(refData, "preplans").length + refItems(refData, "legacyPlans").length;
  // Incident reports started here and not yet finished in the RMS.
  const incidentIds = new Set([
    ...refItems(refData, "incidents").map((report) => report.id),
    ...records.filter((record) => record.kind === "incident").map((record) => record.data?.id),
  ].filter(Boolean));
  const unsentIncidents = records.filter((record) => record.kind === "incident" && record.status !== "synced").length;
  const openPcrs = records.filter((record) => record.kind === "pcr" && record.status !== "synced");
  // Today's crew and unit, from the department's lists (RMS Patient Care Reports → Form settings).
  const crewUnitLists = useMemo(() => ({
    crewMembers: normalizeCrewMembers(config?.emsForm?.crewMembers),
    units: normalizeUnits(config?.emsForm?.units),
    devices: normalizeDevices(config?.emsForm?.devices),
  }), [config]);
  const hasCrewUnitLists = Boolean(crewUnitLists.crewMembers.length || crewUnitLists.units.length || crewUnitLists.devices.length
    || (Array.isArray(config?.emsForm?.reportDevices) && config.emsForm.reportDevices.length));
  const shiftText = isShiftActive(emsShift) ? shiftSummary(resolveShift(emsShift, crewUnitLists)) : "";

  // Quick cards. Daily log and supply check-offs stay in the RMS.
  const cards = [
    {
      key: "fire",
      icon: <Flame size={24} />,
      title: "Fire",
      tone: "red",
      items: [
        caps.truckChecks && {
          key: "truck",
          icon: <ClipboardCheck size={24} />,
          title: "Daily checks",
          detail: assets.length ? `${checkedToday.size} of ${assets.length} units checked today` : "Daily apparatus check",
          onClick: () => navigate("truckCheck"),
        },
        (caps.hydrants || caps.hydrantDamage) && {
          key: "hydrants",
          icon: <Droplets size={24} />,
          title: "Hydrant testing",
          detail: caps.hydrants ? "Inspect · Flow test · Report damage" : "Report hydrant damage",
          onClick: () => navigate("hydrants"),
        },
        caps.hoseTests && {
          key: "hose",
          icon: <Waves size={24} />,
          title: "Hose testing",
          detail: `${hoseThisYear} tested in ${new Date().getFullYear()}`,
          onClick: () => navigate("hoseTest"),
        },
        caps.preFirePlans && {
          key: "plans",
          icon: <Building size={24} />,
          title: "Pre-plans",
          detail: planCount ? `${planCount} plans on this device` : "Find a plan by address or nearest",
          onClick: () => navigate("plans"),
        },
      ],
    },
    {
      key: "ems",
      icon: <Stethoscope size={24} />,
      title: "EMS",
      tone: "blue",
      items: [
        caps.pcr && {
          key: "pcr-new",
          icon: <Plus size={24} />,
          title: "New patient care report",
          detail: openPcrs.length
            ? `${openPcrs.length} on this device not sent or posted yet`
            : "NEMSIS ePCR · works offline, encrypted on this phone",
          onClick: () => navigate("pcrForm"),
        },
        caps.pcr && {
          key: "ems-shift",
          icon: <Users size={24} />,
          title: "Crew and unit",
          detail: !hasCrewUnitLists ? "Not set up by your department yet"
            : shiftText ? `${shiftText} · filled into new reports` : "Set today's crew, unit and monitor",
          onClick: () => navigate("emsShift"),
        },
        caps.pcr && openPcrs.length > 0 && {
          key: "pcr-open",
          icon: <Stethoscope size={24} />,
          title: "Continue a report",
          detail: openPcrs[0].title,
          onClick: () => navigate("record", { localId: openPcrs[0].localId }),
        },
        caps.emsCheckoff && emsLists.length > 0 && {
          key: "ems-check",
          icon: <ClipboardCheck size={24} />,
          title: "EMS unit check-off",
          detail: `${doneToday("ems")} of ${emsLists.length} done today`,
          onClick: () => navigate("checkoffs", { kind: "ems" }),
        },
        caps.referenceDocs && {
          key: "protocols",
          icon: <BookOpen size={24} />,
          title: "EMS protocols",
          detail: emsDocs ? `${emsDocs} protocol${emsDocs === 1 ? "" : "s"} · saved for offline` : "None uploaded yet",
          onClick: () => navigate("emsProtocols"),
        },
        {
          key: "doses",
          icon: <Syringe size={24} />,
          title: "Drug dosages",
          detail: doses ? `Adult and pediatric · ${doses} drug${doses === 1 ? "" : "s"}` : "Not set up by your department yet",
          onClick: () => navigate("drugDosages"),
        },
        {
          key: "pills",
          icon: <Pill size={24} />,
          title: "Pill identifier",
          detail: online ? "Drugs.com · needs signal" : "Needs signal",
          href: PILL_IDENTIFIER_URL,
        },
      ],
    },
    {
      key: "incident",
      icon: <Siren size={24} />,
      title: "Incident",
      tone: "red",
      items: [
        caps.incidents && {
          key: "incident-new",
          icon: <Plus size={24} />,
          title: "New incident report",
          detail: "The full NERIS report, same as the RMS · works offline",
          onClick: () => navigate("incidentForm"),
        },
        caps.incidents && {
          key: "incident-list",
          icon: <Siren size={24} />,
          title: "Incident reports",
          detail: incidentIds.size
            ? `${incidentIds.size} draft${incidentIds.size === 1 ? "" : "s"}${unsentIncidents ? ` · ${unsentIncidents} not sent yet` : ""}`
            : "Reports in progress",
          onClick: () => navigate("incidents"),
        },
      ],
    },
    {
      key: "inspection",
      icon: <ClipboardList size={24} />,
      title: "Inspection",
      tone: "violet",
      items: [
        caps.inspections && {
          key: "inspections",
          icon: <ClipboardList size={24} />,
          title: "Inspections",
          detail: assignedInspections.length
            ? `${assignedInspections.length} assigned to you`
            : caps.inspectionStart ? "None assigned · start a new one" : "None assigned right now",
          onClick: () => navigate("inspections"),
        },
        caps.preFirePlans && {
          key: "inspection-plans",
          icon: <Building size={24} />,
          title: "Pre-plans",
          detail: planCount ? `${planCount} plans on this device` : "Find a plan by address or nearest",
          onClick: () => navigate("plans"),
        },
        caps.fireCodes && {
          key: "fire-codes",
          icon: <BookMarked size={24} />,
          title: "Fire codes",
          detail: online ? "Code Library in FORGE Responder · needs signal" : "Needs signal",
          href: `${rmsPathFromFieldPath()}${rmsPathFromFieldPath().includes("?") ? "&" : "?"}page=browse-codes`,
        },
      ],
    },
    {
      key: "damage",
      icon: <FileWarning size={24} />,
      title: "Damage form",
      tone: "amber",
      items: [
        caps.damageForm && {
          key: "damage",
          icon: <FileWarning size={24} />,
          title: "Report damage",
          detail: "Damaged property or equipment",
          onClick: () => navigate("damageForm"),
        },
      ],
    },
    {
      key: "investigation",
      icon: <FileSearch size={24} />,
      title: "Investigation",
      tone: "slate",
      items: [{ key: "investigation", icon: <FileSearch size={24} />, title: "Fire investigation", soon: true }],
    },
    {
      key: "contacts",
      icon: <Phone size={24} />,
      title: "Important contacts",
      tone: "teal",
      items: [{
        key: "contacts",
        icon: <Phone size={24} />,
        title: "Contacts",
        detail: contactCount ? `${contactCount} contact${contactCount === 1 ? "" : "s"} · tap to call` : "Not set up by your department yet",
        onClick: () => navigate("contacts"),
      }],
    },
    {
      key: "hazmat",
      icon: <Biohazard size={24} />,
      title: "HazMat",
      tone: "amber",
      items: [{
        key: "hazmat",
        icon: <Biohazard size={24} />,
        title: "HazMat references",
        detail: hazmatDocs ? `ERG · CAMEO · NIOSH · ${hazmatDocs} department document${hazmatDocs === 1 ? "" : "s"}` : "ERG · CAMEO Chemicals · NIOSH",
        onClick: () => navigate("hazmat"),
      }],
    },
  ];
  return cards.map((card) => ({ ...card, items: card.items.filter(Boolean) }));
}

/** One line under a category on the home screen. */
export function cardSummary(card) {
  const ready = card.items.filter((item) => !item.soon);
  if (!ready.length) return "Coming soon";
  const soon = card.items.length - ready.length;
  return `${ready.length} tool${ready.length === 1 ? "" : "s"}${soon ? ` · ${soon} coming soon` : ""}`;
}
