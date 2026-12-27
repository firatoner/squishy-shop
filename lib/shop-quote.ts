import { allocate, type PurchasePayment } from "./shop-partnership.ts";

type Lot = { lotId: number; productId: number; quantity: number; usedQuantity: number; unitCost: number; firstPartnerShare: number | null; ownerId?: number | null };
type Purchase = { date: string; total?: number; lines: Lot[]; payments: PurchasePayment[]; openingPayerId?: number | null };
type QuoteLine = { productId: number; lotId?: number; quantity: number; agreedTotal: number };

export function estimateQuote(lines: QuoteLine[], purchases: Purchase[], net: number, packing: number, firstId: number, shareOverride?: number, sellerId?: number, otherOwnerGetsProfit = false, saleDate?: string) {
  const groups = new Map<string, { quantity: number; gross: number; cost: number; share: number | null }>();
  const stock = [0, 0];
  let unknownStock = 0;
  let costTotal = 0;
  const reserved = new Map<number, number>();
  for (const line of lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) return null;
    const lots = purchases.filter(purchase => !saleDate || purchase.date <= saleDate).flatMap(purchase => purchase.lines.filter(lot => lot.productId === line.productId
      && (line.lotId === undefined || lot.lotId === line.lotId)).map(lot => ({ lot, purchase })))
      .sort((a, b) => a.purchase.date.localeCompare(b.purchase.date) || a.lot.lotId - b.lot.lotId);
    let remaining = line.quantity;
    let remainder = line.agreedTotal % line.quantity;
    const unitPrice = Math.floor(line.agreedTotal / line.quantity);
    for (const { lot, purchase } of lots) {
      const used = Math.min(remaining, Math.max(0, lot.quantity - lot.usedQuantity - (reserved.get(lot.lotId) ?? 0)));
      if (!used) continue;
      reserved.set(lot.lotId, (reserved.get(lot.lotId) ?? 0) + used);
      const extra = Math.min(remainder, used);
      const cost = used * lot.unitCost;
      const share = shareOverride ?? (lot.ownerId == null || sellerId == null ? lot.firstPartnerShare
        : lot.ownerId !== sellerId && !otherOwnerGetsProfit ? 50 : lot.ownerId === firstId ? 100 : 0);
      const key = line.productId + ":" + share;
      const group = groups.get(key) ?? { quantity: 0, gross: 0, cost: 0, share };
      group.quantity += used;
      group.gross += used * unitPrice + extra;
      group.cost += cost;
      groups.set(key, group);
      if (purchase.openingPayerId != null) stock[purchase.openingPayerId === firstId ? 0 : 1] += cost;
      else if (purchase.payments.length && (purchase.total === undefined || purchase.payments.reduce((sum, payment) => sum + payment.amount, 0) === purchase.total) && purchase.payments.some(payment => payment.amount > 0)) {
        const parts = allocate(cost, purchase.payments.map(payment => payment.amount));
        purchase.payments.forEach((payment, i) => { stock[payment.payerId === firstId ? 0 : 1] += parts[i]; });
      } else unknownStock += cost;
      costTotal += cost;
      remainder -= extra;
      remaining -= used;
      if (!remaining) break;
    }
    if (remaining) return null;
  }

  const buckets = [...groups.values()];
  const hasPrice = buckets.some(group => group.gross > 0);
  const distribution = allocate(net - packing, buckets.map(group => hasPrice ? group.gross : group.quantity));
  const profit = [0, 0];
  let missingShare = false;
  buckets.forEach((group, i) => {
    if (group.share == null) { missingShare = true; return; }
    const margin = distribution[i] - group.cost;
    const [first, second] = allocate(margin, [group.share, 100 - group.share]);
    profit[0] += first;
    profit[1] += second;
  });
  return { costTotal, margin: net - packing - costTotal, stock, unknownStock, profit, missingShare };
}
