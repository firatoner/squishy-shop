import { calculatePartnership, consumedPackaging } from "./shop-partnership.ts";
import { periodSummary } from "./shop-analytics.ts";
import { calculateStockValue, type StockValueData } from "./shop-stock-value.ts";

type Ledger = Parameters<typeof calculatePartnership>[0];
type ClosingOrder = Ledger["orders"][number] & { platform: string; reference?: string | null; gross: number; cost: number; expectedReceipt: number };
type ClosingCash = Ledger["cash"][number] & { id?: number };
export type WeeklyClosingData = Omit<Ledger,"users"|"orders"|"purchases"|"cash"> & Omit<StockValueData,"users"|"orders"|"purchases"> & {
  users: StockValueData["users"];
  orders: ClosingOrder[];
  purchases: (Ledger["purchases"][number] & StockValueData["purchases"][number])[];
  cash: ClosingCash[];
};

const DAY = 86400000;
export const dayDistance = (later: string, earlier: string) => Math.round((Date.parse(later+"T00:00:00Z")-Date.parse(earlier+"T00:00:00Z"))/DAY);
export function shiftDate(date: string, days: number) {
  const d = new Date(date+"T00:00:00Z");
  d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
}
export function todayInIstanbul(now=new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Istanbul",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(part=>[part.type,part.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export function mondayOf(date: string) {
  const weekday = new Date(date+"T00:00:00Z").getUTCDay();
  return shiftDate(date,-((weekday+6)%7));
}
export function weekWindow(anchor:string,today:string) {
  const start=mondayOf(anchor>today?today:anchor);
  const end=shiftDate(start,6);
  const through=end<today?end:today;
  return {start,end,through,previousDay:shiftDate(start,-1),partial:through<end,current:start===mondayOf(today),days:dayDistance(through,start)+1};
}
const sum = <T>(items: T[], value: (item:T)=>number) => items.reduce((total,item)=>total+value(item),0);

export function calculateWeeklyClosing(data:WeeklyClosingData,anchor:string,today:string) {
  const period=weekWindow(anchor,today);
  const inWeek=(date:string)=>date>=period.start&&date<=period.through;
  const summary=periodSummary(data,period.start,period.through);
  const ledger=calculatePartnership(data,period.start,period.through);
  const prior=calculatePartnership(data,period.previousDay,period.previousDay);
  const users=[...data.users].sort((a,b)=>a.id-b.id);
  const cash=data.cash.filter(entry=>inWeek(entry.date));
  const transfers=data.partnerTransfers.filter(entry=>inWeek(entry.date));
  const receiptGross=sum(cash.filter(entry=>entry.kind==="receipt"),entry=>entry.amount);
  const refunds=-sum(cash.filter(entry=>entry.kind==="refund"),entry=>entry.amount);
  const stockPurchaseCash=-sum(cash.filter(entry=>entry.kind==="purchase"),entry=>entry.amount);
  const packagingPurchaseCash=-sum(cash.filter(entry=>entry.kind==="packaging-purchase"),entry=>entry.amount);
  const expenseCash=-sum(cash.filter(entry=>entry.kind==="expense"),entry=>entry.amount);
  // Direct sale costs may contain both legacy separate shipping and new return freight.
  const saleCostCash=-sum(cash.filter(entry=>entry.kind==="sale-cost"),entry=>entry.amount);
  const netCash=sum(cash,entry=>entry.amount);
  const generalExpenses=sum(data.expenses.filter(expense=>inWeek(expense.date)),expense=>expense.amount);
  const actualPackaging=sum(data.orders,order=>sum(consumedPackaging(order,period.through).filter(entry=>inWeek(entry.date)),entry=>entry.cost));
  const receiptCount=cash.filter(entry=>entry.kind==="receipt").length;
  const receivedOrderGross=sum(data.orders.filter(order=>order.receiptDate!==null&&order.receiptAmount!==null&&inWeek(order.receiptDate)),order=>order.gross);
  const cashByPerson=users.map(user=>{
    const entries=cash.filter(entry=>entry.memberId===user.id);
    const outgoing=sum(transfers.filter(transfer=>transfer.senderId===user.id),transfer=>transfer.amount);
    const incoming=sum(transfers.filter(transfer=>transfer.recipientId===user.id),transfer=>transfer.amount);
    const externalNet=sum(entries,entry=>entry.amount);
    return {id:user.id,name:user.name,receipts:sum(entries.filter(entry=>entry.kind==="receipt"),entry=>entry.amount),outflows:-sum(entries.filter(entry=>entry.amount<0),entry=>entry.amount),externalNet,incoming,outgoing,afterTransfers:externalNet+incoming-outgoing};
  });
  const unassignedCash=netCash-sum(cashByPerson,person=>person.externalNet);
  const allThrough=data.orders.filter(order=>order.date<=period.through);
  // Current status is the best available record, not a historically frozen status snapshot.
  const pending=allThrough.filter(order=>(order.status==="pending"||order.status==="packed")&&
    (order.receiptDate===null||order.receiptDate>period.through||order.receiptAmount===null))
    .map(order=>({id:order.id,date:order.date,platform:order.platform,reference:order.reference??"",status:order.status,expected:order.expectedReceipt,days:dayDistance(period.through,order.date)}))
    .sort((a,b)=>b.days-a.days||a.id-b.id);
  const olderPending=pending.filter(row=>row.days>=7);
  const lateReceipts=allThrough.filter(order=>order.receiptDate!==null&&order.receiptAmount!==null&&inWeek(order.receiptDate)&&dayDistance(order.receiptDate,order.date)>=7)
    .map(order=>({id:order.id,date:order.date,receiptDate:order.receiptDate!,amount:order.receiptAmount!,platform:order.platform,days:dayDistance(order.receiptDate!,order.date)}))
    .sort((a,b)=>b.days-a.days||a.id-b.id);
  const pendingIds=new Set(pending.map(row=>row.id));
  const reviewOrders=allThrough.filter(order=>inWeek(order.date)||pendingIds.has(order.id)||(order.receiptDate!==null&&inWeek(order.receiptDate)));
  const missingReferences=reviewOrders.filter(order=>!order.reference?.trim()).map(order=>({id:order.id,date:order.date,platform:order.platform}));
  const knownUserIds=new Set(users.map(user=>user.id));
  const payerReviews=reviewOrders.flatMap(order=>{
    const reasons:string[]=[];
    if(order.receiptDate!==null&&order.receiptDate<=period.through&&order.receiptAmount!==null&&(order.recipientId===null||!knownUserIds.has(order.recipientId)))reasons.push("Tahsilatı alan kişi yok");
    if(order.shipping>0&&order.shippingPayerId==null)reasons.push("Kargo platform kesintisi mi, ayrıca ödeme mi? Ödeyen açık değil");
    if(order.packing>0&&order.packagingSelection===undefined&&order.packingPayerId==null)reasons.push("Eski/manuel paketleme tutarı: ödeyen kaydı yok");
    return reasons.length?[{id:order.id,date:order.date,reasons}]:[];
  });
  const cashReceiptMismatch=allThrough.filter(order=>order.receiptDate!==null&&order.receiptDate<=period.through&&inWeek(order.receiptDate)&&order.receiptAmount!==null).filter(order=>{
    const matches=cash.filter(entry=>entry.kind==="receipt"&&entry.id===order.id);
    return matches.length!==1||matches[0].amount!==order.receiptAmount||matches[0].date!==order.receiptDate||matches[0].memberId!==order.recipientId;
  }).map(order=>order.id);
  const orphanReceiptCash=cash.filter(entry=>entry.kind==="receipt"&&entry.id!==undefined&&!data.orders.some(order=>order.id===entry.id)).map(entry=>entry.id!);
  const unmatchedTransfers=data.partnerTransfers.filter(transfer=>transfer.date<=period.through).map(transfer=>({id:transfer.id,date:transfer.date,
    senderId:transfer.senderId,recipientId:transfer.recipientId,amount:transfer.amount,unmatched:transfer.amount-sum(transfer.allocations??[],link=>link.amount)})).filter(row=>row.unmatched>0).sort((a,b)=>a.date.localeCompare(b.date));
  const currentStock=calculateStockValue(data,{Dolap:null,Gardrops:null,packing:null});
  const currentPackagingCapital=sum(data.packagingPurchases??[],purchase=>purchase.remainingCost);
  return {period,summary,ledger,prior,users,actual:{receiptGross,refunds,receiptCount,receivedOrderGross,stockPurchaseCash,packagingPurchaseCash,expenseCash,saleCostCash,netCash,generalExpenses,actualPackaging},
    cashByPerson,unassignedCash,transferTotal:sum(transfers,transfer=>transfer.amount),pending,pendingTotal:sum(pending,row=>row.expected),olderPending,olderPendingTotal:sum(olderPending,row=>row.expected),lateReceipts,missingReferences,payerReviews,cashReceiptMismatch,orphanReceiptCash,unmatchedTransfers,
    currentStock:{units:currentStock.units,cost:currentStock.cost,unmatched:currentStock.unmatched,packagingCapital:currentPackagingCapital},
    balanceDelta:ledger.firstBalance-prior.firstBalance,assignedRealized:sum(ledger.partners,partner=>partner.realizedShare)};
}