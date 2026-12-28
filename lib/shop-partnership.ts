type SaleLine = {
  lineId?: number;
  productId: number;
  productName: string;
  purchaseId: number;
  lotId?: number;
  quantity: number;
  agreedPrice: number;
  unitCost: number;
  firstPartnerShare: number | null;
};

export type ReturnShippingCost = { id: number; date: string; amount: number; payerId: number; firstPartnerShare: number };

export type PackagingAllocation = { materialId: number; lotId: number; quantity: number; cost: number; payerId: number; date: string };
export type PackagingPlan = { packagingSelection?: { materialId: number; quantity: number }[]; packagingAllocations?: PackagingAllocation[]; packagingPackedDate?: string | null };
export function consumedPackaging(order: PackagingPlan, through: string) {
  return order.packagingSelection !== undefined && order.packagingPackedDate != null && order.packagingPackedDate <= through
    ? (order.packagingAllocations ?? []).filter(entry => entry.date <= through) : [];
}
export function reportPacking(order: PackagingPlan & { packing: number }, through: string) {
  if (order.packagingSelection === undefined) return order.packing;
  if (order.packagingPackedDate != null) return consumedPackaging(order, through).reduce((total, entry) => total + entry.cost, 0);
  // An unpacked order can show its planned estimate, but it is never a realized expense or settlement.
  return order.packing;
}
export type OrderRefund = { lineId: number; productId: number; date: string; quantity: number; restocked: number; amount: number };
type Sale = PackagingPlan & {
  refunds?: OrderRefund[];
  returnShippingCosts?: ReturnShippingCost[];
  id: number;
  date: string;
  status: string;
  platformFee: number;
  shipping: number;
  netAfterShipping?: number | null;
  packing: number;
  shippingPayerId?: number | null;
  packingPayerId?: number | null;
  receiptDate: string | null;
  receiptAmount: number | null;
  recipientId: number | null;
  lines: SaleLine[];
};

export type PartnerTransfer = { id: number; senderId: number; recipientId: number; date: string; amount: number; note: string; allocations?: { orderId: number; amount: number }[] };
export type PurchasePayment = { payerId: number; amount: number; date: string };
export type StockLoss = { id: number; productId: number; productName: string; quantity: number; date: string; reason: string; note: string;
  lines: { purchaseId: number; quantity: number; unitCost: number; firstPartnerShare: number | null }[] };
type PaidPurchase = { id: number; total?: number; openingPayerId?: number | null; date?: string; paymentDate: string | null; payerId: number | null; payments?: PurchasePayment[] };

type PartnershipData = {
  users: { id: number }[];
  orders: Sale[];
  purchases: PaidPurchase[];
  stockLosses?: StockLoss[];
  expenses: { date: string; amount: number; payerId: number; firstPartnerShare: number | null }[];
  cash: { kind: string; date: string; amount: number; memberId: number }[];
  partnerTransfers: PartnerTransfer[];
};

function roundedRatio(amount: number, numerator: number, denominator: number) {
  const absolute = BigInt(Math.abs(amount)) * BigInt(numerator);
  const divisor = BigInt(denominator);
  return Math.sign(amount) * Number((absolute + divisor / 2n) / divisor);
}

export function allocate(amount: number, weights: number[]) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let weightSum = 0;
  let allocated = 0;
  return weights.map(weight => {
    weightSum += weight;
    const next = roundedRatio(amount, weightSum, total);
    const part = next - allocated;
    allocated = next;
    return part;
  });
}

export function refundsByLine(refunds: OrderRefund[] = [], through = "9999-12-31") {
  const totals = new Map<number, { quantity: number; restocked: number; amount: number }>();
  for (const refund of refunds) {
    if (refund.date > through) continue;
    const previous = totals.get(refund.lineId) ?? { quantity: 0, restocked: 0, amount: 0 };
    totals.set(refund.lineId, { quantity: previous.quantity + refund.quantity, restocked: previous.restocked + refund.restocked, amount: previous.amount + refund.amount });
  }
  return totals;
}

function productGroups(lines: SaleLine[], refunds: Map<number, { quantity: number; restocked: number; amount: number }>) {
  const groups = new Map<string, SaleLine[]>();
  for (const line of lines) {
    const key = line.productId + ":" + line.firstPartnerShare;
    const group = groups.get(key);
    if (group) group.push(line);
    else groups.set(key, [line]);
  }
  return [...groups.values()].map(group => {
    const [product] = group;
    return {
      productId: product.productId, productName: product.productName, share: product.firstPartnerShare ?? null,
      quantity: group.reduce((sum, line) => sum + line.quantity, 0),
      gross: group.reduce((sum, line) => sum + line.agreedPrice * line.quantity, 0),
      cost: group.reduce((sum, line) => sum + line.unitCost * (line.quantity - (refunds.get(line.lineId ?? 0)?.restocked ?? 0)), 0),
      returned: group.reduce((sum, line) => sum + (refunds.get(line.lineId ?? 0)?.quantity ?? 0), 0),
      refund: group.reduce((sum, line) => sum + (refunds.get(line.lineId ?? 0)?.amount ?? 0), 0),
    };
  });
}

function reimbursements(purchases: Map<number, PaidPurchase>, costs: Map<number, number>, through: string, cumulativeCosts: Map<number, number>) {
  const paid = new Map<number, number>();
  let latest = "";
  for (const [purchaseId, cost] of costs) {
    const purchase = purchases.get(purchaseId);
    if (purchase?.openingPayerId != null && purchase.date && purchase.date <= through) {
      paid.set(purchase.openingPayerId, (paid.get(purchase.openingPayerId) ?? 0) + cost);
      if (purchase.date > latest) latest = purchase.date;
      continue;
    }
    if (!purchase) return null;
    const payments = purchase.payments?.length ? purchase.payments
      : purchase.payerId !== null && purchase.paymentDate !== null ? [{ payerId: purchase.payerId, date: purchase.paymentDate, amount: purchase.total ?? 1 }] : [];
    const total = payments.reduce((sum, payment) => sum + payment.amount, 0);
    if (!total || (purchase.total !== undefined && total !== purchase.total) || payments.some(payment => payment.date > through)) return null;
    const previous = cumulativeCosts.get(purchaseId) ?? 0;
    const weights = payments.map(payment => payment.amount);
    const before = allocate(previous, weights);
    const after = allocate(previous + cost, weights);
    const portions = after.map((amount, index) => amount - before[index]);
    payments.forEach((payment, index) => {
      paid.set(payment.payerId, (paid.get(payment.payerId) ?? 0) + portions[index]);
      if (payment.date > latest) latest = payment.date;
    });
  }
  for (const [purchaseId, cost] of costs) cumulativeCosts.set(purchaseId, (cumulativeCosts.get(purchaseId) ?? 0) + cost);
  return { paid, latest };
}

type SaleSettlement = { orderId: number; date: string; receiptDate: string; stock: number; profit: number; adjustments: number; total: number; matched: number; remaining: number };

export function outstandingSalePayments(settlements: SaleSettlement[], through: string) {
  const end = Date.parse(through + "T00:00:00Z");
  return settlements
    // An overpayment can reverse the displayed per-sale balance, but isn't an unpaid share of that sale.
    .filter(row => row.total !== 0 && row.remaining !== 0 && Math.sign(row.total) === Math.sign(row.remaining) && row.receiptDate <= through)
    .map(row => ({ ...row, waitingDays: Math.max(0, Math.round((end - Date.parse(row.receiptDate + "T00:00:00Z")) / 86400000)) }))
    .sort((a, b) => b.waitingDays - a.waitingDays || a.orderId - b.orderId);
}

export function calculatePartnership(data: PartnershipData, from: string, through: string) {
  const [first, second] = [...data.users].sort((a, b) => a.id - b.id);
  const inPeriod = (day: string) => day >= from && day <= through;
  const partners = [first, second].map(member => {
    const movements = data.cash.filter(entry => entry.memberId === member.id && inPeriod(entry.date));
    return {
      id: member.id,
      receipts: movements.reduce((sum, entry) => sum + Math.max(0, entry.amount), 0),
      stockPaid: movements.filter(entry => entry.kind === "purchase").reduce((sum, entry) => sum - entry.amount, 0),
      packagingPaid: movements.filter(entry => entry.kind === "packaging-purchase").reduce((sum, entry) => sum - entry.amount, 0),
      expensesPaid: movements.filter(entry => entry.kind === "expense" || entry.kind === "sale-cost").reduce((sum, entry) => sum - entry.amount, 0),
      realizedShare: 0,
    };
  });
  const purchaseById = new Map(data.purchases.map(purchase => [purchase.id, purchase]));
  const cumulativeCosts = new Map<number, number>();
  const products = new Map<number, { productId: number; name: string; quantity: number; gross: number; profit: number; lossCost: number; firstProfit: number; secondProfit: number; unassigned: number }>();
  const missingShares = new Set<number>();
  const awaitingStockPayments = new Set<number>();
  const awaitingPackaging = new Set<number>();
  let excludedReceipts = 0;
  const unassignedReturnShipping = new Set<number>();
  // Positive amounts are owed to the first partner, negative amounts to the second.
  const balance = { stock: 0, profit: 0, adjustments: 0, transfers: 0 };
  const saleSettlements: SaleSettlement[] = [];
  const matchedByOrder = new Map<number, number>();
  for (const transfer of data.partnerTransfers ?? []) {
    if (transfer.date > through) continue;
    const direction = transfer.senderId === first.id ? 1 : -1;
    balance.transfers += direction * transfer.amount;
    for (const link of transfer.allocations ?? []) matchedByOrder.set(link.orderId, (matchedByOrder.get(link.orderId) ?? 0) + direction * link.amount);
  }

  for (const order of data.orders) {
    const collected = order.receiptDate !== null && order.receiptDate <= through && order.receiptAmount !== null;
    const refunds = refundsByLine(order.refunds, through);
    const groups = productGroups(order.lines, refunds);
    // New return/cancellation shipping is an independent, actual cash expense.
    // Do not treat the original sale shipping as another return expense.
    if ((order.status === "cancelled" || order.status === "returned") &&
        order.shipping > 0 && order.shippingPayerId == null && order.date <= through) {
      // The historical order has a shipping figure but no known actual payer.
      // It may be a platform deduction; leave the old balance intact.
      unassignedReturnShipping.add(order.id);
    }
    for (const expense of order.returnShippingCosts ?? []) {
      if (expense.date > through) continue;
      if (![first.id, second.id].includes(expense.payerId) ||
          expense.firstPartnerShare == null) {
        unassignedReturnShipping.add(order.id);
        continue;
      }
      const firstCost = roundedRatio(expense.amount, expense.firstPartnerShare, 100);
      balance.adjustments += (expense.payerId === first.id ? expense.amount : 0) - firstCost;
      if (inPeriod(expense.date)) {
        partners[0].realizedShare -= firstCost;
        partners[1].realizedShare -= expense.amount - firstCost;
        if (groups.length) {
          const quantityWeights = groups.map(group => group.quantity);
          const allocatedCosts = allocate(expense.amount, quantityWeights);
          const firstCosts = allocate(firstCost, allocatedCosts);
          groups.forEach((group, i) => {
            const product = products.get(group.productId) ?? { productId: group.productId, name: group.productName, quantity: 0, gross: 0, profit: 0, lossCost: 0, firstProfit: 0, secondProfit: 0, unassigned: 0 };
            product.profit -= allocatedCosts[i];
            product.firstProfit -= firstCosts[i];
            product.secondProfit -= allocatedCosts[i] - firstCosts[i];
            products.set(group.productId, product);
          });
        }
      }
    }
    const trackedPacking = order.packagingSelection !== undefined;
    const consumed = consumedPackaging(order, through);
    const actualPacking = consumed.reduce((total, entry) => total + entry.cost, 0);
    const firstPackaging = consumed.filter(entry => entry.payerId === first.id).reduce((total, entry) => total + entry.cost, 0);
    const otherDirectCosts = (order.shippingPayerId != null ? order.shipping : 0) + (!trackedPacking && order.packingPayerId != null ? order.packing : 0);
    const firstOtherPaid = (order.shippingPayerId === first.id ? order.shipping : 0) + (!trackedPacking && order.packingPayerId === first.id ? order.packing : 0);
    const directCosts = otherDirectCosts + actualPacking;
    const firstPaid = firstOtherPaid + firstPackaging;
    if ((order.status === "returned" && !order.refunds?.length) || order.status === "cancelled") {
      if (collected) excludedReceipts += order.receiptAmount!;
      if (groups.length && groups.every(group => group.share !== null)) {
        const weights = groups.map(group => group.quantity);
        // Legacy direct costs remain on the original order reporting date.
        if (otherDirectCosts && order.date <= through) {
          const costs = allocate(otherDirectCosts, weights);
          const firstCost = costs.reduce((sum, amount, i) => sum + roundedRatio(amount, groups[i].share!, 100), 0);
          balance.adjustments += firstOtherPaid - firstCost;
          if (inPeriod(order.date)) {
            partners[0].realizedShare -= firstCost;
            partners[1].realizedShare -= otherDirectCosts - firstCost;
          }
        }
        // Physically used packaging remains consumed even if a sale closes.
        if (actualPacking && order.packagingPackedDate) {
          const costs = allocate(actualPacking, weights);
          const shares = costs.map((amount, i) => roundedRatio(amount, groups[i].share!, 100));
          const firstCost = shares.reduce((sum, amount) => sum + amount, 0);
          balance.adjustments += firstPackaging - firstCost;
          if (inPeriod(order.packagingPackedDate)) {
            partners[0].realizedShare -= firstCost;
            partners[1].realizedShare -= actualPacking - firstCost;
            groups.forEach((group, i) => {
              const product = products.get(group.productId) ?? { productId: group.productId, name: group.productName, quantity: 0, gross: 0, profit: 0, lossCost: 0, firstProfit: 0, secondProfit: 0, unassigned: 0 };
              product.profit -= costs[i]; product.firstProfit -= shares[i]; product.secondProfit -= costs[i] - shares[i];
              products.set(group.productId, product);
            });
          }
        }
      } else if (actualPacking) missingShares.add(order.id);
      continue;
    }
    if (!groups.length) continue;
    const hasGross = groups.some(group => group.gross > 0);
    const weights = groups.map(group => hasGross ? group.gross : group.quantity);
    const missing = groups.some(group => group.share === null);
    if (missing && (inPeriod(order.date) || collected)) missingShares.add(order.id);

    const saleInPeriod = inPeriod(order.date);
    const consumedInPeriod = trackedPacking && actualPacking > 0 && order.packagingPackedDate != null && inPeriod(order.packagingPackedDate);
    if (saleInPeriod || consumedInPeriod) {
      const deductions = order.netAfterShipping == null ? order.platformFee + order.shipping
        : groups.reduce((sum, group) => sum + group.gross, 0) - order.netAfterShipping;
      const fees = allocate(deductions + (trackedPacking ? 0 : order.packing), weights);
      const counters = actualPacking ? allocate(actualPacking, weights) : weights.map(() => 0);
      groups.forEach((group, i) => {
        const product = products.get(group.productId) ?? { productId: group.productId, name: group.productName, quantity: 0, gross: 0, profit: 0, lossCost: 0, firstProfit: 0, secondProfit: 0, unassigned: 0 };
        const baseProfit = group.gross - group.refund - fees[i] - group.cost;
        const reportedProfit = (saleInPeriod ? baseProfit : 0) - (consumedInPeriod ? counters[i] : 0);
        if (saleInPeriod) {
          product.quantity += group.quantity - group.returned;
          product.gross += group.gross - group.refund;
        }
        product.profit += reportedProfit;
        if (group.share === null) product.unassigned += 1;
        else {
          const baseFirst = roundedRatio(baseProfit, group.share, 100);
          const packDelta = roundedRatio(baseProfit - counters[i], group.share, 100) - baseFirst;
          const firstProfit = (saleInPeriod ? baseFirst : 0) + (consumedInPeriod ? packDelta : 0);
          product.firstProfit += firstProfit;
          product.secondProfit += reportedProfit - firstProfit;
        }
        products.set(group.productId, product);
      });
    }
    if (!collected || missing) continue;
    if (trackedPacking && (!order.packagingPackedDate || order.packagingPackedDate > through || order.packagingAllocations === undefined || order.packagingAllocations.some(entry => entry.date > through))) {
      awaitingPackaging.add(order.id);
      continue;
    }
    const costs = new Map<number, number>();
    for (const line of order.lines) {
      const cost = line.unitCost * (line.quantity - (refunds.get(line.lineId ?? 0)?.restocked ?? 0));
      if (cost) costs.set(line.purchaseId, (costs.get(line.purchaseId) ?? 0) + cost);
    }
    const stockPayments = reimbursements(purchaseById, costs, through, cumulativeCosts);
    if (!stockPayments) {
      awaitingStockPayments.add(order.id);
      continue;
    }
    const eligibleDate = [stockPayments.latest, order.receiptDate!, order.packagingPackedDate ?? "", ...consumed.map(entry => entry.date)].sort().at(-1)!;
    const receipts = allocate(order.receiptAmount! - directCosts, weights);
    const firstCollected = order.recipientId === first.id;
    const stock = (stockPayments.paid.get(first.id) ?? 0) - (firstCollected ? [...costs.values()].reduce((sum, cost) => sum + cost, 0) : 0);
    const adjustments = firstPaid - (firstCollected ? directCosts : 0);
    let profit = 0;
    groups.forEach((group, i) => {
      const groupProfit = receipts[i] - group.refund - group.cost;
      const firstShare = roundedRatio(groupProfit, group.share!, 100);
      const secondShare = groupProfit - firstShare;
      profit += firstCollected ? -secondShare : firstShare;
      if (inPeriod(eligibleDate)) {
        partners[0].realizedShare += firstShare;
        partners[1].realizedShare += secondShare;
      }
    });
    balance.stock += stock;
    balance.profit += profit;
    balance.adjustments += adjustments;
    const total = stock + profit + adjustments;
    const matched = matchedByOrder.get(order.id) ?? 0;
    saleSettlements.push({ orderId: order.id, date: eligibleDate, receiptDate: order.receiptDate!, stock, profit, adjustments, total, matched, remaining: total + matched });
  }

  let awaitingLossPayments = 0;
  for (const loss of data.stockLosses ?? []) {
    if (loss.date > through) continue;
    const costs = new Map<number, number>();
    let lossCost = 0;
    let firstLoss = 0;
    for (const line of loss.lines) {
      const cost = line.quantity * line.unitCost;
      lossCost += cost;
      firstLoss += roundedRatio(cost, line.firstPartnerShare ?? 0, 100);
      if (cost) costs.set(line.purchaseId, (costs.get(line.purchaseId) ?? 0) + cost);
    }
    const product = products.get(loss.productId) ?? { productId: loss.productId, name: loss.productName, quantity: 0, gross: 0, profit: 0, lossCost: 0, firstProfit: 0, secondProfit: 0, unassigned: 0 };
    if (inPeriod(loss.date)) {
      product.profit -= lossCost;
      product.lossCost += lossCost;
      product.firstProfit -= firstLoss;
      product.secondProfit -= lossCost - firstLoss;
      products.set(loss.productId, product);
    }
    const payments = reimbursements(purchaseById, costs, through, cumulativeCosts);
    if (!payments) { awaitingLossPayments += 1; continue; }
    balance.adjustments += (payments.paid.get(first.id) ?? 0) - firstLoss;
    const eligibleDate = payments.latest > loss.date ? payments.latest : loss.date;
    if (inPeriod(eligibleDate)) {
      partners[0].realizedShare -= firstLoss;
      partners[1].realizedShare -= lossCost - firstLoss;
    }
  }

  let unassignedExpenses = 0;
  for (const expense of data.expenses) {
    if (expense.date > through) continue;
    if (expense.firstPartnerShare == null) {
      unassignedExpenses += 1;
      continue;
    }
    const firstCost = roundedRatio(expense.amount, expense.firstPartnerShare, 100);
    balance.adjustments += (expense.payerId === first.id ? expense.amount : 0) - firstCost;
    if (inPeriod(expense.date)) {
      partners[0].realizedShare -= firstCost;
      partners[1].realizedShare -= expense.amount - firstCost;
    }
  }
  const firstBalance = balance.stock + balance.profit + balance.adjustments + balance.transfers;
  return { partners, products: [...products.values()], firstBalance, balance, saleSettlements,
    missingShares, awaitingStockPayments, awaitingPackaging, awaitingLossPayments, excludedReceipts, unassignedExpenses, unassignedReturnShipping };
}
