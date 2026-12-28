"use client";

import { useMemo, useState } from "react";
import { CalendarDays, Coins, Wallet } from "lucide-react";
import { calculateWeeklyClosing, mondayOf, shiftDate, todayInIstanbul, type WeeklyClosingData } from "@/lib/shop-weekly-closing";

const formatter=new Intl.NumberFormat("tr-TR",{style:"currency",currency:"TRY"});
const money=(amount:number)=>formatter.format(amount/100);
const signed=(amount:number)=>amount>0?`+${money(amount)}`:money(amount);
const date=(day:string)=>new Intl.DateTimeFormat("tr-TR",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"}).format(new Date(day+"T00:00:00Z"));
const checklist=["Platform tahsilatlarını banka girişleriyle karşılaştırdım.","İade, iptal ve kargo kesintilerini kontrol ettim.","Ambalaj alımı ile kullanılan ambalaj maliyetini ayrı kontrol ettim.","Ortak transferlerini ve kalan alacağı karşılaştırdım.","Eksik kayıtları ve bekleyen tahsilatları gözden geçirdim."] as const;

export function WeeklyClosingPage({data,onOpenOrder}:{data:WeeklyClosingData;onOpenOrder?:(orderId:number)=>void}) {
  const today=todayInIstanbul();
  const [anchor,setAnchor]=useState(()=>mondayOf(today));
  const [checks,setChecks]=useState<Record<string,boolean[]>>({});
  const report=useMemo(()=>calculateWeeklyClosing(data,anchor,today),[data,anchor,today]);
  const {period,summary,actual,ledger,prior,users}=report;
  const checked=checks[period.start]??checklist.map(()=>false);
  const partnerName=(id:number)=>users.find(user=>user.id===id)?.name??`#${id}`;
  const balance=(amount:number)=>amount===0?"Denk":amount>0?`${users[1]?.name??"İkinci ortak"} → ${users[0]?.name??"İlk ortak"}: ${money(amount)}`:`${users[0]?.name??"İlk ortak"} → ${users[1]?.name??"İkinci ortak"}: ${money(-amount)}`;
  const orderId=(id:number)=>onOpenOrder?<button type="button" onClick={()=>onOpenOrder(id)}>#{id}</button>:`#${id}`;
  return <>
    <header className="section-header weekly-closing-header"><div><h1>Haftalık Kapanış</h1><p>Satış, kasa, gider ve ortak mutabakatını tek yerde incele.</p></div></header>
    <div className="panel stack">
      <div className="panel-head"><div><h2>{date(period.start)} – {date(period.end)}</h2><p className="subtle">{period.partial?`${date(period.through)} dahil ${period.days}/7 gün · Hafta henüz kapanmadı.`:period.current?"Bu hafta · Bugün son gün; gün kapanışı henüz tamamlanmamış olabilir.":"Pazartesi – Pazar · Seçilen geçmiş hafta"}</p></div>
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button type="button" onClick={()=>setAnchor(shiftDate(period.start,-7))}>← Önceki</button><button type="button" onClick={()=>setAnchor(mondayOf(today))}>Bu hafta</button><button type="button" onClick={()=>setAnchor(shiftDate(period.start,7))} disabled={period.current}>Sonraki →</button></div></div>
      <p className="subtle">Okuma amaçlı rapor. Hafta kilitlenmez veya muhasebe kaydı oluşturulmaz. Geçmiş haftalar bugünkü kayıtlar ve bilinen işlem tarihleri üzerinden yeniden hesaplanır; eski sipariş durumları tam bir tarihsel anlık görüntü değildir.</p>
    </div>
    <div className="metrics" style={{marginTop:18}}>
      <div className="metric"><CalendarDays className="icon" size={22}/><div>Haftanın satış brütü</div><strong className="metric-value">{money(summary.gross)}</strong><span className="subtle">{summary.orders} aktif satış · sipariş tarihine göre</span></div>
      <div className="metric"><Wallet className="icon" size={22}/><div>Kayıtlı net tahsilat</div><strong className="metric-value">{money(summary.collected)}</strong><span className="subtle">{actual.receiptCount} giriş, iadeler düşüldükten sonra</span></div>
      <div className="metric"><Coins className="icon" size={22}/><div>Gerçekleşen atanmış kâr</div><strong className="metric-value">{money(report.assignedRealized)}</strong><span className="subtle">Ortak hesabının gerçekleşen payları toplamı</span></div>
    </div>
    <section className="panel stack"><h2>Satış ve gider ayrımı</h2>
      <div className="table-wrap"><table><thead><tr><th>Kalem</th><th>Tutar</th></tr></thead><tbody>
        <tr><td>Bu hafta tahsilatı girilen siparişlerin brüt satış değeri</td><td>{money(actual.receivedOrderGross)}</td></tr>
        <tr><td>Bankaya/platformdan geldiği kaydedilen tahsilat</td><td>{money(actual.receiptGross)}</td></tr>
        <tr><td>Geri gönderilen tutar (iade kasası)</td><td>{money(actual.refunds)}</td></tr>
        <tr><td>Satış tarihine göre hesaplanan marj (genel gider hariç; bekleyen satış dahil)</td><td>{money(summary.profit)}</td></tr>
        <tr><td>Genel gider kaydı</td><td>{money(actual.generalExpenses)}</td></tr>
        <tr><td>Ambalaj alımına ödenen sermaye (tüketim değil)</td><td>{money(actual.packagingPurchaseCash)}</td></tr>
        <tr><td>Ambalaj kullanımının gerçek FIFO maliyeti</td><td>{money(actual.actualPackaging)}</td></tr>
        <tr><td>Paketleme maliyeti toplamı (FIFO + eski/manuel kayıt)</td><td>{money(summary.packingCost)}</td></tr>
        <tr><td>Ek iade/iptal kargo maliyeti</td><td>{money(summary.returnShippingCost)}</td></tr>
        <tr><td>Stok kayıp/hasar maliyeti</td><td>{money(summary.lossCost)}</td></tr>
      </tbody></table></div>
      <p className="subtle">Marj ile tahsilat aynı şey değildir. Paketleme tüketimi ve ek iade kargosu marja zaten dahil; ayrıca ikinci kez düşülmez. Ambalaj alımı ise nakit çıkışıdır, ürün kullanıldığında maliyet olur. Atanmış gerçekleşen kâr; ortak hesabı tamamlanmış payları ve atanmış giderleri kapsar, tüm satışların tahmini marjı değildir.</p>
    </section>
    <section className="panel stack"><h2>Kasa hareketleri · seçili hafta</h2><div className="table-wrap"><table><thead><tr><th>Kalem</th><th>Tutar</th></tr></thead><tbody>
      <tr><td>Tahsilat girişi</td><td>{money(actual.receiptGross)}</td></tr>
      <tr><td>İadeler</td><td>{money(-actual.refunds)}</td></tr>
      <tr><td>Mal alımı ödemeleri</td><td>{money(-actual.stockPurchaseCash)}</td></tr>
      <tr><td>Ambalaj alımı ödemeleri</td><td>{money(-actual.packagingPurchaseCash)}</td></tr>
      <tr><td>Genel gider ödemeleri</td><td>{money(-actual.expenseCash)}</td></tr>
      <tr><td>Doğrudan satış/kargo gider ödemeleri</td><td>{money(-actual.saleCostCash)}</td></tr>
      <tr><td><strong>Toplam kayıtlı net nakit hareketi</strong></td><td><strong>{signed(actual.netCash)}</strong></td></tr>
    </tbody></table></div>
      <h3>Gerçek ödeyen veya tahsilatı alan kişiye göre</h3><div className="table-wrap"><table><thead><tr><th>Ortak</th><th>Tahsilat</th><th>Nakit çıkışı</th><th>Dışa/İçe net</th><th>Ortak transferi: gelen / giden</th><th>Transfer sonrası net</th></tr></thead><tbody>{report.cashByPerson.map(person=><tr key={person.id}><td>{person.name}</td><td>{money(person.receipts)}</td><td>{money(person.outflows)}</td><td>{signed(person.externalNet)}</td><td>{money(person.incoming)} / {money(person.outgoing)}</td><td><strong>{signed(person.afterTransfers)}</strong></td></tr>)}<tr><td><strong>Genel</strong></td><td>{money(actual.receiptGross)}</td><td>{money(-actual.netCash+actual.receiptGross)}</td><td>{signed(actual.netCash)}</td><td>İç transfer: {money(report.transferTotal)}</td><td><strong>{signed(actual.netCash)}</strong></td></tr></tbody></table></div>
      {report.unassignedCash!==0&&<p>Ortağa atanamayan nakit farkı: {signed(report.unassignedCash)}.</p>}
      <p className="subtle">Bunlar yalnızca sisteme kaydedilen haftalık hareketlerdir; banka hesap bakiyesi veya banka mutabakatı değildir. Ortaklar arası transfer genel kasayı değiştirmez.</p>
    </section>
    <section className="panel stack"><h2>Ortak mutabakatı</h2>
      <div className="table-wrap"><table><thead><tr><th>Kalem</th><th>Yön ve tutar</th></tr></thead><tbody>
        <tr><td>Hafta başı devri ({date(period.previousDay)} dahil)</td><td>{balance(prior.firstBalance)}</td></tr>
        <tr><td>Hafta içi net değişim</td><td>{balance(report.balanceDelta)} <small className="subtle">({signed(report.balanceDelta)} ilk ortak yönünde)</small></td></tr>
        <tr><td><strong>{date(period.through)} itibarıyla kayıtlı net borç/alacak</strong></td><td><strong>{balance(ledger.firstBalance)}</strong></td></tr>
      </tbody></table></div>
      <h3>Haftanın gerçekleşen kâr/zarar payları</h3><div className="table-wrap"><table><thead><tr><th>Ortak</th><th>Atanmış gerçekleşen pay</th></tr></thead><tbody>{ledger.partners.map(person=><tr key={person.id}><td>{partnerName(person.id)}</td><td>{money(person.realizedShare)}</td></tr>)}</tbody></table></div>
      {(ledger.missingShares.size>0||ledger.awaitingStockPayments.size>0||ledger.awaitingPackaging.size>0||ledger.awaitingLossPayments>0||ledger.unassignedExpenses>0||ledger.unassignedReturnShipping.size>0||ledger.excludedReceipts!==0)&&<p className="subtle">Bakiye tüm doğrulanmamış kayıtları kapsamaz. Payı belirsiz satış: {ledger.missingShares.size}; stok ödemesi eksik: {ledger.awaitingStockPayments.size}; ambalajı tamamlanmamış: {ledger.awaitingPackaging.size}; hasar ödemesi eksik: {ledger.awaitingLossPayments}; payı belirsiz gider: {ledger.unassignedExpenses}; kargo açıklaması eksik: {ledger.unassignedReturnShipping.size}; kapalı satışı olan hariç tahsilat: {money(ledger.excludedReceipts)}.</p>}
      {!!report.unmatchedTransfers.length&&<details><summary>{report.unmatchedTransfers.length} transferde satışa bağlanmamış tutar (genel borç hesabına dahil)</summary><div className="table-wrap"><table><thead><tr><th>Transfer</th><th>Tarih</th><th>Yön</th><th>Eşleştirilmemiş tutar</th></tr></thead><tbody>{report.unmatchedTransfers.map(row=><tr key={row.id}><td>#{row.id}</td><td>{date(row.date)}</td><td>{partnerName(row.senderId)} → {partnerName(row.recipientId)}</td><td>{money(row.unmatched)}</td></tr>)}</tbody></table></div><p className="subtle">Eski toplu transferler bu şekilde kaydedilmiş olabilir. Yeni ödeme yapılması gerektiği anlamına gelmez.</p></details>}
    </section>
    <section className="panel stack"><h2>Bekleyen tahsilatlar ve inceleme</h2><p><strong>{report.pending.length} kayıt · {money(report.pendingTotal)} beklenen tahsilat</strong> · 7 gün ve üzeri: {report.olderPending.length} kayıt, {money(report.olderPendingTotal)}.</p>
      <p className="subtle">Süre satış tarihinden sayılıyor. Bu bir takip eşiğidir; platformun gerçek ödeme vadesi, gecikmesi veya banka durumu bilinmiyor. Geçmiş haftada o tarihte tahsilat kaydı yoksa bekleyen görünür; güncel sipariş durumları kullanılır.</p>
      {!!report.pending.length&&<details open><summary>Bekleyen satışlar ({report.pending.length})</summary><div className="table-wrap"><table><thead><tr><th>Satış</th><th>Tarih</th><th>Platform</th><th>Durum</th><th>Gün</th><th>Beklenen</th></tr></thead><tbody>{report.pending.map(row=><tr key={row.id}><td>{orderId(row.id)}</td><td>{date(row.date)}</td><td>{row.platform}</td><td>{row.status==="packed"?"Paketlendi":"Bekliyor"}</td><td>{row.days}</td><td>{money(row.expected)}</td></tr>)}</tbody></table></div></details>}
      {!!report.lateReceipts.length&&<details><summary>7 gün ve üzeri sonra tahsilatı kaydedilenler ({report.lateReceipts.length})</summary><div className="table-wrap"><table><thead><tr><th>Satış</th><th>Satış tarihi</th><th>Tahsilat tarihi</th><th>Gün</th><th>Tutar</th></tr></thead><tbody>{report.lateReceipts.map(row=><tr key={row.id}><td>{orderId(row.id)}</td><td>{date(row.date)}</td><td>{date(row.receiptDate)}</td><td>{row.days}</td><td>{money(row.amount)}</td></tr>)}</tbody></table></div></details>}
      {!!report.missingReferences.length&&<details><summary>Referansı eksik satış ({report.missingReferences.length})</summary><div className="table-wrap"><table><thead><tr><th>Satış</th><th>Tarih</th><th>Platform</th></tr></thead><tbody>{report.missingReferences.map(row=><tr key={row.id}><td>{orderId(row.id)}</td><td>{date(row.date)}</td><td>{row.platform}</td></tr>)}</tbody></table></div></details>}
      {!!report.payerReviews.length&&<details><summary>Tahsilat/ödeme açıklamasını kontrol et ({report.payerReviews.length})</summary><div className="table-wrap"><table><thead><tr><th>Satış</th><th>Kontrol nedeni</th></tr></thead><tbody>{report.payerReviews.map(row=><tr key={row.id}><td>{orderId(row.id)}</td><td>{row.reasons.join("; ")}</td></tr>)}</tbody></table></div><p className="subtle">Eski tutarlar yalnızca inceleme için listelenir; bilinmeyen bir kişiye ödeme atanmaz.</p></details>}
      {(report.cashReceiptMismatch.length>0||report.orphanReceiptCash.length>0)&&<p>Satış tahsilatı ile kasa kaydı uyuşmayan satışlar: {report.cashReceiptMismatch.map(id=>"#"+id).join(", ")||"yok"}; satışla eşleşmeyen kasa girişi: {report.orphanReceiptCash.map(id=>"#"+id).join(", ")||"yok"}.</p>}
      {!report.pending.length&&!report.lateReceipts.length&&!report.missingReferences.length&&!report.payerReviews.length&&!report.cashReceiptMismatch.length&&!report.orphanReceiptCash.length&&<p className="subtle">Bu raporda gösterilecek inceleme kaydı bulunmadı.</p>}
    </section>
    <section className="panel stack"><h2>Bugünkü stok sermayesi</h2><p>{report.currentStock.units} satılabilir ürün: <strong>{money(report.currentStock.cost)}</strong> · Kalan fiyatlı ambalaj: <strong>{money(report.currentStock.packagingCapital)}</strong>.</p>{report.currentStock.unmatched>0&&<p>Stok kayıt farkı: {report.currentStock.unmatched} adet, maliyet yalnız bilinen partilerden.</p>}<p className="subtle">Bu kutu bugünkü kalan stoktur; hafta sonundaki geçmiş stok görüntüsünü göstermez. Fiyatı kayıtsız ambalaj sermayeye dahil edilmez.</p></section>
    <section className="panel stack"><h2>Kapanış kontrol listesi · {checked.filter(Boolean).length}/{checklist.length}</h2><div className="form stack">{checklist.map((label,i)=><label className="check" key={label}><input type="checkbox" checked={checked[i]} onChange={e=>{const next=[...checked];next[i]=e.target.checked;setChecks(prev=>({...prev,[period.start]:next}));}}/> {label}</label>)}</div><p className="subtle">İşaretleri yalnız bu ekran oturumunda hatırlatır. Veri değiştirmez, resmi mutabakat veya onay sayılmaz.</p></section>
  </>;
}