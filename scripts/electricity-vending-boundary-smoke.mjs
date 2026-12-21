import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createElectricityVendingBoundary, ELECTRICITY_SERVICE_KEY, ELECTRICITY_VENDING_LANE } = require(
  "../dist/services/electricity/electricityVendingBoundary.js"
);
const { providerTypeForService, getInfrastructureServiceProvider } = require("../dist/services/infrastructureServiceProviders.js");

const order = { orderId: "fixture-order", enrollmentRef: "fixture-enrollment", amountMinor: 125000, currency: "NGN" };
const disabled = createElectricityVendingBoundary();
const unknown = { status: "pending", reason: "provider_outcome_unknown" };
assert.equal(providerTypeForService(ELECTRICITY_SERVICE_KEY), ELECTRICITY_VENDING_LANE);
assert.deepEqual(await disabled.submit(order), { status: "unavailable", reason: "provider_not_configured" });
assert.deepEqual(await disabled.reconcile(order), { status: "unavailable", reason: "provider_not_configured" });
assert.equal(getInfrastructureServiceProvider(ELECTRICITY_SERVICE_KEY).health({linked: true, provider: "fixture"}).supported, false);
assert.equal((await getInfrastructureServiceProvider(ELECTRICITY_SERVICE_KEY).execute({serviceKey: ELECTRICITY_SERVICE_KEY, transactionType:"electricity_purchase"})).accepted, false);

let submissions = 0;
let lookups = 0;
let response;
let submitted;
const boundary = createElectricityVendingBoundary({
  async submit(snapshot) {
    submissions++;
    submitted = snapshot;
    // Accepted before the connection was lost; never retry automatically.
    response = { orderId: order.orderId, status: "pending" };
    throw new Error("fixture timeout");
  },
  async reconcile(snapshot) {
    lookups++;
    assert.deepEqual(snapshot, order);
    return response;
  },
});
assert.deepEqual(await boundary.submit({...order, amountMinor: 1.5}), { status: "unavailable", reason: "invalid_order" });
assert.deepEqual(await boundary.submit({...order, currency: "USD"}), { status: "unavailable", reason: "invalid_order" });
assert.deepEqual(await boundary.submit({...order, extraFixtureAttribute: "not-forwarded"}), unknown);
assert.equal(submissions, 1);
assert.deepEqual(submitted, order);
assert.ok(Object.isFrozen(submitted));
assert.deepEqual(await boundary.reconcile(order), { status: "pending", reason: "provider_pending" });
response = { orderId: "different-fixture-order", status: "issued", providerFulfillmentRef: "fixture-ref-not-vendable" };
assert.deepEqual(await boundary.reconcile(order), unknown);
response = { orderId: order.orderId, status: "accepted", providerFulfillmentRef: "fixture-ack" };
assert.deepEqual(await boundary.reconcile(order), unknown);
response = { orderId: order.orderId, status: "issued" };
assert.deepEqual(await boundary.reconcile(order), unknown);
// The fixture reference is not meter credit, cannot be vended and never contains a token.
response = { ...order, amountMinor: order.amountMinor + 1, status: "issued", providerFulfillmentRef: "fixture-ref-not-vendable" };
assert.deepEqual(await boundary.reconcile(order), unknown);
response = { ...order, status: "issued", providerFulfillmentRef: "fixture-ref-not-vendable" };
assert.deepEqual(await boundary.reconcile(order), { status: "issued", providerFulfillmentRef: "fixture-ref-not-vendable" });
response = { orderId: order.orderId, status: "declined" };
assert.deepEqual(await boundary.reconcile(order), { status: "declined", reason: "provider_declined" });
assert.equal(submissions, 1);
assert.equal(lookups, 7);
console.log("PASS electricity vending boundary: disabled default, ambiguous outcome, read-only reconciliation, confirmed reference, no retry");
