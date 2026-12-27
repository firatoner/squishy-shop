export const stockPlatforms = ["Dolap", "Gardrops"] as const;
export type StockPlatform = typeof stockPlatforms[number];
type Payment = { payerId: number; amount: number };
export type StockValueData = {
  users: { id: number; name: string }[];
  products: { id: number; name: string; stock: number; dolapListPrice: number; gardropsListPrice: number }[];
  purchases: { total: number; payerId: number | null; openingPayerId?: number | null; paymentDate: string | null; payments: Payment[]; lines: { productId: number; quantity: number; usedQuantity: number; unitCost: number; ownerId?: number | null; firstPartnerShare: number | null }[] }[];
  orders: { platform: string; status: string; gross: number; receiptAmount: number | null; receiptDate: string | null; shipping: number; netAfterShipping?: number | null; shippingPayerId?: number | null; refunds?: unknown[] }[];
  settings: { defaultPacking: number };
};
export type StockAssumptions = Record<StockPlatform, number | null> & { packing: number | null };
export type StockBreakdown = { name: string; units: number; cost: number };
type Row = StockBreakdown & { id: number; ownerNames: string[]; Dolap: number | null; Gardrops: number | null };
const safeInt = (v: number) => Number.isSafeInteger(v) && v >= 0;
export function historicalStockRates(data: StockValueData) {
  return Object.fromEntries(stockPlatforms.map(platform => {
    const orders = data.orders.filter(o => o.platform === platform && o.status === "packed" && !!o.receiptDate && !(o.refunds?.length) && o.gross > 0 && o.receiptAmount != null && o.receiptAmount <= o.gross && o.receiptAmount >= 0);
    let gross = 0, deductions = 0, count = 0;
    for (const o of orders) {
      const deduction = o.gross - o.receiptAmount! + (o.netAfterShipping == null || o.shippingPayerId != null ? o.shipping : 0);
      if (deduction > o.gross || deduction < 0) continue;
      gross += o.gross; deductions += deduction; count++;
    }
    return [platform, { count, rate: gross ? Math.round(deductions / gross * 10000) / 100 : null }];
  })) as Record<StockPlatform, { count: number; rate: number | null }>;
}
function paymentParts(p: StockValueData["purchases"][number]): [string, number][] {
  if (p.openingPayerId != null) return [[String(p.openingPayerId), p.total]];
  const byPayer = new Map<string, number>();
  for (const payment of p.payments ?? []) {
    if (!safeInt(payment.amount)) return [];
    const id = payment.payerId == null ? "unknown" : String(payment.payerId);
    byPayer.set(id, (byPayer.get(id) ?? 0) + payment.amount);
  }
  if (!byPayer.size && p.payerId != null && p.paymentDate) return [[String(p.payerId), p.total]];
  const paid = [...byPayer.values()].reduce((a,b) => a+b,0);
  if (!safeInt(p.total) || paid > p.total) return [];
  if (paid < p.total) byPayer.set("unpaid", p.total-paid);
  return [...byPayer];
}
export function calculateStockValue(data: StockValueData, assumptions: StockAssumptions) {
  const userName = (id: number) => data.users.find(u => u.id === id)?.name ?? "Kayıtlı kişi #" + id;
  const owners = new Map<string, StockBreakdown>();
  const payers = new Map<string, number>();
  const rows: Row[] = [];
  let units = 0, cost = 0, unmatched = 0;
  const lotByProduct = new Map<number, Row>();
  for (const purchase of data.purchases) {
    for (const lot of purchase.lines) {
      const remaining = Math.max(0, lot.quantity - (lot.usedQuantity ?? 0));
      if (!remaining) continue;
      const lineCost = remaining * lot.unitCost;
      const owner = lot.ownerId != null ? userName(lot.ownerId) : lot.firstPartnerShare === 50 ? "Ortak / eski %50 kaydı" : "Sahip belirtilmemiş";
      const existing = lotByProduct.get(lot.productId);
      const product = data.products.find(p => p.id === lot.productId);
      const row = existing ?? { id: lot.productId, name: product?.name ?? "Ürün #" + lot.productId, units: 0, cost: 0, ownerNames: [], Dolap: product?.dolapListPrice ?? null, Gardrops: product?.gardropsListPrice ?? null };
      row.units += remaining; row.cost += lineCost;
      if (!row.ownerNames.includes(owner)) row.ownerNames.push(owner);
      lotByProduct.set(lot.productId, row);
      const group = owners.get(owner) ?? { name: owner, units: 0, cost: 0 };
      group.units += remaining; group.cost += lineCost; owners.set(owner, group);
      const parts = paymentParts(purchase);
      if (lineCost && parts.length && purchase.total > 0) {
        let cumulative = 0, previous = 0;
        for (const [key, weight] of parts) {
          cumulative += weight;
          const next = Math.round(lineCost * cumulative / purchase.total);
          payers.set(key, (payers.get(key) ?? 0) + next - previous);
          previous = next;
        }
      } else if (lineCost) payers.set("unknown", (payers.get("unknown") ?? 0) + lineCost);
      units += remaining; cost += lineCost;
    }
  }
  rows.push(...lotByProduct.values());
  for (const p of data.products) unmatched += Math.abs(p.stock - (lotByProduct.get(p.id)?.units ?? 0));
  rows.sort((a,b) => b.cost - a.cost);
  const projections = Object.fromEntries(stockPlatforms.map(platform => {
    let gross = 0, pricedCost = 0, pricedUnits = 0;
    for (const row of rows) {
      const price = row[platform];
      if (price == null || !safeInt(price) || price === 0) continue;
      gross += price * row.units; pricedCost += row.cost; pricedUnits += row.units;
    }
    const rate = assumptions[platform];
    const deductions = rate == null || !Number.isFinite(rate) || rate < 0 || rate > 100 ? null : Math.round(gross * rate / 100);
    const packing = assumptions.packing == null || !safeInt(assumptions.packing) ? null : assumptions.packing * pricedUnits;
    const receipt = deductions == null ? null : gross-deductions;
    const net = receipt == null || packing == null ? null : receipt-packing;
    return [platform, { gross, pricedUnits, missingUnits: units-pricedUnits, pricedCost, deductions, packing, receipt, net, profit: net == null ? null : net-pricedCost }];
  })) as Record<StockPlatform, { gross: number; pricedUnits: number; missingUnits: number; pricedCost: number; deductions: number | null; packing: number | null; receipt: number | null; net: number | null; profit: number | null }>;
  return { units, cost, unmatched, rows, owners: [...owners.values()], payers: [...payers].map(([key, amount]) => ({ name: key === "unpaid" ? "Ödenmemiş" : key === "unknown" ? "Ödeyen belirsiz" : userName(Number(key)), amount })), recordedPaid: [...payers].filter(([key]) => key !== "unknown" && key !== "unpaid").reduce((sum,[,v]) => sum+v,0), projections };
}
