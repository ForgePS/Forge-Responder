import { useMemo, useState } from "react";
import { CirclePlus, ExternalLink } from "lucide-react";
import { buildDepartmentGatewayUrl } from "../lib/gatewayRouting.js";
import {
  isLikelyDuplicateDepartmentName,
  slugifyDepartmentId,
  validateDepartmentId
} from "../lib/departmentProvisioning.js";
import { isValidUsZipCode } from "../lib/departmentBranchUtils.js";
import { provisionDepartmentSubscription, registerPlatformDepartment } from "../lib/platformService.js";
import { createDepartmentUser, inviteErrorMessage } from "../lib/inviteService.js";
import { describeDomainStatus, registerDepartmentDomain } from "../lib/departmentDomainService.js";
import { defaultSubscriptionDates } from "../lib/subscriptionUtils.js";
import DepartmentStateSelect from "./DepartmentStateSelect.jsx";

const EMPTY_FORM = {
  id: "",
  name: "",
  shortName: "",
  stateId: "",
  contactEmail: "",
  firstAdminEmail: "",
  address: "",
  city: "",
  zip: "",
  fdid: "",
  trial: false,
  ...defaultSubscriptionDates(),
};

export default function CreateDepartmentPanel({
  user,
  departments = [],
  onCreated,
  onMessage,
  compact = false
}) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [idTouched, setIdTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [firstAdminInvite, setFirstAdminInvite] = useState(null);
  const [domainNotice, setDomainNotice] = useState("");
  // Department ID whose web address registration failed (enables "Try again").
  const [domainRetryId, setDomainRetryId] = useState("");
  const [domainRetrying, setDomainRetrying] = useState(false);
  // A department whose subscription record failed to save (enables "Try again").
  const [subscriptionRetry, setSubscriptionRetry] = useState(null);
  const [subscriptionNotice, setSubscriptionNotice] = useState("");
  const [subscriptionRetrying, setSubscriptionRetrying] = useState(false);

  const existingIds = useMemo(
    () => departments.map((item) => item.id),
    [departments]
  );

  const suggestedId = slugifyDepartmentId(form.id || form.name);
  const validation = validateDepartmentId(suggestedId, existingIds);
  const gatewayPreview = validation.valid
    ? buildDepartmentGatewayUrl(validation.id).replace(/^https?:\/\//, "")
    : "";

  function updateField(field, value) {
    setError("");
    setForm((current) => {
      const next = { ...current, [field]: value };
      if ((field === "name" || field === "shortName") && !idTouched) {
        next.id = slugifyDepartmentId(current.id || value);
      }
      return next;
    });
  }

  async function retryDomainSetup() {
    if (!domainRetryId) return;
    setDomainRetrying(true);
    try {
      const status = await registerDepartmentDomain(domainRetryId);
      setDomainRetryId("");
      setDomainNotice(describeDomainStatus(status));
    } catch (domainError) {
      setDomainNotice(
        `The web address still could not be set up: ${domainError?.message || "unknown error"}`
      );
    } finally {
      setDomainRetrying(false);
    }
  }

  async function retrySubscriptionSetup() {
    if (!subscriptionRetry) return;
    setSubscriptionRetrying(true);
    try {
      await provisionDepartmentSubscription(subscriptionRetry.departmentId, user, subscriptionRetry.options);
      setSubscriptionRetry(null);
      setSubscriptionNotice("Subscription saved.");
    } catch (retryError) {
      setSubscriptionNotice(
        `The subscription still could not be saved: ${retryError?.message || "unknown error"}`
      );
    } finally {
      setSubscriptionRetrying(false);
    }
  }

  async function handleCreate(event) {
    event?.preventDefault();
    if (!form.name.trim()) {
      setError("Department name is required.");
      return;
    }

    const duplicate = isLikelyDuplicateDepartmentName(form.name.trim(), departments);
    if (duplicate) {
      setError(`"${form.name.trim()}" already exists as ${duplicate.shortName || duplicate.name} (/${duplicate.id}). Open that branch instead of creating a duplicate.`);
      return;
    }

    const idCheck = validateDepartmentId(form.id || form.name, existingIds);
    if (!idCheck.valid) {
      setError(idCheck.message);
      return;
    }

    if (!form.city.trim()) {
      setError("City is required.");
      return;
    }

    if (!form.zip.trim()) {
      setError("ZIP code is required.");
      return;
    }

    if (!isValidUsZipCode(form.zip)) {
      setError("Enter a valid ZIP code (12345 or 12345-6789).");
      return;
    }

    setSaving(true);
    setError("");
    try {
      const profile = await registerPlatformDepartment(idCheck.id, {
        name: form.name.trim(),
        shortName: form.shortName.trim() || form.name.trim(),
        stateId: form.stateId.trim(),
        contactEmail: form.contactEmail.trim(),
        address: form.address.trim(),
        city: form.city.trim(),
        zip: form.zip.trim(),
        fdid: form.fdid.trim(),
        branchLabel: "Department Branch",
        subscription: {
          startDate: form.startDate,
          expirationDate: form.expirationDate,
        },
      }, { user, trial: Boolean(form.trial) });

      // Without a subscription record the department can lose access, so say so.
      setSubscriptionRetry(null);
      setSubscriptionNotice("");
      if (profile.subscriptionError) {
        setSubscriptionRetry({
          departmentId: idCheck.id,
          options: {
            billingContactEmail: form.contactEmail.trim(),
            legacySubscription: { startDate: form.startDate, expirationDate: form.expirationDate },
            trial: Boolean(form.trial),
          },
        });
        setSubscriptionNotice(
          `Department created, but its subscription could not be saved: ${profile.subscriptionError}`
        );
      }

      // Register <department>.forgeresponder.com (best effort; can be retried).
      setDomainNotice("");
      setDomainRetryId("");
      registerDepartmentDomain(idCheck.id)
        .then((status) => setDomainNotice(describeDomainStatus(status)))
        .catch((domainError) => {
          setDomainRetryId(idCheck.id);
          setDomainNotice(
            `Department created, but its web address could not be set up yet: ${domainError?.message || "unknown error"}`
          );
        });

      // Create the first administrator's sign-in (Fire Chief role) right away: their
      // account and membership exist now, and they get an email to choose a password.
      // (An invite only worked if they signed up from the link and verified their email.)
      const firstAdminEmail = form.firstAdminEmail.trim();
      setFirstAdminInvite(null);
      if (firstAdminEmail) {
        try {
          const account = await createDepartmentUser({
            departmentId: idCheck.id,
            email: firstAdminEmail,
            roleIds: ["fireChief"],
            sendEmail: true,
          });
          setFirstAdminInvite({ ...account, email: firstAdminEmail, departmentName: profile.name });
        } catch (inviteError) {
          setFirstAdminInvite({ error: inviteErrorMessage(inviteError), email: firstAdminEmail });
        }
      }

      setIdTouched(false);
      setForm({ ...EMPTY_FORM, ...defaultSubscriptionDates() });
      onCreated?.(idCheck.id, profile);
      onMessage?.(`Created department branch: ${profile.name}`);
    } catch (createError) {
      console.error("Failed to create department branch", createError);
      setError(createError?.message || "Failed to create department. Check creator permissions and try again.");
      onMessage?.("Failed to create department branch");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={`create-department-panel ${compact ? "create-department-panel-compact" : ""}`}>
      <header className="create-department-header">
        <div>
          <strong>{compact ? "Add department branch" : "Provision New Department Platform"}</strong>
          <span>Create a new agency branch with its own portal URL, profile, settings, and module controls.</span>
        </div>
      </header>

      <form className="workflow-form create-department-form" onSubmit={handleCreate}>
        <label>
          <span>Department name</span>
          <input
            value={form.name}
            onChange={(event) => updateField("name", event.target.value)}
            placeholder="Southaven Fire Department"
            required
          />
        </label>
        <label>
          <span>Short name</span>
          <input
            value={form.shortName}
            onChange={(event) => updateField("shortName", event.target.value)}
            placeholder="Southaven FD"
          />
        </label>
        <label>
          <span>Department ID (URL slug)</span>
          <input
            value={form.id}
            onChange={(event) => {
              setIdTouched(true);
              updateField("id", slugifyDepartmentId(event.target.value));
            }}
            placeholder="southaven-fd"
            required
          />
        </label>
        <label>
          <span>State ID</span>
          <DepartmentStateSelect
            value={form.stateId}
            onChange={(value) => updateField("stateId", value)}
          />
        </label>
        <label>
          <span>Contact email (optional)</span>
          <input
            type="email"
            value={form.contactEmail}
            onChange={(event) => updateField("contactEmail", event.target.value)}
            placeholder="admin@agency.org"
          />
        </label>
        <label>
          <span>First administrator email (optional)</span>
          <input
            type="email"
            value={form.firstAdminEmail}
            onChange={(event) => updateField("firstAdminEmail", event.target.value)}
            placeholder="chief@agency.org"
          />
        </label>
        <label className="create-department-wide">
          <span>Street address (optional)</span>
          <input
            value={form.address}
            onChange={(event) => updateField("address", event.target.value)}
            placeholder="123 Main St"
          />
        </label>
        <label>
          <span>City</span>
          <input
            value={form.city}
            onChange={(event) => updateField("city", event.target.value)}
            placeholder="Southaven"
            required
          />
        </label>
        <label>
          <span>ZIP code</span>
          <input
            value={form.zip}
            onChange={(event) => updateField("zip", event.target.value)}
            placeholder="38671"
            inputMode="numeric"
            required
          />
        </label>
        <label>
          <span>State FDID (optional)</span>
          <input
            value={form.fdid}
            onChange={(event) => updateField("fdid", event.target.value)}
            placeholder="63016"
            inputMode="numeric"
            maxLength={5}
            title="The state fire department ID (NFIRS ID). Used to give Heat Zone the department's district boundary from the state fire district map."
          />
        </label>
        <label>
          <span>Subscription start date</span>
          <input
            type="date"
            value={form.startDate}
            onChange={(event) => updateField("startDate", event.target.value)}
            required
          />
        </label>
        <label>
          <span>Subscription expiration date</span>
          <input
            type="date"
            value={form.expirationDate}
            onChange={(event) => updateField("expirationDate", event.target.value)}
            required
          />
        </label>
        <label className="create-department-trial">
          <input
            type="checkbox"
            checked={Boolean(form.trial)}
            onChange={(event) => updateField("trial", event.target.checked)}
          />
          <span>Start as a trial (sends trial-ending reminders; becomes past due after the expiration date unless changed)</span>
        </label>
      </form>

      {gatewayPreview && (
        <p className="create-department-gateway-preview">
          Department portal:
          <button
            type="button"
            className="platform-brand-link-button"
            onClick={() => window.open(buildDepartmentGatewayUrl(validation.id), "_blank", "noopener,noreferrer")}
          >
            {gatewayPreview}
          </button>
          <ExternalLink size={13} />
        </p>
      )}

      {error && <p className="create-department-error">{error}</p>}

      {subscriptionNotice && (
        <p className={subscriptionRetry ? "create-department-error" : "auth-help"} role="status">
          {subscriptionNotice}
          {subscriptionRetry && (
            <>
              {" "}
              <button
                className="secondary-button"
                type="button"
                onClick={retrySubscriptionSetup}
                disabled={subscriptionRetrying}
              >
                {subscriptionRetrying ? "Trying again..." : "Try again"}
              </button>
            </>
          )}
        </p>
      )}

      {domainNotice && (
        <p className="auth-help" role="status">
          {domainNotice}
          {domainRetryId && (
            <>
              {" "}
              <button
                className="secondary-button"
                type="button"
                onClick={retryDomainSetup}
                disabled={domainRetrying}
              >
                {domainRetrying ? "Trying again..." : "Try again"}
              </button>
            </>
          )}
        </p>
      )}

      {firstAdminInvite?.error && (
        <p className="create-department-error">
          Department created, but the administrator account for {firstAdminInvite.email} wasn&apos;t created: {firstAdminInvite.error}
          {" "}You can add them from People &amp; Access in that department.
        </p>
      )}
      {firstAdminInvite?.uid && (
        <div className="department-invite-result" role="status">
          <p className="auth-help">
            {firstAdminInvite.status === "created" ? "Created the administrator account for " : "Added the existing FORGE account "}
            <strong>{firstAdminInvite.email}</strong>
            {firstAdminInvite.status === "created" ? "" : " as administrator"}
            {firstAdminInvite.emailStatus === "sent"
              ? (firstAdminInvite.setupLink || firstAdminInvite.status !== "created" ? " and emailed them." : " and emailed them a link to choose a password.")
              : firstAdminInvite.setupLink ? ". The email didn't go out, so send them this link to choose a password (shown only once):" : "."}
          </p>
          {firstAdminInvite.setupLink && (
            <div className="department-invite-link">
              <code>{firstAdminInvite.setupLink}</code>
              <button
                className="secondary-button"
                type="button"
                onClick={() => navigator.clipboard?.writeText(firstAdminInvite.setupLink).then(
                  () => onMessage?.("Password link copied"),
                  () => window.prompt("Copy this password link:", firstAdminInvite.setupLink)
                )}
              >
                Copy link
              </button>
            </div>
          )}
        </div>
      )}

      <div className="platform-config-actions">
        <button className="primary-button" type="button" onClick={handleCreate} disabled={saving}>
          <CirclePlus size={14} /> {saving ? "Creating..." : "Create department platform"}
        </button>
      </div>

      <p className="auth-help">
        Sets up the profile, settings, default roles, portal URL and registry entry in one step, adds creator access for your account, and creates the first administrator's sign-in (emailing them a password link) if you entered one.
      </p>
    </section>
  );
}
