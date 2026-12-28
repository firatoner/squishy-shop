import { calculatePartnership, refundsByLine, consumedPackaging, type PackagingPlan, type OrderRefund, type ReturnShippingCost } from "./shop-partnership.ts";

type PerformanceData = Parameters<typeof calculatePartnership>[0] & {
  products: { id: number; name: string; stock: number }[];
  purchases: {
    id: number; date: string; paymentDate: string | null; payerId: number | null;
    lines: { productId: number; quantity: number; usedQuantity: number }[];
  }[];
};

export function calculatePerformance(data: PerformanceData, from: string, through: string, today: string) {
  const sales = new Map(calculatePartnership(data, from, through).products.map(product => [product.productId, product]));
  const stockDates = new Map<number, string>();
  for (const purchase of data.purchases) {
    for (const line of purchase.lines) {
      if (line.quantity <= line.usedQuantity) continue;
      const current = stockDates.get(line.productId);
      if (!current || purchase.date < current) stockDates.set(line.productId, purchase.date);
    }
  }
  return data.products.map(product => {
    const sale = sales.get(product.id);
    const oldest = stockDates.get(product.id);
    const daysInStock = oldest ? Math.max(0, Math.floor((Date.parse(today + "T00:00:00Z") - Date.parse(oldest + "T00:00:00Z")) / 86400000)) : 0;
    return {
      id: product.id, name: product.name, stock: product.stock, daysInStock,
      quantity: sale?.quantity ?? 0, gross: sale?.gross ?? 0, profit: sale?.profit ?? 0,
      lossCost: sale?.lossCost ?? 0,
      margin: sale?.gross ? sale.profit / sale.gross * 100 : null,
    };
  });
}

export function performanceTrend(data: PerformanceData, from: string, through: string) {
  const dayMs = 86400000;
  const firstDay = Date.parse(from + "T00:00:00Z");
  const totalDays = Math.floor((Date.parse(through + "T00:00:00Z") - firstDay) / dayMs) + 1;
  const bucketDays = Math.max(1, Math.ceil(totalDays / 12));
  const buckets = Array.from({ length: Math.ceil(totalDays / bucketDays) }, (_, index) => ({
    date: new Date(firstDay + index * bucketDays * dayMs).toISOString().slice(0, 10), gross: 0, profit: 0,
  }));
  for (const order of data.orders) {
    if (order.date < from || order.date > through || !reportable(order)) continue;
    const index = Math.floor((Date.parse(order.date + "T00:00:00Z") - firstDay) / dayMs / bucketDays);
    const gross = order.lines.reduce((sum, line) => sum + line.quantity * line.agreedPrice, 0);
    const cost = order.lines.reduce((sum, line) => sum + line.quantity * line.unitCost, 0);
    const returns = refundMetrics(order, through);
    buckets[index].gross += gross - returns.amount;
    buckets[index].profit += (order.netAfterShipping ?? (gross - order.platformFee - order.shipping)) - (order.packagingSelection === undefined ? order.packing : 0) - cost
      - returns.amount + returns.restockedCost;
  }
  for (const order of data.orders) {
    if (!order.packagingPackedDate || order.packagingPackedDate < from || order.packagingPackedDate > through) continue;
    const index = Math.floor((Date.parse(order.packagingPackedDate + "T00:00:00Z") - firstDay) / dayMs / bucketDays);
    buckets[index].profit -= consumedPackaging(order, through).reduce((sum, entry) => sum + entry.cost, 0);
  }
  for (const order of data.orders) for (const expense of order.returnShippingCosts ?? []) {
    if (expense.date < from || expense.date > through) continue;
    const index = Math.floor((Date.parse(expense.date + "T00:00:00Z") - firstDay) / dayMs / bucketDays);
    buckets[index].profit -= expense.amount;
  }
  for (const loss of data.stockLosses ?? []) {
    if (loss.date < from || loss.date > through) continue;
    const index = Math.floor((Date.parse(loss.date + "T00:00:00Z") - firstDay) / dayMs / bucketDays);
    buckets[index].profit -= loss.lines.reduce((sum, line) => sum + line.quantity * line.unitCost, 0);
  }
  return buckets;
}

type PlatformOrder = PackagingPlan & {
  platform: string; date: string; status: string; gross: number; platformFee: number; shipping: number;
  packing: number; cost: number; netAfterShipping?: number | null; refunds?: OrderRefund[]; returnShippingCosts?: ReturnShippingCost[];
  lines: { lineId?: number; quantity: number; unitCost?: number }[];
};

export function reportable(order: { status: string; refunds?: OrderRefund[] }) {
  return order.status === "pending" || order.status === "packed" || (order.status === "returned" && !!order.refunds?.length);
}

function refundMetrics(order: Pick<PlatformOrder, "lines" | "refunds">, through: string) {
  const refunds = refundsByLine(order.refunds, through);
  return order.lines.reduce<{ quantity: number; amount: number; restockedCost: number }>((totals, line) => {
    const refund = refunds.get(line.lineId ?? 0);
    return {
      quantity: totals.quantity + line.quantity - (refund?.quantity ?? 0),
      amount: totals.amount + (refund?.amount ?? 0),
      restockedCost: totals.restockedCost + (refund?.restocked ?? 0) * (line.unitCost ?? 0),
    };
  }, { quantity: 0, amount: 0, restockedCost: 0 });
}

export function comparePlatforms(orders: PlatformOrder[], from: string, through: string) {
  return ["Dolap", "Gardrops"].map(platform => {
    const period = orders.filter(order => order.platform === platform && order.date >= from && order.date <= through);
    const report = period.filter(reportable);
    const metrics = report.map(order => ({ order, ...refundMetrics(order, through) }));
    const activeCount = metrics.filter(row => row.quantity > 0 || !row.order.refunds?.length).length;
    const gross = metrics.reduce((sum, row) => sum + row.order.gross - row.amount, 0);
    const deductions = report.reduce((sum, order) =>
      sum + (order.netAfterShipping == null ? order.platformFee + order.shipping : order.gross - order.netAfterShipping), 0);
    const packing = report.reduce((sum, order) => sum + (order.packagingSelection === undefined ? order.packing : 0), 0)
      + orders.filter(order => order.platform === platform && order.packagingSelection !== undefined && order.packagingPackedDate != null
         && order.packagingPackedDate >= from && order.packagingPackedDate <= through)
        .reduce((sum, order) => sum + consumedPackaging(order, through).reduce((cost, entry) => cost + entry.cost, 0), 0);
    const cost = metrics.reduce((sum, row) => sum + row.order.cost - row.restockedCost, 0);
    // Return freight belongs to the date it was paid, even if the order was sold in an earlier period.
    const returnShipping = orders.filter(order => order.platform === platform)
      .flatMap(order => order.returnShippingCosts ?? [])
      .filter(expense => expense.date >= from && expense.date <= through)
      .reduce((sum, expense) => sum + expense.amount, 0);
    const profit = gross - deductions - packing - cost - returnShipping;
    return {
      platform, orders: activeCount, quantity: metrics.reduce((sum, row) => sum + row.quantity, 0),
      gross, deductions, packing, cost, returnShipping, profit,
      averageBasket: activeCount ? Math.round(gross / activeCount) : null,
      margin: gross > 0 ? profit / gross * 100 : null,
      cancelled: period.filter(order => order.status === "cancelled").length,
      returned: period.filter(order => order.status === "returned" && !order.refunds?.length).length
        + metrics.filter(row => row.quantity === 0 && row.order.refunds?.length).length,
    };
  });
}

export function restockSuggestions(
  data: Pick<PerformanceData, "products" | "orders">, today: string, windowDays: number, targetDays: number,
) {
  if (!Number.isInteger(windowDays) || !Number.isInteger(targetDays) || windowDays < 1 || targetDays < 1 || windowDays > 365 || targetDays > 365) {
    throw new RangeError("Gün sayısı 1–365 arasında olmalı.");
  }
  const start = new Date(today + "T00:00:00Z");
  start.setUTCDate(start.getUTCDate() - windowDays + 1);
  const from = start.toISOString().slice(0, 10);
  const sold = new Map<number, number>();
  for (const order of data.orders) {
    if (order.date < from || order.date > today || !reportable(order)) continue;
    const refunds = refundsByLine(order.refunds, today);
    for (const line of order.lines) sold.set(line.productId,
      (sold.get(line.productId) ?? 0) + line.quantity - (refunds.get(line.lineId ?? 0)?.quantity ?? 0));
  }
  return data.products.map(product => {
    const quantity = sold.get(product.id) ?? 0;
    const targetStock = Math.ceil(quantity * targetDays / windowDays);
    return {
      ...product, quantity, dailySales: quantity / windowDays,
      daysRemaining: quantity ? product.stock * windowDays / quantity : null,
      targetStock, suggestedQuantity: Math.max(0, targetStock - product.stock),
    };
  });
}
