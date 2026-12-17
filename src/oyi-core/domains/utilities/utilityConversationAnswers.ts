import type { IntelligenceFact } from "../../contracts/canonicalConversation";

function text(value: unknown) {
  return value === undefined || value === null ? "" : String(value).trim();
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function utilityCategoryLabel(value: unknown) {
  const rawCategory = text(value) || "Utilities";
  return /electricity|power|utility_token/i.test(rawCategory) ? "Electricity"
    : /water/i.test(rawCategory) ? "Water"
      : /internet|data/i.test(rawCategory) ? "Internet"
        : /gas/i.test(rawCategory) ? "Gas"
          : "Utilities";
}

export function utilitySpendingRows(facts: IntelligenceFact[]) {
  const totals = new Map<string, number>();
  const seen = new Set<string>();
  for (const fact of facts) {
    const value = recordOf(fact.value);
    const isUtilityFact = fact.domain === "utilities"
      || /electricity|water|internet|utility|power|gas/i.test(`${value.category} ${value.description} ${value.type}`);
    if (!isUtilityFact || fact.truth_state !== "confirmed") continue;
    // Funding, reversals and refunds are not utility expenditure even if tagged with a utility category.
    if (/\b(funding|top[ _-]?up|refund|reversal|deposit)\b/i.test(text(value.type).replace(/_/g, " ")) || /^(wallet funding|wallet top[ -]?up)$/i.test(text(value.description))) continue;
    if (text(value.direction).toLowerCase() !== "debit" || text(value.status).toLowerCase() !== "completed") continue;
    if (!Number.isFinite(Number(value.amount)) || value.amount == null) continue;
    if (fact.fact_type && fact.fact_type !== "wallet_transaction") continue;
    const id = text(fact.source_id || fact.object?.canonical_id);
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const category = utilityCategoryLabel(value.utility_category || value.category || value.type || value.description);
    totals.set(category, (totals.get(category) || 0) + Math.abs(Number(value.amount || 0)));
  }
  return Array.from(totals.entries()).map(([category, amount]) => ({
    category,
    amount: `₦${amount.toLocaleString()}`,
    status: "confirmed",
  }));
}

export function buildUtilitySpendingAnswer(facts: IntelligenceFact[]) {
  if (facts.some(fact => fact.truth_state === "unavailable")) return "I could not retrieve the complete utility spending records for the selected period.";
  const rows = utilitySpendingRows(facts);
  if (!rows.length) return "I could not confirm utility spending for the selected period from the available wallet and service records.";
  const total = rows.reduce((sum, row) => sum + Number(String(row.amount).replace(/[^0-9.-]+/g, "")), 0);
  return `You spent ₦${total.toLocaleString()} on confirmed ${rows.length === 1 ? rows[0].category.toLowerCase() : "utility"} wallet debits in the selected period. This excludes payments outside the wallet and does not deduct refunds. A wallet debit alone does not confirm electricity token delivery or consumption.`;
}

// Period-over-period comparison (e.g. "how does this week compare with last
// week?") — reuses the same period-bucketing the caller already resolved
// into two fact sets via two temporal-scoped loads; this only compares.
export function buildUtilitySpendingComparisonAnswer(currentFacts: IntelligenceFact[], previousFacts: IntelligenceFact[]) {
  if ([...currentFacts, ...previousFacts].some(fact => fact.truth_state === "unavailable")) return "I could not retrieve complete spending records for both periods, so I cannot compare them reliably.";
  const currentRows = utilitySpendingRows(currentFacts);
  const previousRows = utilitySpendingRows(previousFacts);
  if (!currentRows.length || !previousRows.length) return "I do not have confirmed utility spending records for both periods to compare.";
  const currentTotal = currentRows.reduce((sum, row) => sum + Number(String(row.amount).replace(/[^0-9.-]+/g, "")), 0);
  const previousTotal = previousRows.reduce((sum, row) => sum + Number(String(row.amount).replace(/[^0-9.-]+/g, "")), 0);
  if (!currentTotal && !previousTotal) return "I do not see confirmed utility spending for either period to compare.";
  const delta = currentTotal - previousTotal;
  const direction = delta > 0 ? "higher" : delta < 0 ? "lower" : "the same as";
  const deltaText = delta === 0 ? "" : ` (₦${Math.abs(delta).toLocaleString()} ${delta > 0 ? "more" : "less"})`;
  return `This period: ₦${currentTotal.toLocaleString()}. Previous period: ₦${previousTotal.toLocaleString()}. ${delta === 0 ? "Spending is the same in both periods" : `Spending is ${direction} than the previous period`}${deltaText}.`;
}

function recordOfValue(fact: IntelligenceFact) {
  return recordOf(fact.value);
}

export function buildElectricityAccountAnswer(facts: IntelligenceFact[], bills: boolean) {
  const account = facts.find((fact) => fact.truth_state === "confirmed" && recordOfValue(fact).service_key === "utility_token");
  const value = account ? recordOfValue(account) : null;
  const accountText = !value ? "I do not see a registered electricity account for this home." : value.active ?
    "The electricity account is active and linked." : !value.enabled ? "Electricity service is not enabled for this home." : !value.linked ?
    "Electricity service is enabled, but I could not verify a linked account." : "The electricity account is linked, but I could not confirm it is active.";
  if (bills) return accountText + " I can’t verify a current electricity bill or amount due from account status. Check Wallet → Bills & Dues or confirm with Facility.";
  return accountText + " This does not confirm live meter readings or remaining credit.";
}

export function buildUtilityActiveAnswer(facts: IntelligenceFact[]) {
  if (!facts.length) return "I do not see any registered utility accounts for this scope.";
  const active = facts.filter((fact) => Boolean(recordOfValue(fact).active));
  if (!active.length) return `I see ${facts.length} registered utility${facts.length === 1 ? "" : "ies"}, but none are currently active and linked.`;
  const names = active.map((fact) => text(recordOfValue(fact).service_key)).slice(0, 6).join(", ");
  return `${active.length} of ${facts.length} registered utilities are active: ${names}.`;
}

export function buildUtilityTariffAnswer(facts: IntelligenceFact[]) {
  const configured = facts.filter((fact) => fact.truth_state !== "unavailable" && recordOfValue(fact).unit_cost);
  if (!configured.length) return "I do not see a configured tariff for this scope.";
  const lines = configured.slice(0, 5).map((fact) => {
    const value = recordOfValue(fact);
    return `${text(value.title || value.service_key)}: ${value.unit_cost} ${text(value.currency) || "NGN"} per ${text(value.unit_name) || "unit"}`;
  });
  return lines.join("; ") + ".";
}

export function buildUtilityPurchasesAnswer(facts: IntelligenceFact[]) {
  if (facts.some(fact => fact.truth_state === "unavailable")) return "I couldn’t retrieve the complete utility purchase history right now.";
  const confirmed = facts.filter(fact => fact.truth_state === "confirmed");
  if (!confirmed.length) return "I do not see any utility purchase history for this scope.";
  const value = recordOfValue(confirmed[0]);
  const label = utilityCategoryLabel(value.service_key);
  const amount = value.amount != null && Number.isFinite(Number(value.amount)) ? ` of ${text(value.currency) || "NGN"} ${Number(value.amount).toLocaleString()}` : "";
  const status = text(value.status).toLowerCase();
  const settlement = text(value.settlement_status).toLowerCase();
  const payment = settlement === "settled" ? "Payment is settled." : settlement === "failed" ? "Settlement failed." : "Payment settlement is not confirmed.";
  const fulfilment = status === "completed" && value.token_reference ? "A token reference is recorded." : status === "completed" && value.meter_credit_reference ? "A meter credit reference is recorded." : status === "failed" ? "The utility purchase failed." : status === "completed" ? "The purchase is marked completed, but I have no token or meter credit reference." : "Utility fulfilment is not confirmed.";
  return `${confirmed.length} utility purchase${confirmed.length === 1 ? "" : "s"} on record. Latest: ${label}${amount}. ${payment} ${fulfilment}`;
}
