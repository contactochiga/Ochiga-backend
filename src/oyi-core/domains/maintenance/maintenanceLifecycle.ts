// Shared read-side lifecycle classification. Unknown is not actionable evidence.
export function isUnresolvedMaintenanceStatus(value: unknown): boolean {
  const status = String(value ?? "").trim().toLowerCase().replace(/[ -]+/g, "_");
  return !!status && !/^(unknown|unavailable|closed|resolved|completed|verified|cancelled|canceled|rejected)$/.test(status);
}
