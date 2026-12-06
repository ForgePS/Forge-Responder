/**
 * FORGE FIELD → EMS → "Crew and unit": today's unit, crew members and monitor, picked from the department's lists
 * (RMS Patient Care Reports → Form settings). Every new patient care report on this device starts with them filled in
 * (unit number, call sign and capability; a crew row per member; the monitor on each device event). Kept on this
 * device for the shift (fieldEmsShift.js). Also which of the department's tablets and phones this device is, kept
 * until changed and recorded on each new report (reportDevice.js; not NEMSIS).
 */
import { useMemo, useState } from "react";
import { Ambulance, HeartPulse, Tablet, Users } from "lucide-react";
import { useField } from "../fieldContext.jsx";
import { normalizePcrForm } from "../../lib/pcr/pcrForm.js";
import { SHIFT_HOURS, isShiftActive, listOptions, resolveShift, shiftSummary } from "../../lib/pcr/crewUnitLists.js";
import { describeThisDevice } from "../../lib/pcr/reportDevice.js";
import { Banner, Field, PickerButton, PickerSheet, Screen, Section, formatWhen } from "../ui.jsx";

export default function EmsShiftScreen() {
  const { back, config, emsShift, setEmsShift, thisReportDevice, setThisReportDevice, toast } = useField();
  const lists = useMemo(() => normalizePcrForm(config?.emsForm), [config]);
  const active = isShiftActive(emsShift) ? emsShift : null;
  const [picks, setPicks] = useState(() => {
    const resolved = resolveShift(active, lists);
    return { unitId: resolved.unit?.id || "", crewIds: resolved.crew.map((m) => m.id), deviceId: resolved.device?.id || "" };
  });
  const [tabletId, setTabletId] = useState(() => (lists.reportDevices.some((d) => d.id === thisReportDevice) ? thisReportDevice : ""));
  const [sheet, setSheet] = useState("");
  const [saving, setSaving] = useState(false);

  const unitOptions = useMemo(() => listOptions("units", lists.units), [lists.units]);
  const crewOptions = useMemo(() => listOptions("crew", lists.crewMembers), [lists.crewMembers]);
  const deviceOptions = useMemo(() => listOptions("devices", lists.devices), [lists.devices]);
  const tabletOptions = useMemo(() => listOptions("reportDevices", lists.reportDevices), [lists.reportDevices]);
  const tablet = lists.reportDevices.find((d) => d.id === tabletId) || null;
  const detected = useMemo(() => describeThisDevice(globalThis.navigator || {}), []);
  const resolved = resolveShift(picks, lists);
  const nothingListed = !unitOptions.length && !crewOptions.length && !deviceOptions.length && !tabletOptions.length;

  const save = async () => {
    setSaving(true);
    try {
      await setEmsShift(picks);
      if (tabletOptions.length && tabletId !== thisReportDevice) await setThisReportDevice(tabletId);
      const summary = shiftSummary(resolved);
      const tabletNote = tablet ? `This is ${tablet.name}.` : "";
      toast?.(summary ? `Saved for ${SHIFT_HOURS} hours: ${summary}. ${tabletNote}`.trim() : tabletNote || "Saved. Nothing picked for this shift.");
      back();
    } finally {
      setSaving(false);
    }
  };
  const clear = async () => {
    setSaving(true);
    try {
      await setEmsShift(null);
      setPicks({ unitId: "", crewIds: [], deviceId: "" });
      toast?.("Crew and unit cleared.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen
      title="Crew and unit"
      subtitle={active ? `Set until ${formatWhen(active.expiresAt)}` : "For today's patient care reports"}
      onBack={back}
      footer={nothingListed ? null : (
        <>
          <button type="button" className="fa-btn fa-btn-primary fa-btn-block" disabled={saving} onClick={save}>Save for this shift</button>
          {active ? <button type="button" className="fa-btn fa-btn-ghost fa-btn-block" disabled={saving} onClick={clear}>Clear</button> : null}
        </>
      )}
    >
      {nothingListed ? (
        <Banner tone="info" title="Not set up by your department yet">
          An administrator adds your crew members, units and monitors in the RMS under Patient Care Reports → Form settings.
        </Banner>
      ) : (
        <Section hint={`Every new patient care report on this device starts with these filled in. Crews can still change them on a report. Kept for ${SHIFT_HOURS} hours.`}>
          {unitOptions.length ? (
            <Field label="Unit" hint={resolved.unit ? unitOptions.find((o) => o.value === resolved.unit.id)?.detail : undefined}>
              <PickerButton icon={<Ambulance size={20} />} value={resolved.unit?.number || ""} placeholder="Tap to choose your unit" onClick={() => setSheet("unit")} />
            </Field>
          ) : null}
          {crewOptions.length ? (
            <Field label="Crew members" hint={resolved.crew.length ? resolved.crew.map((m) => m.name).join(", ") : "Pick everyone on the unit, yourself included."}>
              <PickerButton icon={<Users size={20} />} value={resolved.crew.length ? `${resolved.crew.length} crew member${resolved.crew.length === 1 ? "" : "s"}` : ""} placeholder="Tap to choose your crew" onClick={() => setSheet("crew")} />
            </Field>
          ) : null}
          {deviceOptions.length ? (
            <Field label="Monitor" hint={resolved.device ? deviceOptions.find((o) => o.value === resolved.device.id)?.detail : "Filled in on each device event."}>
              <PickerButton icon={<HeartPulse size={20} />} value={resolved.device?.name || ""} placeholder="Tap to choose your monitor" onClick={() => setSheet("device")} />
            </Field>
          ) : null}
          {tabletOptions.length ? (
            <Field label="This tablet or phone" hint={`Recorded on each report (not sent to the state). Detected: ${detected}. Kept until you change it.`}>
              <PickerButton icon={<Tablet size={20} />} value={tablet?.name || ""} placeholder="Tap to choose which one this is" onClick={() => setSheet("tablet")} />
            </Field>
          ) : null}
        </Section>
      )}

      <PickerSheet
        open={sheet === "unit"}
        title="Unit"
        options={[...unitOptions, { value: "", label: "No unit", detail: "Pick it on each report" }]}
        searchPlaceholder="Search units"
        selected={[picks.unitId]}
        onPick={(unitId) => { setPicks((p) => ({ ...p, unitId })); setSheet(""); }}
        onClose={() => setSheet("")}
      />
      <PickerSheet
        open={sheet === "crew"}
        title="Crew members"
        options={crewOptions}
        searchPlaceholder="Search crew members"
        multiple
        selected={picks.crewIds}
        onPick={(crewIds) => { setPicks((p) => ({ ...p, crewIds: Array.isArray(crewIds) ? crewIds : [] })); setSheet(""); }}
        onClose={() => setSheet("")}
      />
      <PickerSheet
        open={sheet === "tablet"}
        title="This tablet or phone"
        options={[...tabletOptions, { value: "", label: "Not on the list", detail: `Reports record "${detected}"` }]}
        searchPlaceholder="Search tablets and phones"
        selected={[tabletId]}
        onPick={(id) => { setTabletId(id); setSheet(""); }}
        onClose={() => setSheet("")}
      />
      <PickerSheet
        open={sheet === "device"}
        title="Monitor"
        options={[...deviceOptions, { value: "", label: "No monitor", detail: "Pick it on each device event" }]}
        searchPlaceholder="Search devices"
        selected={[picks.deviceId]}
        onPick={(deviceId) => { setPicks((p) => ({ ...p, deviceId })); setSheet(""); }}
        onClose={() => setSheet("")}
      />
    </Screen>
  );
}
