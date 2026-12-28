import assert from "node:assert/strict";
import { test } from "node:test";
import { calculatePartnership, outstandingSalePayments } from "../lib/shop-partnership.ts";
import { estimateQuote } from "../lib/shop-quote.ts";
import { calculatePerformance, comparePlatforms, restockSuggestions, performanceTrend } from "../lib/shop-performance.ts";

const from = "2026-11-01";
const through = "2026-11-30";
const date = "2026-11-16";
const sale = {
  id: 1, date, status: "packed", platformFee: 10000, shipping: 3000, packing: 2000,
  receiptAmount: 90000, receiptDate: date, recipientId: 1,
  lines: [
    { productId: 1, productName: "Peach", purchaseId: 1, quantity: 1, agreedPrice: 15000, unitCost: 4000, firstPartnerShare: 70 },
    { productId: 1, productName: "Peach", purchaseId: 2, quantity: 3, agreedPrice: 15000, unitCost: 2000, firstPartnerShare: 70 },
    { productId: 2, productName: "Berry", purchaseId: 2, quantity: 2, agreedPrice: 20000, unitCost: 5000, firstPartnerShare: 25 },
  ],
};
const fixtures = {
  users: [{ id: 2 }, { id: 1 }],
  orders: [sale],
  purchases: [{ id: 1, paymentDate: "2026-10-31", payerId: 1 }, { id: 2, paymentDate: date, payerId: 2 }],
  expenses: [{ date, amount: 5000, payerId: 2, firstPartnerShare: 50 }],
  cash: [
    { kind: "receipt", date, amount: 90000, memberId: 1 },
    { kind: "expense", date, amount: -5000, memberId: 2 },
    { kind: "purchase", date, amount: -20000, memberId: 2 },
  ],
  partnerTransfers: [],
};

test("splits each product at its sale rate, reimburses sold FIFO stock, and nets completed transfers", () => {
  const before = calculatePartnership(fixtures, from, through);
  assert.deepEqual(before.products.map(product => [product.name, product.quantity, product.profit, product.firstProfit, product.secondProfit]),
    [["Peach", 4, 41000, 28700, 12300], ["Berry", 2, 24000, 6000, 18000]]);
  assert.deepEqual(before.partners.map(partner => [partner.receipts, partner.stockPaid, partner.expensesPaid, partner.realizedShare]),
    [[90000, 0, 0, 34800], [0, 20000, 5000, 30200]]);
  assert.equal(before.firstBalance, -51200);
  assert.deepEqual(before.balance, { stock: -16000, profit: -32700, adjustments: -2500, transfers: 0 });
  assert.deepEqual(before.saleSettlements,
    [{ orderId: sale.id, date, receiptDate: date, stock: -16000, profit: -32700, adjustments: 0, total: -48700, matched: 0, remaining: -48700 }]);
  const withTransfer = { ...fixtures, partnerTransfers: [{ senderId: 1, recipientId: 2, date: "2026-12-01", amount: 51200 }] };
  assert.equal(calculatePartnership(withTransfer, from, through).firstBalance, -51200);
  const nextPeriod = calculatePartnership(withTransfer, "2026-12-01", "2026-12-31");
  assert.equal(nextPeriod.firstBalance, 0);
  assert.deepEqual(nextPeriod.balance, { ...before.balance, transfers: 51200 });
  assert.deepEqual(nextPeriod.saleSettlements, before.saleSettlements);
  assert.deepEqual(nextPeriod.products, []);
});

test("a loss can offset the reimbursement owed to the stock payer", () => {
  const order = { ...sale, receiptAmount: 8000, lines: [
    { ...sale.lines[0], purchaseId: 2, unitCost: 10000, firstPartnerShare: 0 },
  ] };
  const result = calculatePartnership({ ...fixtures, orders: [order], expenses: [] }, from, through);
  assert.deepEqual(result.balance, { stock: -10000, profit: 2000, adjustments: 0, transfers: 0 });
  assert.equal(result.firstBalance, -8000);
});

test("holds back orders with missing shares or unpaid stock and excludes cancelled receipts", () => {
  const missing = { ...sale, id: 2, lines: [{ ...sale.lines[0], firstPartnerShare: null }] };
  const cancelled = { ...sale, id: 3, status: "cancelled" };
  const result = calculatePartnership({
    ...fixtures,
    orders: [sale, missing, cancelled],
    purchases: [{ id: 1, paymentDate: date, payerId: 1 }, { id: 2, paymentDate: null, payerId: null }],
    expenses: [{ ...fixtures.expenses[0], firstPartnerShare: null }],
  }, from, through);
  assert.deepEqual([...result.missingShares], [2]);
  assert.deepEqual([...result.awaitingStockPayments], [1]);
  assert.equal(result.excludedReceipts, 90000);
  assert.equal(result.unassignedExpenses, 1);
  assert.equal(result.firstBalance, 0);
});

test("allocates the final cent exactly across products, including zero-gross orders", () => {
  const free = {
    ...sale, platformFee: 1, shipping: 0, packing: 0, receiptAmount: null, receiptDate: null,
    lines: sale.lines.map(line => ({ ...line, agreedPrice: 0, unitCost: 0 })),
  };
  const result = calculatePartnership({ ...fixtures, orders: [free], expenses: [] }, from, through);
  assert.equal(result.products.reduce((sum, product) => sum + product.profit, 0), -1);
  for (const product of result.products) assert.equal(product.firstProfit + product.secondProfit, product.profit);
});

test("uses the order's direct net before packing to calculate product profits", () => {
  const direct = { ...sale, netAfterShipping: 87500, platformFee: 0, shipping: 0 };
  const result = calculatePartnership({ ...fixtures, orders: [direct] }, from, through);
  assert.deepEqual(result.products.map(product => product.profit), [41300, 24200]);
  assert.equal(result.firstBalance, -51200);
});

test("splits the same product using each FIFO lot's independent share", () => {
  const mixed = { ...sale, packing: 0, shipping: 0, platformFee: 0, netAfterShipping: null, receiptAmount: 60000,
    lines: [
      { ...sale.lines[0], agreedPrice: 30000, quantity: 1, unitCost: 10000, firstPartnerShare: 100 },
      { ...sale.lines[0], purchaseId: 2, agreedPrice: 30000, quantity: 1, unitCost: 10000, firstPartnerShare: 0 },
    ],
  };
  const result = calculatePartnership({ ...fixtures, orders: [mixed], expenses: [] }, from, through);
  assert.equal(result.products.length, 1);
  assert.deepEqual([result.products[0].profit, result.products[0].firstProfit, result.products[0].secondProfit], [40000, 20000, 20000]);
  assert.equal(result.firstBalance, -30000);
});

test("performance uses active sales and the oldest remaining lot for stock age", () => {
  const data = { ...fixtures,
    products: [{ id: 1, name: "Peach", stock: 3 }, { id: 2, name: "Berry", stock: 0 }, { id: 3, name: "Unsold", stock: 2 }],
    orders: [sale, { ...sale, id: 4, status: "cancelled" }, { ...sale, id: 5, status: "returned" }],
    purchases: [
      { ...fixtures.purchases[0], date: "2026-09-01", lines: [{ productId: 1, quantity: 2, usedQuantity: 2 }] },
      { ...fixtures.purchases[1], date: "2026-11-10", lines: [{ productId: 1, quantity: 4, usedQuantity: 1 }, { productId: 3, quantity: 2, usedQuantity: 0 }] },
    ],
  };
  const result = calculatePerformance(data, from, through, "2026-11-18");
  assert.deepEqual(result.map(row => [row.quantity, row.profit, row.stock, row.daysInStock]), [[4, 41000, 3, 8], [2, 24000, 0, 0], [0, 0, 2, 8]]);
  assert.equal(result.reduce((sum, row) => sum + row.profit, 0), 65000);
  assert.deepEqual(calculatePerformance(data, "2026-12-01", "2026-12-31", "2026-11-18").map(row => row.quantity), [0, 0, 0]);
});

test("platform comparison reconciles direct nets, fees and costs and excludes closed orders from totals", () => {
  const platformSale = { ...sale, platform: "Dolap", gross: 100000, cost: 20000 };
  const otherPlatform = { ...platformSale, platform: "Gardrops", netAfterShipping: 87500, platformFee: 0, shipping: 0 };
  const compared = comparePlatforms([
    platformSale, otherPlatform, { ...platformSale, status: "cancelled" }, { ...otherPlatform, status: "returned" },
    { ...platformSale, date: "2026-10-31" }, { ...otherPlatform, date: "2026-12-01" },
  ], from, through);
  assert.deepEqual(compared.map(row => [row.platform, row.orders, row.quantity, row.gross, row.deductions, row.profit, row.averageBasket, row.cancelled, row.returned]),
    [["Dolap", 1, 6, 100000, 13000, 65000, 100000, 1, 0], ["Gardrops", 1, 6, 100000, 12500, 65500, 100000, 0, 1]]);
  const empty = comparePlatforms([], from, through);
  assert.ok(empty.every(row => row.profit === 0 && row.margin === null && row.averageBasket === null));
});

test("restock uses an inclusive rolling window, exact target rounding and current stock", () => {
  const data = { products: [{ id: 1, name: "Peach", stock: 2 }, { id: 2, name: "No sales", stock: 0 }], orders: [
    { ...sale, date: "2026-11-18", lines: [{ ...sale.lines[0], quantity: 12 }] },
    { ...sale, date: "2026-10-20", lines: [{ ...sale.lines[0], quantity: 3 }] },
    { ...sale, date: "2026-10-19" }, { ...sale, date: "2026-11-19" },
    { ...sale, status: "cancelled" }, { ...sale, status: "returned" },
  ] };
  const result = restockSuggestions(data, "2026-11-18", 30, 14);
  assert.deepEqual(result.map(row => [row.quantity, row.targetStock, row.suggestedQuantity, row.daysRemaining]), [[15, 7, 5, 4], [0, 0, 0, null]]);
  assert.equal(restockSuggestions(data, "2026-11-18", 30, 60)[0].suggestedQuantity, 28);
  assert.equal(restockSuggestions({ ...data, products: [{ id: 1, name: "Peach", stock: 100 }] }, "2026-11-18", 30, 14)[0].suggestedQuantity, 0);
});

test("shared payments reimburse each partner and preserve total cents across partial sales and losses", () => {
  const purchase = { id: 1, total: 2, payerId: null, paymentDate: date,
    payments: [{ payerId: 1, amount: 1, date }, { payerId: 2, amount: 1, date }] };
  const order = { ...sale, packing: 0, platformFee: 0, shipping: 0, receiptAmount: 10,
    lines: [{ ...sale.lines[0], quantity: 1, unitCost: 1, agreedPrice: 10, firstPartnerShare: 50 }] };
  const result = calculatePartnership({ ...fixtures, purchases: [purchase], orders: [order], expenses: [],
    stockLosses: [{ id: 1, productId: 1, productName: "Peach", quantity: 1, date, reason: "damaged", note: "",
      lines: [{ purchaseId: 1, quantity: 1, unitCost: 1, firstPartnerShare: 50 }] }],
  }, from, through);
  assert.equal(result.firstBalance, -5);
  assert.deepEqual(result.partners.map(partner => partner.realizedShare), [4, 4]);
  assert.deepEqual([result.products[0].profit, result.products[0].lossCost], [8, 1]);
});

test("trend totals agree with product results including loss costs", () => {
  const data = { ...fixtures, products: [{ id: 1, name: "Peach", stock: 1 }],
    purchases: fixtures.purchases.map(purchase => ({ ...purchase, date, lines: [] })),
    stockLosses: [{ id: 1, productId: 1, productName: "Peach", quantity: 1, date, reason: "lost", note: "",
      lines: [{ purchaseId: 1, quantity: 1, unitCost: 1000, firstPartnerShare: 50 }] }],
  };
  const trend = performanceTrend(data, from, through);
  assert.ok(trend.length <= 12);
  assert.equal(trend.reduce((sum, point) => sum + point.gross, 0), 100000);
  assert.equal(trend.reduce((sum, point) => sum + point.profit, 0), 64000);
});

test("opening inventory returns historical cost and sale expenses reimburse their actual payers", () => {
  const figures = calculatePartnership({
    users: [{ id: 1 }, { id: 2 }],
    purchases: [{ id: 1, date: "2026-10-05", total: 1000, openingPayerId: 2, paymentDate: null, payerId: null, payments: [] }],
    orders: [{ id: 1, date: "2026-10-06", status: "packed", receiptDate: "2026-10-06", receiptAmount: 7700, recipientId: 1,
      platformFee: 0, shipping: 700, shippingPayerId: 2, packing: 300, packingPayerId: 1, netAfterShipping: 7000,
      lines: [{ productId: 1, productName: "Peach", purchaseId: 1, quantity: 1, agreedPrice: 9000, unitCost: 1000, firstPartnerShare: 100 }] }],
    cash: [
      { kind: "receipt", date: "2026-10-06", amount: 7700, memberId: 1 },
      { kind: "sale-cost", date: "2026-10-06", amount: -700, memberId: 2 },
      { kind: "sale-cost", date: "2026-10-06", amount: -300, memberId: 1 },
    ],
    expenses: [], partnerTransfers: [],
  }, "2026-10-01", "2026-10-31");
  assert.equal(figures.awaitingStockPayments.size, 0);
  assert.equal(figures.firstBalance, -1700);
  assert.deepEqual(figures.balance, { stock: -1000, profit: 0, adjustments: -700, transfers: 0 });
  assert.equal(figures.partners[0].realizedShare, 5700);
  assert.deepEqual(figures.partners.map(row => row.stockPaid), [0, 0]);
  assert.deepEqual(figures.partners.map(row => row.expensesPaid), [300, 700]);
});

test("partial returns reverse only the selected line and transfers match a sale without double counting", () => {
  const order = { ...sale, recipientId: 1, receiptAmount: 12000, lines: [
    { ...sale.lines[0], lineId: 1, quantity: 1, unitCost: 2000, agreedPrice: 6000, firstPartnerShare: 50 },
    { ...sale.lines[0], lineId: 2, productId: 2, purchaseId: 2, quantity: 1, unitCost: 2000, agreedPrice: 6000, firstPartnerShare: 50 },
  ], refunds: [{ lineId: 1, productId: 1, date: "2026-11-20", quantity: 1, restocked: 1, amount: 6000 }] };
  const data = { ...fixtures, orders: [order], expenses: [], partnerTransfers: [
    { senderId: 1, recipientId: 2, amount: 2500, date: "2026-11-21", allocations: [{ orderId: 1, amount: 1500 }] },
  ] };
  const before = calculatePartnership(data, from, "2026-11-19");
  assert.equal(before.firstBalance, -6000);
  const after = calculatePartnership(data, from, through);
  assert.equal(after.firstBalance, -1500);
  assert.equal(after.saleSettlements[0].total, -4000);
  assert.equal(after.saleSettlements[0].remaining, -2500);
  assert.deepEqual(after.products.map(row => row.quantity), [0, 1]);
});

test("offer preview uses the chosen lot for both stock cost and product partnership share", () => {
  const purchases = [
    { date: "2026-11-01", payments: [{ payerId: 1, amount: 1500, date }], lines: [
      { lotId: 1, productId: 1, quantity: 1, usedQuantity: 0, unitCost: 1500, firstPartnerShare: 25 },
    ] },
    { date: "2026-11-02", payments: [], openingPayerId: 2, lines: [
      { lotId: 2, productId: 1, quantity: 1, usedQuantity: 0, unitCost: 2100, firstPartnerShare: 75 },
    ] },
  ];
  const offer = [{ productId: 1, lotId: 2, quantity: 1, agreedTotal: 6000 }];
  assert.deepEqual(estimateQuote(offer, purchases, 5500, 400, 1),
    { costTotal: 2100, margin: 3000, stock: [0, 2100], unknownStock: 0, profit: [2250, 750], missingShare: false });
  assert.equal(estimateQuote([{ ...offer[0], quantity: 2 }], purchases, 5500, 400, 1), null);
});

test("personal sale quote gives all profit or loss to the seller and preserves stock reimbursement", () => {
  const purchases = [{ date: "2026-12-01", openingPayerId: 1, payments: [],
    lines: [{ lotId: 1, productId: 1, quantity: 3, usedQuantity: 0, unitCost: 2000, firstPartnerShare: 50 }] }];
  const offer = [{ productId: 1, quantity: 1, agreedTotal: 5000 }];
  const normal = estimateQuote(offer, purchases, 5000, 200, 1);
  const personal = estimateQuote(offer, purchases, 5000, 200, 1, 100);
  const loss = estimateQuote(offer, purchases, 1000, 200, 1, 0);
  assert.deepEqual(normal.profit, [1400, 1400]);
  assert.deepEqual(personal.profit, [2800, 0]);
  assert.deepEqual(personal.stock, normal.stock);
  assert.deepEqual(loss.profit, [0, -1200]);
});

test("seller quote applies each lot's owner independently of the stock payer", () => {
  const purchases = [{ date: "2026-12-01", openingPayerId: 2, payments: [], lines: [
    { lotId: 1, productId: 1, quantity: 1, usedQuantity: 0, unitCost: 1000, firstPartnerShare: 35, ownerId: 1 },
    { lotId: 2, productId: 2, quantity: 1, usedQuantity: 0, unitCost: 1000, firstPartnerShare: 35, ownerId: 2 },
    { lotId: 3, productId: 3, quantity: 1, usedQuantity: 0, unitCost: 1000, firstPartnerShare: 35 },
  ] }];
  const offer = [1, 2, 3].map(productId => ({ productId, quantity: 1, agreedTotal: 3000 }));
  const first = estimateQuote(offer, purchases, 9000, 0, 1, undefined, 1);
  const second = estimateQuote(offer, purchases, 9000, 0, 1, undefined, 2);
  assert.deepEqual(first.profit, [3700, 2300]);
  assert.deepEqual(second.profit, [1700, 4300]);
  assert.deepEqual(first.stock, [0, 3000]);
  const ownerMode = estimateQuote(offer, purchases, 9000, 0, 1, undefined, 1, true);
  assert.deepEqual(ownerMode.profit, [2700, 3300]);
  assert.deepEqual(ownerMode.stock, [0, 3000]);
});

test("ages only open sale payments from receipt, not later stock settlement", () => {
  const row = { date: "2026-12-06", receiptDate: "2026-12-01", stock: 0, profit: 1000, adjustments: 0, total: 1000 };
  const pending = outstandingSalePayments([
    { ...row, orderId: 4, matched: -350, remaining: 650 },
    { ...row, orderId: 5, matched: -1000, remaining: 0 },
    { ...row, orderId: 6, matched: -1050, remaining: -50 },
    { ...row, orderId: 7, receiptDate: "2026-12-09", total: -450, matched: 0, remaining: -450 },
    { ...row, orderId: 8, receiptDate: "2026-12-10", matched: 0, remaining: 1000 },
  ], "2026-12-09");
  assert.deepEqual(pending.map(({ orderId, waitingDays, remaining }) => [orderId, waitingDays, remaining]), [[4, 8, 650], [7, 0, -450]]);
});


test("quote refuses future stock and repeated lines exceeding one lot, and keeps unpaid capital unassigned", () => {
  const purchases = [{ date: "2026-12-02", total: 2000, payments: [{ payerId: 1, amount: 1000, date: "2026-12-02" }],
    lines: [{ lotId: 1, productId: 1, quantity: 1, usedQuantity: 0, unitCost: 2000, firstPartnerShare: 50 }] }];
  const line = { productId: 1, quantity: 1, agreedTotal: 5000 };
  assert.equal(estimateQuote([line, line], purchases, 10000, 0, 1), null);
  assert.equal(estimateQuote([line], purchases, 5000, 0, 1, undefined, 1, false, "2026-12-01"), null);
  const result = estimateQuote([line], purchases, 5000, 0, 1);
  assert.deepEqual(result.stock, [0, 0]);
  assert.equal(result.unknownStock, 2000);
});

test("priced packaging is capital when purchased and deducted once with payer reimbursement when consumed", () => {
  const packedDate="2026-11-20";
  const order={id:80,date,status:"packed",platform:"Dolap",gross:20000,platformFee:0,shipping:0,packing:800,
    receiptDate:date,receiptAmount:20000,recipientId:1,packingPayerId:null,netAfterShipping:20000,
    packagingSelection:[{materialId:9,quantity:1}],packagingPackedDate:packedDate,
    packagingAllocations:[{materialId:9,lotId:20,quantity:1,cost:800,payerId:2,date:packedDate}],
    lines:[{productId:1,productName:"Peach",purchaseId:1,quantity:1,agreedPrice:20000,unitCost:10000,firstPartnerShare:100}],cost:10000};
  const data={users:[{id:1},{id:2}],orders:[order],purchases:[{id:1,paymentDate:date,payerId:1,total:10000}],expenses:[],
    cash:[{kind:"packaging-purchase",date,amount:-8000,memberId:2},{kind:"receipt",date,amount:20000,memberId:1}],partnerTransfers:[]};
  const result=calculatePartnership(data,from,through);
  assert.equal(result.partners[1].packagingPaid,8000);
  assert.equal(result.partners[1].expensesPaid,0);
  assert.equal(result.partners[0].realizedShare,9200);
  assert.equal(result.products[0].profit,9200);
  assert.equal(result.saleSettlements[0].date,packedDate);
  assert.equal(result.saleSettlements[0].adjustments,-800);
  assert.equal(result.firstBalance,-800);
  assert.equal(comparePlatforms([order],from,through)[0].profit,9200);
  assert.equal(performanceTrend(data,from,through).reduce((sum,b)=>sum+b.profit,0),9200);
  const earlyProduct=calculatePartnership(data,from,date);
  const lateProduct=calculatePartnership(data,"2026-11-19",through);
  assert.equal(earlyProduct.products[0].profit,10000);
  assert.equal(lateProduct.products[0].profit,-800);
  assert.equal(earlyProduct.products[0].profit+lateProduct.products[0].profit,result.products[0].profit);
  assert.equal(performanceTrend(data,from,date).reduce((sum,b)=>sum+b.profit,0),10000);
  assert.equal(performanceTrend(data,"2026-11-19",through).reduce((sum,b)=>sum+b.profit,0),-800);
  const pending={...order,status:"pending",packing:800,packagingAllocations:[],packagingPackedDate:null};
  const scheduled=calculatePartnership({...data,orders:[pending]},from,through);
  assert.equal(scheduled.firstBalance,0);
  assert.equal(scheduled.saleSettlements.length,0);
  assert.equal(scheduled.awaitingPackaging.has(order.id),true);
  const historical=calculatePartnership(data,from,date);
  assert.equal(historical.firstBalance,0);
  assert.equal(historical.awaitingPackaging.has(order.id),true);
  const cancelled={...order,status:"cancelled",receiptDate:null,receiptAmount:null,recipientId:null,
    lines:order.lines.map(l=>({...l,firstPartnerShare:50}))};
  const closed=calculatePartnership({...data,orders:[cancelled]},from,through);
  assert.equal(closed.firstBalance,-400);
  assert.equal(closed.partners[0].realizedShare,-400);
  assert.equal(closed.partners[1].realizedShare,-400);
  assert.equal(closed.products[0].profit,-800);
  assert.equal(comparePlatforms([cancelled],from,through)[0].profit,-800);
  assert.equal(performanceTrend({...data,orders:[cancelled]},from,through).reduce((sum,b)=>sum+b.profit,0),-800);
  const prepackCancelled={...cancelled,packagingPackedDate:null,packagingAllocations:[]};
  assert.equal(calculatePartnership({...data,orders:[prepackCancelled]},from,through).firstBalance,0);
  const emptyPacked={...order,packagingSelection:[],packagingAllocations:[],packing:0};
  assert.equal(calculatePartnership({...data,orders:[emptyPacked]},from,through).saleSettlements[0].total,0);
});
