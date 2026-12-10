import React, { Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import ErrorBoundary from "./components/ErrorBoundary.jsx";
import EnvironmentBadge from "./components/EnvironmentBadge.jsx";
import PublicAlertDashboardPage from "./pages/PublicAlertDashboardPage.jsx";
import UtilityAckPortalPage from "./pages/UtilityAckPortalPage.jsx";
import { AuthProvider } from "./context/AuthContext.jsx";
import { DropdownProvider } from "./context/DropdownContext.jsx";
import { TenantProvider } from "./context/TenantContext.jsx";
import { isAlertDashboardPath } from "./lib/gatewayRouting.js";
import { isUtilityAckPath } from "./lib/hydrantDamage/utilityAckPortal.js";
import { isFieldAppPath } from "./field/fieldPaths.js";
import { isCommunityFeedbackPath } from "./lib/parity/publicPaths.js";
import "./theme/tokens.css";
import "./styles.css";
import "./modern-theme.css";
import "./theme/light-polish.css";
import "./theme/personnel-firstdue.css";
import "./theme/employee-portal.css";
import "./theme/schedule-calendar.css";
import "./theme/week-roster-board.css";
import "./theme/leave-requests.css";
import "./theme/time-card.css";
import "./theme/corona.css";
import "./styles/neris-incident.css";
import "./styles/neris-reports.css";
import "./theme/demo-polish.css";
// Shared RMS form look (labels, fields, cards, buttons, dialogs); keep last.
import "./styles/form-kit.css";
import "./theme/messages.css";
import "./theme/help-desk.css";
import { ThemeProvider } from "./context/ThemeContext.jsx";

// The offline field app (/field) loads on demand and is cached by its service worker.
import BrowserTabBranding from "./components/BrowserTabBranding.jsx";
const FieldApp = lazy(() => import("./field/FieldApp.jsx"));
// Public community feedback survey (/feedback/<token>): residents and patients, no sign-in.
const CommunityFeedbackSurveyPage = lazy(() => import("./pages/CommunityFeedbackSurveyPage.jsx"));

function Root() {
  const pathname = typeof window !== "undefined" ? window.location.pathname : "/";
  const onAlertDashboard = typeof window !== "undefined" && (
    window.__FORGE_ALERT_DASHBOARD__ === true
    || isAlertDashboardPath(pathname)
  );
  if (onAlertDashboard) {
    return (
      <ErrorBoundary>
        <PublicAlertDashboardPage />
      </ErrorBoundary>
    );
  }

  if (isUtilityAckPath(pathname)) {
    return (
      <ErrorBoundary>
        <UtilityAckPortalPage />
      </ErrorBoundary>
    );
  }

  if (isCommunityFeedbackPath(pathname)) {
    return (
      <ErrorBoundary>
        <Suspense fallback={null}>
          <CommunityFeedbackSurveyPage />
        </Suspense>
      </ErrorBoundary>
    );
  }

  if (isFieldAppPath(pathname)) {
    return (
      <ErrorBoundary>
        <AuthProvider>
          <TenantProvider>
            <Suspense fallback={null}>
              <FieldApp />
            </Suspense>
          </TenantProvider>
        </AuthProvider>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <AuthProvider>
        <TenantProvider>
          <ThemeProvider>
            <DropdownProvider>
              <BrowserTabBranding />
              <App />
            </DropdownProvider>
          </ThemeProvider>
        </TenantProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <Root />
    <EnvironmentBadge />
  </React.StrictMode>
);
