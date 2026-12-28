import type { PackagingMaterialInput, PackagingPurchaseInput } from "./shop-packaging.ts";

export const stockPlatforms = ["Dolap", "Gardrops"] as const;
export type StockPlatform = typeof stockPlatforms[number];
type Payment = { payerId: number; amount: number };
type HistoricOrderLine = { productId: number; quantity: number; agreedPrice: number };
export type StockValueData = {
  users: { id: number; name: string }[];
  products: { id: number; name: string; stock: number; dolapListPrice: number; gardropsListPrice: number }[];
  purchases: { total: number; payerId: number | null; openingPayerId?: number | null; paymentDate: string | null; payments: Payment[]; lines: { productId: number; quantity: number; usedQuantity: number; unitCost: number; ownerId?: number | null; ownershipKind?: "personal" | "shared" | "legacy"; firstPartnerShare: number | null }[] }[];
  orders: { platform: string; status: string; gross: number; receiptAmount: number | null; receiptDate: string | null; shipping: number; netAfterShipping?: number | null; shippingPayerId?: number | null; refunds?: unknown[]; lines?: HistoricOrderLine[] }[];
  settings: { defaultPacking: number };
  packagingMaterials?: PackagingMaterialInput[];
  packagingPurchases?: PackagingPurchaseInput[];
};
export type StockAssumptions = Record<StockPlatform, number | null> & { packing: number | null; packingByOwner?: Record<number,number|null>; packingCommon?: number|null; shipping?: Partial<Record<StockPlatform,number | null>> };
export type StockBreakdown = { name: string; units: number; cost: number };
type Row = StockBreakdown & { id: number; ownerNames: string[]; Dolap: number | null; Gardrops: number | null };
type History = { count: number; units: number; gross: number; receipt: number; externalShipping: number; mixedCount: number; attributedCount:number };
const blankHistory = (): History => ({ count: 0, units: 0, gross: 0, receipt: 0, externalShipping: 0, mixedCount: 0, attributedCount:0 });
const safeInt = (v: number) => Number.isSafeInteger(v) && v >= 0;
const pct = (v: number) => Math.round(v * 100) / 100;
const ratio = (numerator: number, denominator: number) => denominator > 0 ? numerator / denominator * 100 : null;
const avg = (total: number, units: number) => units > 0 ? Math.round(total / units) : null;
const minProductOrders = 2;
function allocateByGross(total: number, weights: number[]) {
  const all = weights.reduce((a,b)=>a+b,0);
  let used = 0, previous = 0;
  return weights.map(weight => {
    used += weight;
    const next = Math.round(total * used / all);
    const part = next-previous;
    previous = next;
    return part;
  });
}
function summarize(h: History) {
  return {
    count: h.count, units: h.units, mixedCount: h.mixedCount,
    averageGross: h.attributedCount===h.count ? avg(h.gross,h.units):null, averageReceipt: h.attributedCount===h.count ? avg(h.receipt,h.units):null,
    averageShipping: h.attributedCount===h.count ? avg(h.externalShipping,h.units):null,
    deductionRate: ratio(h.gross-h.receipt,h.gross),
    shippingRate: ratio(h.externalShipping,h.gross),
  };
}
export function stockReceiptHistory(data: StockValueData) {
  const byPlatform = { Dolap: blankHistory(), Gardrops: blankHistory() };
  const byProduct = new Map<number,Record<StockPlatform,History>>();
  for (const o of data.orders) {
    if (!(stockPlatforms as readonly string[]).includes(o.platform) || o.status !== "packed" || !o.receiptDate || o.refunds?.length
      || !safeInt(o.gross) || o.gross === 0 || o.receiptAmount == null || !safeInt(o.receiptAmount) || o.receiptAmount > o.gross) continue;
    const platform = o.platform as StockPlatform;
    // Actual receipt is already net of platform deductions. Count shipping
    // separately only when marked external, or when the legacy model stored
    // receipt before shipping (netAfterShipping was absent).
    const shipping = o.netAfterShipping == null || o.shippingPayerId != null ? o.shipping : 0;
    if (!safeInt(shipping)) continue;
    const platformHistory = byPlatform[platform];
    platformHistory.count++; platformHistory.gross += o.gross;
    platformHistory.receipt += o.receiptAmount; platformHistory.externalShipping += shipping;
    const groups = new Map<number,{quantity:number; gross:number}>();
    for (const line of o.lines ?? []) {
      if (!safeInt(line.quantity) || line.quantity === 0 || !safeInt(line.agreedPrice)) continue;
      const group = groups.get(line.productId) ?? { quantity:0,gross:0 };
      group.quantity += line.quantity;
      group.gross += line.quantity * line.agreedPrice;
      groups.set(line.productId,group);
    }
    const rows = [...groups].filter(([,group]) => group.gross>0);
    const weights = rows.map(([,group])=>group.gross);
    // Only attribute receipts when line totals reconcile to the actual order.
    if (!rows.length || weights.reduce((a,b)=>a+b,0)!==o.gross) continue;
    platformHistory.attributedCount++; platformHistory.units += rows.reduce((sum,[,group])=>sum+group.quantity,0);
    if (rows.length>1) platformHistory.mixedCount++;
    const allocatedReceipts = allocateByGross(o.receiptAmount,weights);
    const allocatedShipping = allocateByGross(shipping,weights);
    rows.forEach(([id,group],i)=>{
      const histories = byProduct.get(id) ?? { Dolap:blankHistory(), Gardrops:blankHistory() };
      const h = histories[platform];
      h.count++; h.attributedCount++; h.units += group.quantity; h.gross += group.gross;
      h.receipt += allocatedReceipts[i]; h.externalShipping += allocatedShipping[i];
      if (rows.length>1) h.mixedCount++;
      byProduct.set(id,histories);
    });
  }
  return { platform: Object.fromEntries(stockPlatforms.map(p=>[p,summarize(byPlatform[p])])) as Record<StockPlatform,ReturnType<typeof summarize>>,
    products: new Map([...byProduct].map(([id,history])=>[id,Object.fromEntries(stockPlatforms.map(p=>[p,summarize(history[p])])) as Record<StockPlatform,ReturnType<typeof summarize>>])) };
}
export function historicalStockRates(data: StockValueData) {
  const history=stockReceiptHistory(data).platform;
  return Object.fromEntries(stockPlatforms.map(p=>[p,{ count:history[p].count, rate:history[p].deductionRate==null ? null : pct(history[p].deductionRate!+(history[p].shippingRate??0)) }])) as Record<StockPlatform,{count:number;rate:number|null}>;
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
function chooseRate(override:number|null|undefined, product:number|null, platform:number|null, productCount:number) {
  if (override != null) return Number.isFinite(override) && override>=0 && override<=100 ? { rate:override,source:"manual" as const } : {rate:null,source:"unknown" as const};
  if (productCount>=minProductOrders && product!=null) return {rate:product,source:"product" as const};
  if (platform!=null) return {rate:platform,source:"platform" as const};
  return {rate:null,source:"unknown" as const};
}
type LotScenario = {
  productId:number; units:number; cost:number;
  ownerId:number|null; kind:"personal"|"shared"|"legacy-shared"|"unknown";
  firstShare:number|null; payerParts:[string,number][];
};
type Allocation = { capital:number; profit:number; total:number };
type Breakdown = Record<"personal"|"common"|"unknown"|"combined",Allocation>;
const emptyAllocation=():Allocation=>({capital:0,profit:0,total:0});
const emptyBreakdown=():Breakdown=>({personal:emptyAllocation(),common:emptyAllocation(),unknown:emptyAllocation(),combined:emptyAllocation()});
const addAllocation=(breakdown:Breakdown,category:"personal"|"common"|"unknown",capital:number,profit:number)=>{
  for(const key of [category,"combined"] as const) {
    breakdown[key].capital+=capital; breakdown[key].profit+=profit; breakdown[key].total+=capital+profit;
  }
};
const splitShare=(amount:number,share:number)=>Math.sign(amount)*Math.round(Math.abs(amount)*share/100);
type RateChoice = ReturnType<typeof chooseRate>;
type ProductProjection = {
  history: ReturnType<typeof summarize>; deduction: RateChoice; shipping: RateChoice;
  price: number|null; unitReceipt: number|null; unitShipping:number|null; unitProfit:number|null;
  gross: number|null; receipt: number|null; externalShipping:number|null; packing:number|null; net:number|null; profit:number|null;
};
export function calculateStockValue(data: StockValueData, assumptions: StockAssumptions) {
  const history=stockReceiptHistory(data);
  const userName = (id: number) => data.users.find(u => u.id === id)?.name ?? "Kayıtlı kişi #" + id;
  const owners = new Map<string, StockBreakdown>();
  const payers = new Map<string, number>();
  const rows: Row[] = [];
  let units = 0, cost = 0, unmatched = 0;
  const lotByProduct = new Map<number, Row>();
  const ownedLots: { ownerId:number; productId:number; units:number; cost:number }[]=[];
  const scenarioLots: LotScenario[]=[];
  const members=[...data.users].sort((a,b)=>a.id-b.id);
  const knownMemberIds=new Set(members.map(m=>String(m.id)));
  for (const purchase of data.purchases) {
    for (const lot of purchase.lines) {
      const remaining = Math.max(0, lot.quantity - (lot.usedQuantity ?? 0));
      if (!remaining) continue;
      const lineCost = remaining * lot.unitCost;
      if (lot.ownerId!=null) ownedLots.push({ownerId:lot.ownerId,productId:lot.productId,units:remaining,cost:lineCost});
      const owner = lot.ownerId != null ? userName(lot.ownerId) : lot.ownershipKind === "shared" ? "Ortak (kâr payı " + (lot.firstPartnerShare == null ? "belirsiz" : "%" + lot.firstPartnerShare) + ")" : lot.firstPartnerShare != null ? "Eski kayıt · kâr payı %" + lot.firstPartnerShare + " · sahip belirsiz" : "Sahip belirtilmemiş";
      const existing = lotByProduct.get(lot.productId);
      const product = data.products.find(p => p.id === lot.productId);
      const row = existing ?? { id: lot.productId, name: product?.name ?? "Ürün #" + lot.productId, units: 0, cost: 0, ownerNames: [], Dolap: product?.dolapListPrice ?? null, Gardrops: product?.gardropsListPrice ?? null };
      row.units += remaining; row.cost += lineCost;
      if (!row.ownerNames.includes(owner)) row.ownerNames.push(owner);
      lotByProduct.set(lot.productId, row);
      const group = owners.get(owner) ?? { name: owner, units: 0, cost: 0 };
      group.units += remaining; group.cost += lineCost; owners.set(owner, group);
      const parts = paymentParts(purchase);
      const paidParts:[string,number][]=[];
      if (lineCost && parts.length && purchase.total > 0) {
        let cumulative = 0, previous = 0;
        for (const [key, weight] of parts) {
          cumulative += weight;
          const next = Math.round(lineCost * cumulative / purchase.total);
          payers.set(key, (payers.get(key) ?? 0) + next - previous);
          paidParts.push([key,next-previous]);
          previous = next;
        }
      } else if (lineCost) {
        payers.set("unknown", (payers.get("unknown") ?? 0) + lineCost);
        paidParts.push(["unknown",lineCost]);
      }
      const paidByBoth=members.length===2 && parts.length===2 && parts.every(([key,amount])=>knownMemberIds.has(key)&&amount>0)
        && new Set(parts.map(([key])=>key)).size===2 && parts.reduce((sum,[,amount])=>sum+amount,0)===purchase.total;
      const kind:LotScenario["kind"]=lot.ownerId!=null?"personal":lot.ownershipKind==="shared"?"shared":
        lot.firstPartnerShare===50&&paidByBoth?"legacy-shared":"unknown";
      scenarioLots.push({productId:lot.productId,units:remaining,cost:lineCost,ownerId:lot.ownerId??null,kind,
        firstShare:lot.firstPartnerShare,payerParts:paidParts});
      units += remaining; cost += lineCost;
    }
  }
  rows.push(...lotByProduct.values());
  for (const p of data.products) unmatched += Math.abs(p.stock - (lotByProduct.get(p.id)?.units ?? 0));
  rows.sort((a,b) => b.cost - a.cost);
  function packingForLot(lot:LotScenario) {
    const v=lot.ownerId!=null&&assumptions.packingByOwner&&Object.hasOwn(assumptions.packingByOwner,lot.ownerId)
      ? assumptions.packingByOwner[lot.ownerId]
      : lot.ownerId==null&&assumptions.packingCommon!==undefined ? assumptions.packingCommon : assumptions.packing;
    return v!=null&&safeInt(v)?v:null;
  }
  const detailedRows=rows.map(row=>{
    const packingAmounts=scenarioLots.filter(lot=>lot.productId===row.id).map(lot=>{const unit=packingForLot(lot);return unit==null?null:unit*lot.units;});
    const rowPacking=packingAmounts.some(amount=>amount==null)?null:packingAmounts.reduce<number>((sum,amount)=>sum+(amount??0),0);
    const platforms=Object.fromEntries(stockPlatforms.map(platform=>{
      const observed=history.products.get(row.id)?.[platform]??summarize(blankHistory());
      const deduction=chooseRate(assumptions[platform],observed.deductionRate,history.platform[platform].deductionRate,observed.count);
      const shipping=chooseRate(assumptions.shipping?.[platform],observed.shippingRate,history.platform[platform].shippingRate,observed.count);
      const price=row[platform]!=null && safeInt(row[platform]!) && row[platform]!>0 ? row[platform] : null;
      const gross=price==null?null:price*row.units;
      const unitReceipt=price==null||deduction.rate==null?null:Math.round(price*(100-deduction.rate)/100);
      const unitShipping=price==null||shipping.rate==null?null:Math.round(price*shipping.rate/100);
      const receipt=unitReceipt==null?null:unitReceipt*row.units;
      const externalShipping=unitShipping==null?null:unitShipping*row.units;
      const packing=price==null?null:rowPacking;
      const net=receipt==null||externalShipping==null||packing==null?null:receipt-externalShipping-packing;
      const profit=net==null?null:net-row.cost;
      return [platform,{history:observed,deduction,shipping,price,unitReceipt,unitShipping,unitProfit:profit==null?null:Math.round(profit/row.units),gross,receipt,externalShipping,packing,net,profit}];
    })) as Record<StockPlatform,ProductProjection>;
    return {...row,platforms};
  });
  const projections=Object.fromEntries(stockPlatforms.map(platform=>{
    const priced=detailedRows.filter(r=>r.platforms[platform].gross!=null);
    const estimatedUnits=priced.filter(r=>r.platforms[platform].profit!=null).reduce((a,r)=>a+r.units,0);
    const sum=(key:"gross"|"receipt"|"externalShipping"|"packing"|"net"|"profit")=>priced.every(r=>r.platforms[platform][key]!=null)?priced.reduce((a,r)=>a+(r.platforms[platform][key]??0),0):null;
    const gross=sum("gross")??0;
    const pricedCost=priced.reduce((a,r)=>a+r.cost,0), pricedUnits=priced.reduce((a,r)=>a+r.units,0);
    const receipt=sum("receipt");
    return [platform,{gross,pricedCost,pricedUnits,estimatedUnits,missingUnits:units-pricedUnits,deductions:receipt==null?null:gross-receipt,receipt,externalShipping:sum("externalShipping"),packing:sum("packing"),net:sum("net"),profit:sum("profit")}];
  })) as Record<StockPlatform,{gross:number; pricedCost:number; pricedUnits:number; estimatedUnits:number; missingUnits:number; deductions:number|null; receipt:number|null; externalShipping:number|null; packing:number|null; net:number|null; profit:number|null}>;
  const partnerScenarios=Object.fromEntries(stockPlatforms.map(platform=>{
    const partners=members.map(member=>({id:member.id,name:member.name,...emptyBreakdown()}));
    const unassigned=emptyBreakdown();
    let estimatedUnits=0,estimatedNet=0,estimatedCost=0,estimatedProfit=0;
    let commonUnits=0,legacySharedUnits=0,unknownOwnerUnits=0,personalUnits=0;
    for(const lot of scenarioLots){
      const row=detailedRows.find(r=>r.id===lot.productId)!;
      const projection=row.platforms[platform];
      if(lot.kind==="legacy-shared")legacySharedUnits+=lot.units;
      if(lot.kind==="legacy-shared"||lot.kind==="shared")commonUnits+=lot.units;
      else if(lot.kind==="personal")personalUnits+=lot.units;
      else unknownOwnerUnits+=lot.units;
      const unitPacking=packingForLot(lot);
      if(projection.unitReceipt==null||projection.unitShipping==null||unitPacking==null)continue;
      const amount=(projection.unitReceipt-projection.unitShipping-unitPacking)*lot.units;
      const profit=amount-lot.cost;
      estimatedUnits+=lot.units;estimatedNet+=amount;estimatedCost+=lot.cost;estimatedProfit+=profit;
      const category=lot.kind==="personal"?"personal":lot.kind==="shared"||lot.kind==="legacy-shared"?"common":"unknown";
      for(const [key,capital] of lot.payerParts){
        const partner=partners.find(p=>String(p.id)===key);
        addAllocation(partner??unassigned,category,capital,0);
      }
      if(lot.kind==="personal"){
        addAllocation(partners.find(p=>p.id===lot.ownerId)??unassigned,category,0,profit);
      }else if(category==="common"&&partners.length===2&&lot.firstShare!=null&&Number.isInteger(lot.firstShare)&&lot.firstShare>=0&&lot.firstShare<=100){
        const first=splitShare(profit,lot.firstShare);
        addAllocation(partners[0],category,0,first);
        addAllocation(partners[1],category,0,profit-first);
      }else{
        addAllocation(unassigned,category,0,profit);
      }
    }
    const assignedNet=partners.reduce((sum,p)=>sum+p.combined.total,0);
    return [platform,{partners,unassigned,estimatedUnits,unestimatedUnits:units-estimatedUnits,estimatedNet,estimatedCost,estimatedProfit,
      assignedNet,reconciliationDifference:estimatedNet-assignedNet-unassigned.combined.total,
      commonUnits,legacySharedUnits,unknownOwnerUnits,personalUnits}];
  })) as Record<StockPlatform,{partners:({id:number;name:string}&Breakdown)[];unassigned:Breakdown;
    estimatedUnits:number;unestimatedUnits:number;estimatedNet:number;estimatedCost:number;estimatedProfit:number;assignedNet:number;
    reconciliationDifference:number;commonUnits:number;legacySharedUnits:number;unknownOwnerUnits:number;personalUnits:number}>;
  const ownerProjections=data.users.map(user=>{
    const lots=ownedLots.filter(lot=>lot.ownerId===user.id);
    const platformResults=Object.fromEntries(stockPlatforms.map(platform=>{
      let net=0,profit=0,unknown=false,pricedUnits=0;
      for (const lot of lots) {
        const row=detailedRows.find(r=>r.id===lot.productId)!;
        const projection=row.platforms[platform];
        const unitPacking=assumptions.packingByOwner&&Object.hasOwn(assumptions.packingByOwner,user.id)?assumptions.packingByOwner[user.id]:assumptions.packing;
        if (projection.unitReceipt==null||projection.unitShipping==null||unitPacking==null||!safeInt(unitPacking)) { unknown=true; continue; }
        const amount=(projection.unitReceipt-projection.unitShipping-unitPacking)*lot.units;
        net+=amount; profit+=amount-lot.cost; pricedUnits+=lot.units;
      }
      return [platform,{net:unknown?null:net,profit:unknown?null:profit,pricedUnits}];
    })) as Record<StockPlatform,{net:number|null;profit:number|null;pricedUnits:number}>;
    return {name:user.name,units:lots.reduce((a,l)=>a+l.units,0),cost:lots.reduce((a,l)=>a+l.cost,0),platforms:platformResults};
  }).filter(owner=>owner.units>0);
  return { units, cost, unmatched, ownerProjections, partnerScenarios, rows:detailedRows, owners: [...owners.values()], payers: [...payers].map(([key, amount]) => ({ name: key === "unpaid" ? "Ödenmemiş" : key === "unknown" ? "Ödeyen belirsiz" : userName(Number(key)), amount })), recordedPaid: [...payers].filter(([key]) => key !== "unknown" && key !== "unpaid").reduce((sum,[,v]) => sum+v,0), projections };
}
