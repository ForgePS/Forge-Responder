import { ClipboardList } from "lucide-react";
import { useTenant } from "../../context/TenantContext.jsx";
import { PLATFORM_SCOPE_ID } from "../../lib/tenantPaths.js";
import MyReviewsTab from "../incidentReviews/aar/MyReviewsTab.jsx";
import "../../styles/incidentReviews.css";

/**
 * Employee Portal: My After Action Reviews. The reviews a facilitator listed the member on
 * (answer the guided questions, typed or dictated, and send them) and the action items
 * they own. The same view as the "My reviews" tab of the After Action Reviews page; it
 * works through the afterActionReviews callable (`mine`, `submitInput`, `updateItem`),
 * which lets any member of the department act on their own reviews and items.
 */
export default function MyAfterActionReviews() {
  const { departmentId } = useTenant();
  const ready = Boolean(departmentId && departmentId !== PLATFORM_SCOPE_ID);
  return (
    <div className="module-page ir-page">
      <section className="module-heading">
        <div>
          <span className="module-icon"><ClipboardList size={22} /></span>
          <div>
            <h1>My After Action Reviews</h1>
            <p>Answer the review questions for incidents you were on, in your own words, and keep your action items up to date. Only the facilitator reads your answers.</p>
          </div>
        </div>
      </section>
      {ready ? <MyReviewsTab departmentId={departmentId} /> : <p className="occupancy-muted">Choose a department first.</p>}
    </div>
  );
}
