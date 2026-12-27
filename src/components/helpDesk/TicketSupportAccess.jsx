import { useState } from "react";
import { LogIn, ShieldCheck, ShieldOff, X } from "lucide-react";
import { useAuth } from "../../context/AuthContext.jsx";
import { isAdminMembershipRoles } from "../../lib/adminGuards.js";
import {
  approveSupportGrant,
  declineSupportGrant,
  formatWhen,
  requestSupportAccess,
  revokeSupportGrant,
  startSupportSession,
  supportAccessError,
} from "../../lib/supportAccessService.js";

const HOURS = [[4, "4 hours"], [24, "24 hours"], [72, "3 days"], [168, "7 days"]];
const LIVE = ["pending", "active"];

/**
 * Forge Support access for this help request (functions/lib/supportAccess.js keeps
 * ticket.supportAccess current). FORGE support staff ask for it here; the department's
 * administrators approve, decline or revoke it here; it ends when the request closes.
 */
export default function TicketSupportAccess({ ticket, mode, onError }) {
  const { membership, isSupportStaff, isCreator } = useAuth();
  const [hours, setHours] = useState(24);
  const [busy, setBusy] = useState(false);
  const access = ticket.supportAccess || {};
  const live = LIVE.includes(access.status);
  const closed = ["resolved", "closed"].includes(ticket.status);
  const platform = mode === "platform";
  // Only a real administrator of this department decides (never a creator or a support session).
  const canDecide = !platform
    && membership?.departmentId === ticket.departmentId
    && isAdminMembershipRoles(membership)
    && !membership?.isSupportSession
    && !membership?.isPlatformCreator;

  async function run(action) {
    setBusy(true);
    onError("");
    try {
      await action();
    } catch (error) {
      onError(supportAccessError(error));
    } finally {
      setBusy(false);
    }
  }

  if (platform && !isSupportStaff && !live) {
    if (!isCreator) return null;
    return <p className="hd-access hd-access-note">Platform creators can already open this department; support staff ask for access here.</p>;
  }
  if (!platform && !live) return null;

  return (
    <section className={`hd-access hd-access-${access.status || "none"}`} aria-label="Forge Support access">
      <div className="hd-access-text">
        <strong>
          {access.status === "active" ? "Forge Support can look inside this department" : access.status === "pending" ? "Forge Support asked to look inside this department" : "Forge Support access"}
        </strong>
        <span>
          {access.status === "active"
            ? `Read-only until ${formatWhen(Date.parse(access.expiresAt))}${access.sessionOpen ? " · a session is open now" : ""}. Ends when this request is closed.`
            : access.status === "pending"
              ? `${access.requestedByName || "Support"} asked for up to ${access.requestedHours || 24} hours of read-only access. ${canDecide || platform ? "Every page they open is logged." : "An administrator in your department has to approve it."}`
              : "Ask the department for read-only access to work on this request. It ends on its own, when they revoke it, or when the request is closed."}
        </span>
      </div>
      <div className="hd-access-actions">
        {platform && isSupportStaff && !live && !closed ? (
          <>
            <select aria-label="How long" value={hours} disabled={busy} onChange={(event) => setHours(Number(event.target.value))}>
              {HOURS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <button
              type="button"
              className="primary-button"
              disabled={busy}
              onClick={() => run(() => requestSupportAccess({
                departmentId: ticket.departmentId,
                ticketId: ticket.id,
                hours,
                reason: `${ticket.numberLabel}: ${ticket.subject}`.slice(0, 500),
              }))}
            >
              <ShieldCheck size={15} /> Ask for access
            </button>
          </>
        ) : null}
        {platform && isSupportStaff && access.status === "active" ? (
          <>
            <button type="button" className="primary-button" disabled={busy} onClick={() => run(() => startSupportSession({ departmentId: ticket.departmentId }))}>
              <LogIn size={15} /> Open session
            </button>
            {ticket.requesterUid ? (
              <button type="button" className="secondary-button" disabled={busy} onClick={() => run(() => startSupportSession({ departmentId: ticket.departmentId, viewAsUid: ticket.requesterUid }))}>
                View as {ticket.requesterName || "requester"}
              </button>
            ) : null}
          </>
        ) : null}
        {canDecide && access.status === "pending" ? (
          <>
            <select aria-label="How long" value={hours} disabled={busy} onChange={(event) => setHours(Number(event.target.value))}>
              {HOURS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <button type="button" className="primary-button" disabled={busy} onClick={() => run(() => approveSupportGrant({ departmentId: ticket.departmentId, grantId: access.grantId, hours }))}>
              <ShieldCheck size={15} /> Approve
            </button>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => run(() => declineSupportGrant({ departmentId: ticket.departmentId, grantId: access.grantId }))}>
              <X size={15} /> Decline
            </button>
          </>
        ) : null}
        {canDecide && access.status === "active" ? (
          <button type="button" className="secondary-button danger-button" disabled={busy} onClick={() => run(() => revokeSupportGrant({ departmentId: ticket.departmentId, grantId: access.grantId }))}>
            <ShieldOff size={15} /> Revoke now
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** One line in the conversation for an access event. */
export function accessEventText(message) {
  const access = message.access || {};
  switch (access.event) {
    case "requested":
      return `asked for ${access.hours || 24} hours of read-only access to the department`;
    case "approved":
      return `approved read-only Forge Support access for ${access.hours || 24} hours`;
    case "declined":
      return "declined the Forge Support access request";
    case "revoked":
      return "revoked Forge Support access";
    case "ended":
      return "ended Forge Support access because the request was closed";
    case "expired":
      return "Forge Support access ran out of time";
    case "session_started":
      return "opened a read-only support session";
    case "session_ended":
      return "ended the support session";
    default:
      return "updated Forge Support access";
  }
}
