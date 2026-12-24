import type { InfrastructureProviderType, ServiceKey } from "../infrastructureServiceProviders";

/**
 * Adapter contract for the existing electricity_vending lane. This module is
 * not wired into HTTP, settlement, or the provider registry. Any future adapter
 * must be explicitly admitted and use the authorized provider's own API.
 */
export const ELECTRICITY_VENDING_LANE: InfrastructureProviderType = "electricity_vending";
export const ELECTRICITY_SERVICE_KEY: ServiceKey = "utility_token";

export type VendingOrder = Readonly<{
  /** Durable Oyi order ID, also used as the provider idempotency reference. */
  orderId: string;
  /** Opaque, previously verified provider enrollment reference. */
  enrollmentRef: string;
  /** Exact quoted vending amount, in minor units, excluding Oyi fees. */
  amountMinor: number;
  currency: "NGN";
}>;

export type VendingResult =
  | { status: "unavailable"; reason: "provider_not_configured" | "invalid_order" }
  | { status: "pending"; reason: "provider_pending" | "provider_outcome_unknown" }
  | { status: "declined"; reason: "provider_declined" }
  | { status: "issued"; providerFulfillmentRef: string };

export interface ElectricityVendingAdapter {
  /** Must be idempotent for the same order ID and reject changed order details. */
  submit(order: VendingOrder): Promise<unknown>;
  /** Read-only; must never create an order or issue value. */
  reconcile(order: VendingOrder): Promise<unknown>;
}

function validReference(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function isValidOrder(order: VendingOrder): boolean {
  return validReference(order?.orderId) && validReference(order?.enrollmentRef) &&
    Number.isSafeInteger(order?.amountMinor) && order.amountMinor > 0 && order.currency === "NGN";
}

function unknownOutcome(): VendingResult {
  return { status: "pending", reason: "provider_outcome_unknown" };
}

function interpret(order: VendingOrder, value: unknown): VendingResult {
  if (!value || typeof value !== "object") return unknownOutcome();
  const response = value as Record<string, unknown>;
  if (response.orderId !== order.orderId) return unknownOutcome();
  if (response.status === "pending") return { status: "pending", reason: "provider_pending" };
  if (response.status === "declined") return { status: "declined", reason: "provider_declined" };
  if (response.status === "issued" && response.enrollmentRef === order.enrollmentRef &&
      response.amountMinor === order.amountMinor && response.currency === order.currency &&
      validReference(response.providerFulfillmentRef)) {
    return { status: "issued", providerFulfillmentRef: response.providerFulfillmentRef };
  }
  return unknownOutcome();
}

/**
 * Reconcile a pending/unknown order before making any retry decision. This
 * boundary never retries by itself and never reads or writes a balance. Order
 * persistence, vendor admission, permission checks and fulfillment retrieval
 * belong to a later integration.
 */
export function createElectricityVendingBoundary(adapter?: ElectricityVendingAdapter) {
  async function exchange(operation: "submit" | "reconcile", order: VendingOrder): Promise<VendingResult> {
    if (!isValidOrder(order)) return { status: "unavailable", reason: "invalid_order" };
    if (!adapter) return { status: "unavailable", reason: "provider_not_configured" };
    // Snapshot only the contract fields; do not pass through user, home or wallet data.
    const snapshot = Object.freeze({
      orderId: order.orderId, enrollmentRef: order.enrollmentRef,
      amountMinor: order.amountMinor, currency: order.currency,
    });
    try {
      return interpret(snapshot, await adapter[operation](snapshot));
    } catch {
      return unknownOutcome();
    }
  }
  return {
    submit: (order: VendingOrder) => exchange("submit", order),
    reconcile: (order: VendingOrder) => exchange("reconcile", order),
  };
}
