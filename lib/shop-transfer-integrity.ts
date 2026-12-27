import { calculatePartnership, type PartnerTransfer } from "./shop-partnership.ts";

type State = Parameters<typeof calculatePartnership>[0];
type Link = { orderId: number; amount: number };
export class TransferAllocationError extends Error {}
const sorted = (links: Link[]) => [...links].sort((a,b) => a.orderId-b.orderId).map(l=>[l.orderId,l.amount]);
export function prepareTransferAllocation(state: State, input: { id?: number; senderId?: number; recipientId?: number; date?: string; amount?: number; allocations: Link[]; expectedAllocations?: Link[] }) {
  const existing = input.id === undefined ? undefined : state.partnerTransfers.find(t => t.id === input.id);
  if (input.id !== undefined && !existing) throw new TransferAllocationError("Transfer bulunamadı.");
  if (existing && JSON.stringify(sorted(existing.allocations ?? [])) !== JSON.stringify(sorted(input.expectedAllocations ?? []))) throw new TransferAllocationError("Eşleştirme değişti. Sayfayı yenileyin.");
  const transfer = existing ?? input as Pick<PartnerTransfer, "senderId" | "recipientId" | "date" | "amount">;
  const [first,second] = [...state.users].sort((a,b) => a.id-b.id);
  if (!first || !second || ![first.id,second.id].includes(transfer.senderId) || ![first.id,second.id].includes(transfer.recipientId) || transfer.senderId === transfer.recipientId) throw new TransferAllocationError("Geçerli iki ortak seçin.");
  if (input.allocations.reduce((sum,l)=>sum+l.amount,0)>transfer.amount) throw new TransferAllocationError("Eşleştirme transfer tutarını aşamaz.");
  const others = state.partnerTransfers.filter(t => t.id !== existing?.id);
  const settlements = calculatePartnership({...state,partnerTransfers:others},"1900-01-01","9999-12-31").saleSettlements;
  const side = transfer.senderId === first.id ? -1 : 1;
  const limits = input.allocations.map(link => {
    const settlement = settlements.find(s => s.orderId === link.orderId);
    if (!settlement || settlement.date > transfer.date || Math.sign(settlement.total) !== side) throw new TransferAllocationError("Satışın transfer tarihinde bu yönde ödenebilir bir alacağı yok.");
    let matched = 0;
    for (const t of others) for (const l of t.allocations ?? []) if (l.orderId === link.orderId) {
      if (t.senderId !== transfer.senderId || t.recipientId !== transfer.recipientId) throw new TransferAllocationError("Satışta ters yönde eski eşleştirme var; önce onu düzeltin.");
      matched += l.amount;
    }
    if (link.amount > Math.abs(settlement.total)-matched) throw new TransferAllocationError("Ödeme satışın kalan alacağını aşamaz.");
    return {orderId:link.orderId,total:settlement.total,eligibleDate:settlement.date};
  });
  const snapshot = {users:state.users, orders:state.orders, purchases:state.purchases, partnerTransfers:state.partnerTransfers, stockLosses: state.stockLosses ?? [], expenses:state.expenses, cash:state.cash};
  return {allocationSnapshot:snapshot,allocationLimits:limits};
}
