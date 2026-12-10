/** Public (no sign-in) pages of the parity modules. */

/** /feedback/<token>: a resident's or patient's community feedback survey. */
export function isCommunityFeedbackPath(pathname = "") {
  return /^\/feedback(\/|$)/.test(String(pathname || ""));
}

/** The survey token in /feedback/<token>, or "". */
export function communityFeedbackToken(pathname = "") {
  const match = String(pathname || "").match(/^\/feedback\/([A-Za-z0-9_-]{16,80})\/?$/);
  return match ? match[1] : "";
}
