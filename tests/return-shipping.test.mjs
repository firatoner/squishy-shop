import assert from "node:assert/strict";
import { test } from "node:test";
import { calculatePartnership } from "../lib/shop-partnership.ts";
import { comparePlatforms, performanceTrend } from "../lib/shop-performance.ts";

const date = "2026-12-02";
const from = "2026-12-01";
const through = "2026-12-31";
const cost = 5099;
const line = { lineId: 1, productId: 5, productName: "Shared", purchaseId: 3, quantity: 1, agreedPrice: 20000, unitCost: 10000, firstPartnerShare: 50 };
const order = { id: 12, date, platform: "Dolap", status: "cancelled", gross: 20000, cost: 10000, platformFee: 0, shipping: 0, packing: 0,
  receiptAmount: null, receiptDate: null, recipientId: null, lines: [line] };
const state = { users: [{ id: 1 }, { id: 2 }], purchases: [{ id: 3, date, total: 10000, openingPayerId: 1, paymentDate: null, payerId: null }],
  orders: [order], products: [{ id: 5, name: "Shared", stock: 1 }], expenses: [], cash: [], partnerTransfers: [] };

function withFee(payerId, firstPartnerShare, source = order, feeDate = date) {
  return { ...state, orders: [{ ...source, returnShippingCosts: [{ id: 1, date: feeDate, amount: cost, payerId, firstPartnerShare }] }],
    cash: [{ kind: "sale-cost", amount: -cost, date: feeDate, memberId: payerId }] };
}

test("seller bears additional return freight even for a shared lot; payer equal seller generates no transfer", () => {
  for (const [payer, share] of [[1, 100], [2, 0]]) {
    const result = calculatePartnership(withFee(payer, share), from, through);
    assert.equal(result.firstBalance, 0);
    assert.equal(result.partners[payer - 1].realizedShare, -cost);
    assert.equal(result.partners[payer === 1 ? 1 : 0].realizedShare, 0);
    assert.equal(result.partners[payer - 1].expensesPaid, cost);
    assert.equal(result.products[0].profit, -cost);
  }
});

test("actual payer differs from seller; burden and reimbursement are independent", () => {
  assert.equal(calculatePartnership(withFee(1, 0), from, through).firstBalance, cost);
  assert.equal(calculatePartnership(withFee(2, 100), from, through).firstBalance, -cost);
  const split = calculatePartnership(withFee(1, 50), from, through);
  assert.equal(split.firstBalance, 2549);
  assert.deepEqual(split.partners.map(p => p.realizedShare), [-2550, -2549]);
});

test("partial refund freight adds exactly one cost independently of original shipping and sale shares", () => {
  const partial = { ...order, status: "packed", shipping: 1000, receiptAmount: 20000, receiptDate: date, recipientId: 1,
    lines: [{ ...line, quantity: 2 }], gross: 40000, cost: 20000, refunds: [{ lineId: 1, productId: 5, date, quantity: 1, restocked: 1, amount: 5000 }] };
  const baseline = calculatePartnership({ ...state, orders: [partial] }, from, through);
  const result = calculatePartnership(withFee(1, 0, partial), from, through);
  assert.equal(result.firstBalance - baseline.firstBalance, cost);
  assert.equal(result.partners[0].realizedShare - baseline.partners[0].realizedShare, 0);
  assert.equal(result.partners[1].realizedShare - baseline.partners[1].realizedShare, -cost);
  assert.deepEqual(result.saleSettlements, baseline.saleSettlements);
});

test("legacy closed shipping with unknown payer stays flagged; event reporting uses expense date", () => {
  const legacy = { ...state, orders: [{ ...order, shipping: 5099 }] };
  const result = calculatePartnership(legacy, from, through);
  assert.equal(result.firstBalance, 0);
  assert.equal(result.unassignedReturnShipping.has(order.id), true);
  const later = withFee(1, 100, order, "2027-01-03");
  assert.equal(calculatePartnership(later, from, through).partners[0].realizedShare, 0);
  const newPeriod = calculatePartnership(later, "2027-01-01", "2027-01-31");
  assert.equal(newPeriod.partners[0].realizedShare, -cost);
  assert.equal(comparePlatforms(later.orders, "2027-01-01", "2027-01-31")[0].profit, -cost);
  assert.equal(performanceTrend(later, "2027-01-01", "2027-01-31").reduce((sum,b) => sum+b.profit,0), -cost);
});
