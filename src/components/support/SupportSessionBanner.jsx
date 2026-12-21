import { useEffect, useRef, useState } from "react";
import { LogOut } from "lucide-react";
import { endSupportSession, logSupportView, timeLeft } from "../../lib/supportAccessService.js";

/**
 * Shown on every page while FORGE support staff are inside a department. It
 * can't be dismissed, reports each page opened to the department's support log,
 * and ends the session when its time runs out.
 */
export default function SupportSessionBanner({ session, page = "" }) {
  const [now, setNow] = useState(() => Date.now());
  const [ending, setEnding] = useState(false);
  const lastLoggedRef = useRef("");

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!session?.departmentId || !page || lastLoggedRef.current === page) return;
    lastLoggedRef.current = page;
    logSupportView(session.departmentId, page);
  }, [session?.departmentId, page]);

  const expired = !session?.expiresAt || session.expiresAt <= now;

  async function handleEnd() {
    if (ending) return;
    setEnding(true);
    try {
      await endSupportSession(session?.departmentId);
    } catch (error) {
      console.error("Support session could not be ended", error);
      setEnding(false);
    }
  }

  useEffect(() => {
    // The rules stop working at expiresAt; take the person back to the console.
    if (expired && !ending) handleEnd();
  }, [expired]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!session) return null;
  return (
    <div className="demo-mode-banner support-session-banner" role="status">
      <div>
        <strong>Forge Support session · read-only</strong>
        <span>
          {session.departmentName || session.departmentId}
          {session.viewAsName ? ` · viewing as ${session.viewAsName}` : ""}
          {" · "}
          <span className="support-session-time" style={{ display: "inline" }}>
            {expired ? "ended" : `ends in ${timeLeft(session.expiresAt, now)}`}
          </span>
          {" · every page you open is logged for the department"}
        </span>
      </div>
      <div className="demo-mode-banner-actions">
        <button className="secondary-button" type="button" onClick={handleEnd} disabled={ending}>
          <LogOut size={14} /> {ending ? "Ending…" : "End session"}
        </button>
      </div>
    </div>
  );
}
