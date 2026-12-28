"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, CalendarDays, CheckCircle2, Search, Wallet } from "lucide-react";

export type CollectionOrder = {
  id: number;
  platform: "Dolap" | "Gardrops";
  reference: string | null;
  date: string;
  status: "pending" | "packed" | "cancelled" | "returned";
  sellerId?: number | null;
  personalSellerId?: number | null;
  receiptDate: string | null;
  receiptAmount: number | null;
  recipientId: number | null;
  expectedReceipt: number | null;
  netAfterShipping?: number | null;
  shippingPayerId?: number | null;
  refunds?: { amount: number }[];
  packagingSelection?: { materialId: number; quantity: number }[];
  packagingPackedDate?: string | null;
  lines: { productId: number; productName: string; quantity: number }[];
};
type CollectionData<T extends CollectionOrder> = {
  orders: T[];
  users: { id: number; name: string }[];
  partnerTransfers?: { allocations?: { orderId: number; amount: number }[] }[];
};
type ListFilter = "waiting" | "packed-waiting" | "pending-forecast" | "aged" | "collected" | "difference" | "review" | "closed" | "all";
const platforms = ["Dolap", "Gardrops"] as const;
const labels = { pending: "Paketlenecek", packed: "Paketlendi", cancelled: "İptal edildi", returned: "İade edildi" };
const formatter = new Intl.NumberFormat("tr-TR", { style: "currency", currency: "TRY" });
const money = (v: number | null) => v == null ? "—" : formatter.format(v / 100);
const normalized = (s: string) => s.trim().toLocaleLowerCase("tr-TR").normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ı", "i");
const validMoney = (v: number | null | undefined): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const today = () => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  return ["year", "month", "day"].map(key => parts.find(part => part.type === key)?.value).join("-");
};
const dayNumber = (day: string) => Date.parse(day + "T00:00:00Z") / 86400000;
const dateLabel = (day: string | null) => day && Number.isFinite(dayNumber(day))
  ? new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(day + "T00:00:00Z")) : "—";
const isActive = (order: CollectionOrder) => order.status === "pending" || order.status === "packed";
function productSignature(order: CollectionOrder) {
  const grouped = new Map<number, number>();
  for (const line of order.lines) grouped.set(line.productId, (grouped.get(line.productId) ?? 0) + line.quantity);
  return [...grouped.entries()].sort((a, b) => a[0] - b[0]).map(([id, qty]) => id + ":" + qty).join(",");
}
function sumKnown(values: (number | null)[]) {
  return values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
}
export function CollectionsCenter<T extends CollectionOrder>({ data, onOpenOrder, onReceipt }: {
  data: CollectionData<T>;
  onOpenOrder: (order: T) => void;
  onReceipt: (order: T) => void;
}) {
  const [filter, setFilter] = useState<ListFilter>("waiting");
  const [platform, setPlatform] = useState<"all" | typeof platforms[number]>("all");
  const [seller, setSeller] = useState("all");
  const [recipient, setRecipient] = useState("all");
  const [query, setQuery] = useState("");
  const [thresholdInput, setThresholdInput] = useState("14");
  const threshold = /^[1-9]\d*$/.test(thresholdInput) && Number(thresholdInput) <= 3650 ? Number(thresholdInput) : 14;
  const currentDay = today();

  const rows = useMemo(() => {
    const candidates = new Map<string, number[]>();
    // Same non-empty platform reference, or same-day reference-free product/quantity
    // signature, is a review clue only. Different real orders may share a pattern.
    for (const order of data.orders) {
      const reference = normalized(order.reference ?? "");
      const items = productSignature(order);
      const key = reference ? order.platform + ":ref:" + reference : items ? order.platform + ":day:" + order.date + ":" + items : "";
      if (key) candidates.set(key, [...(candidates.get(key) ?? []), order.id]);
    }
    const duplicates = new Map<number, number[]>();
    for (const ids of candidates.values()) if (ids.length > 1) for (const id of ids) duplicates.set(id, ids.filter(other => other !== id));
    const protectedIds = new Set((data.partnerTransfers ?? []).flatMap(transfer => transfer.allocations?.map(link => link.orderId) ?? []));
    const names = new Map(data.users.map(user => [user.id, user.name]));
    return data.orders.map(order => {
      const rawExpected = validMoney(order.expectedReceipt) ? order.expectedReceipt : null;
      const actual = validMoney(order.receiptAmount) && order.receiptDate ? order.receiptAmount : null;
      const expected = rawExpected != null && rawExpected > 0 ? rawExpected : null;
      const refund = sumKnown((order.refunds ?? []).map(item => validMoney(item.amount) ? item.amount : null));
      const active = isActive(order);
      const closed = !active;
      const partiallyRecorded = (order.receiptAmount != null || order.receiptDate != null) && actual == null;
      const waiting = active && order.receiptAmount == null && order.receiptDate == null;
      const age = Math.max(0, dayNumber(currentDay) - dayNumber(order.date));
      const futureDate = !Number.isFinite(age) || dayNumber(order.date) > dayNumber(currentDay);
      const sellerId = order.sellerId ?? order.personalSellerId ?? null;
      const referenceMissing = !(order.reference ?? "").trim();
      const duplicateIds = duplicates.get(order.id) ?? [];
      const difference = active && actual != null && expected != null ? actual - expected : null;
      const review = referenceMissing || duplicateIds.length > 0 || partiallyRecorded || (active && expected == null)
        || (actual != null && order.recipientId == null) || futureDate || (actual != null && actual < refund)
        || (closed && actual != null && !order.refunds?.length);
      return {
        order, expected, rawExpected, actual, refund, netActual: actual == null ? null : actual - refund,
        active, closed, waiting, age: futureDate ? null : age, sellerId,
        seller: sellerId == null ? "Belirtilmemiş" : names.get(sellerId) ?? "#" + sellerId,
        recipient: order.recipientId == null ? "Belirtilmemiş" : names.get(order.recipientId) ?? "#" + order.recipientId,
        referenceMissing, duplicateIds, difference, review, partiallyRecorded, futureDate,
        protected: protectedIds.has(order.id),
      };
    });
  }, [data.orders, data.users, data.partnerTransfers, currentDay]);

  const waiting = rows.filter(row => row.waiting);
  const packedWaiting = waiting.filter(row => row.order.status === "packed");
  const pendingWaiting = waiting.filter(row => row.order.status === "pending");
  const older = packedWaiting.filter(row => row.age != null && row.age >= threshold);
  const pendingOlder = pendingWaiting.filter(row => row.age != null && row.age >= threshold);
  const comparable = rows.filter(row => row.difference != null);
  const recorded = rows.filter(row => row.actual != null);
  const reviewCount = rows.filter(row => row.review).length;
  const missingExpected = waiting.filter(row => row.expected == null).length;
  const missingCollectedExpected = recorded.filter(row => row.active && row.expected == null).length;
  const receiptDifference = sumKnown(comparable.map(row => row.difference));
  const knownPacked = sumKnown(packedWaiting.map(row => row.expected));
  const knownPending = sumKnown(pendingWaiting.map(row => row.expected));
  const knownOlder = sumKnown(older.map(row => row.expected));
  const totalRecorded = sumKnown(recorded.map(row => row.actual));
  const closedRecorded = rows.filter(row => row.closed && row.actual != null);
  const visible = rows.filter(row => {
    const matchesFilter = filter === "all" || filter === "waiting" && row.waiting
      || filter === "packed-waiting" && row.waiting && row.order.status === "packed"
      || filter === "pending-forecast" && row.waiting && row.order.status === "pending"
      || filter === "aged" && row.waiting && row.order.status === "packed" && row.age != null && row.age >= threshold
      || filter === "collected" && row.actual != null
      || filter === "difference" && row.difference != null && row.difference !== 0
      || filter === "review" && row.review || filter === "closed" && row.closed;
    if (!matchesFilter || platform !== "all" && row.order.platform !== platform) return false;
    if (seller !== "all" && String(row.sellerId ?? "unknown") !== seller) return false;
    if (recipient !== "all" && String(row.order.recipientId ?? "unknown") !== recipient) return false;
    const searchText = normalized([row.order.id, "#" + row.order.id, row.order.reference ?? "", row.order.platform, row.seller, row.recipient,
      row.order.lines.map(line => line.productName).join(" ")].join(" "));
    return !query.trim() || searchText.includes(normalized(query));
  }).sort((a, b) => {
    if (a.waiting !== b.waiting) return a.waiting ? -1 : 1;
    if (a.waiting && b.waiting) return (b.age ?? -1) - (a.age ?? -1) || a.order.id - b.order.id;
    return (b.order.receiptDate ?? b.order.date).localeCompare(a.order.receiptDate ?? a.order.date) || b.order.id - a.order.id;
  });

  const filters: { key: ListFilter; text: string; count: number }[] = [
    { key: "waiting", text: "Tüm açık kayıtlar", count: waiting.length },
    { key: "packed-waiting", text: "Paketlenmiş bekleyen", count: packedWaiting.length },
    { key: "pending-forecast", text: "Paketlenecek tahmin", count: pendingWaiting.length },
    { key: "aged", text: threshold + "+ gündür bekleyen", count: older.length },
    { key: "collected", text: "Tahsil edilen", count: recorded.length },
    { key: "difference", text: "Tutar farkı", count: comparable.filter(row => row.difference !== 0).length },
    { key: "review", text: "İncelenecek", count: reviewCount },
    { key: "closed", text: "İptal / iade", count: rows.filter(row => row.closed).length },
    { key: "all", text: "Tüm satışlar", count: rows.length },
  ];

  const tags = (row: typeof rows[number]) => [
    row.referenceMissing ? "Referans boş" : "",
    row.duplicateIds.length ? "Olası mükerrer: " + row.duplicateIds.map(id => "#" + id).join(", ") : "",
    row.partiallyRecorded ? "Tahsilat kaydı eksik" : "",
    row.active && row.expected == null ? row.rawExpected === 0 ? "Beklenen sıfır; doğrula" : "Beklenen tutar belirsiz" : "",
    row.actual != null && row.order.recipientId == null ? "Tahsilatı alan belirsiz" : "",
    row.futureDate ? "Satış tarihini doğrula" : "",
    row.actual != null && row.actual < row.refund ? "İade, kayıtlı tahsilatı aşıyor" : "",
    row.closed && row.actual != null && !row.order.refunds?.length ? "Kapalı eski kaydın tahsilatını kontrol et" : "",
  ].filter(Boolean);

  return <>
    <header className="section-header"><div><h1>Tahsilat Kontrol Merkezi</h1><p>Satış kayıtlarındaki beklenen ödemeyi, kaydedilen tahsilatları ve aranızda kontrol edilmesi gereken farkları tek yerde gör.</p></div></header>
    <div className="collection-metrics">
      <button className="metric collection-card-button" type="button" onClick={() => setFilter("packed-waiting")}>
        <span className="collection-card-title"><Wallet className="icon" aria-hidden="true"/><span>Paketlenmiş, tahsilat bekleyen</span></span><strong className="metric-value">{money(knownPacked)}</strong><small className="subtle">{packedWaiting.length} satış · {packedWaiting.filter(row=>row.expected==null).length} belirsiz</small>
      </button>
      <button className="metric collection-card-button" type="button" onClick={() => setFilter("pending-forecast")}>
        <span className="collection-card-title"><Wallet className="icon" aria-hidden="true"/><span>Henüz paketlenecek satış tahmini</span></span><strong className="metric-value">{money(knownPending)}</strong><small className="subtle">{pendingWaiting.length} satış · {pendingOlder.length} kayıt {threshold}+ günlük · henüz tahsilat beklentisi değil</small>
      </button>
      <button className="metric collection-card-button" type="button" onClick={() => setFilter("aged")}>
        <span className="collection-card-title"><CalendarDays className="icon" aria-hidden="true"/><span>{threshold}+ gündür paketlenmiş bekleyen</span></span><strong className="metric-value">{money(knownOlder)}</strong><small className="subtle">{older.length} satış · satış tarihinden beri</small>
      </button>
      <button className="metric collection-card-button" type="button" onClick={() => setFilter("collected")}>
        <span className="collection-card-title"><CheckCircle2 className="icon" aria-hidden="true"/><span>Kayıtlı tahsilat</span></span><strong className="metric-value">{money(totalRecorded)}</strong><small className="subtle">{recorded.length} kayıt · iadeler öncesi</small>
      </button>
      <button className="metric collection-card-button" type="button" onClick={() => setFilter("difference")}>
        <span className="collection-card-title"><AlertTriangle className="icon" aria-hidden="true"/><span>Beklenen / gelen farkı</span></span><strong className={"metric-value"+(receiptDifference<0?" danger":"")}>{money(receiptDifference)}</strong><small className="subtle">{comparable.length} karşılaştırılabilir kayıt</small>
      </button>
    </div>
    <section className="panel stack">
      <div className="inline"><h2>Platform özeti</h2><small className="subtle">Tüm kayıtlar · aşağıdaki filtrelerden bağımsız</small></div>
      <div className="table-wrap"><table><thead><tr><th>Platform</th><th>Paketlenmiş bekleyen</th><th>Paketlenecek tahmin</th><th>Eski paketlenmiş açık kayıtlar</th><th>Kayıtlı tahsilat</th><th>Kayıtlı iade</th><th>Aktif satış farkı</th></tr></thead><tbody>
      {platforms.map(p=>{
        const list=rows.filter(row=>row.order.platform===p), pending=list.filter(row=>row.waiting);
        const packed=pending.filter(row=>row.order.status==="packed"), unpacked=pending.filter(row=>row.order.status==="pending");
        const aged=packed.filter(row=>row.age!=null&&row.age>=threshold);
        const received=list.filter(row=>row.actual!=null), compare=list.filter(row=>row.difference!=null);
        const refunds=sumKnown(list.map(row=>row.refund));
        return <tr key={p}><th scope="row">{p}</th>
          <td><strong>{money(sumKnown(packed.map(row=>row.expected)))}</strong><br/><small>{packed.length} satış · {packed.filter(row=>row.expected==null).length} belirsiz</small></td>
          <td><strong>{money(sumKnown(unpacked.map(row=>row.expected)))}</strong><br/><small>{unpacked.length} satış · {unpacked.filter(row=>row.expected==null).length} belirsiz</small></td>
          <td><strong>{money(sumKnown(aged.map(row=>row.expected)))}</strong><br/><small>{aged.length} satış</small></td>
          <td><strong>{money(sumKnown(received.map(row=>row.actual)))}</strong><br/><small>{received.length} kayıt</small></td>
          <td>{money(refunds)}</td><td>{money(sumKnown(compare.map(row=>row.difference)))}</td></tr>;
      })}</tbody></table></div>
      <p className="subtle">Paketlenmiş, tahsilat bekleyen ile henüz paketlenmemiş satış tahmini ayrıdır. Toplamlarına yalnız pozitif, kayıtlı tahminler dahil; eski açık tahsilat toplamı yalnız paketlenmiş satışların tarihinden geçen süreyi gösterir. Paketlenmemiş eski kayıtlar ayrı tahmin sütunundadır. Tahsilat toplamı girilmiş banka/hesap kayıtlarını gösterir; iade ayrı. Fark yalnız aktif, tahsil edilmiş satışların beklenen ve gelen tutarını karşılaştırır. Fark, yeni bir borç kaydı yaratmaz.</p>
      {(missingExpected>0||missingCollectedExpected>0) && <p className="listing-note">Beklenen tutarı doğrulanması gereken {missingExpected} açık ve {missingCollectedExpected} tahsil edilmiş aktif satış var. Eksikleri sıfır saymadık.</p>}
      {!!closedRecorded.length && <p className="subtle">{closedRecorded.length} iptal/iade durumundaki satış için de tahsilat kaydı var ({money(sumKnown(closedRecorded.map(row=>row.actual)))}). Bunları açık ödeme farkına dahil etmedik; kapalı kayıtlar bölümünden kontrol et.</p>}
    </section>
    <section className="panel stack">
      <div className="inline"><h2>Satışları kontrol et</h2><span className="pill">{visible.length} sonuç</span></div>
      <div className="collection-filters" aria-label="Tahsilat durumları">
        {filters.map(item=><button type="button" key={item.key} className={filter===item.key?"primary":undefined}
          aria-pressed={filter===item.key} onClick={()=>setFilter(item.key)}>{item.text} <span className="pill">{item.count}</span></button>)}
      </div>
      <div className="form">
        <label>Satış, referans, ürün veya kişi ara<div className="collection-search"><Search className="icon" aria-hidden="true"/><input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Örn. #81, Dolap, Fırat"/></div></label>
        <div className="collection-filter-fields">
          <label>Platform<select value={platform} onChange={event=>setPlatform(event.target.value as typeof platform)}><option value="all">Tümü</option>{platforms.map(p=><option key={p}>{p}</option>)}</select></label>
          <label>Satıcı<select value={seller} onChange={event=>setSeller(event.target.value)}><option value="all">Tümü</option>{data.users.map(user=><option key={user.id} value={user.id}>{user.name}</option>)}<option value="unknown">Belirtilmemiş</option></select></label>
          <label>Parayı alan<select value={recipient} onChange={event=>setRecipient(event.target.value)}><option value="all">Tümü</option>{data.users.map(user=><option key={user.id} value={user.id}>{user.name}</option>)}<option value="unknown">Belirtilmemiş</option></select></label>
          <label>Eski bekleyen eşiği (gün)<input type="number" min={1} max={3650} value={thresholdInput} onChange={event=>setThresholdInput(event.target.value)}/></label>
        </div>
        <p className="subtle">Bekleme satış tarihinden ölçülür. {threshold} günlük eşik kişisel kontrol ölçütüdür; Dolap veya Gardrops'un ödeme vadesi ya da gecikme garantisi değildir. Herhangi bir platforma bağlı canlı takip yapılmıyor.</p>
      </div>
      {visible.length ? <div className="collection-order-list">
        {visible.map(row=>{
          const flags=tags(row), order=row.order;
          const stale=row.waiting&&row.age!=null&&row.age>=threshold;
          return <article className={"collection-order"+(stale?" collection-old":"")} key={order.id}>
            <div className="inline collection-order-head"><div><h3>{order.platform} · #{order.id}</h3><small className="subtle">{order.reference?.trim()||"Referans yok"}</small></div>
              <div className="collection-order-badges"><span className={"pill"+(row.waiting?" warning":row.actual!=null?" ok":"")}>{labels[order.status]}</span>{row.waiting&&row.age!=null&&<span className={"pill"+(stale?" warning":"")}>{row.age} gün</span>}</div></div>
            <p className="subtle">{dateLabel(order.date)} · {order.lines.map(line=>line.quantity+" × "+line.productName).join(", ")}</p>
            <dl className="collection-amounts">
              <div><dt>Satıştaki beklenen</dt><dd>{money(row.expected)}</dd>{row.expected!=null&&<small>{order.netAfterShipping!=null&&order.shippingPayerId==null?"Kayıtlı net tahmin":"Satışta kayıtlı tahmin"}</small>}</div>
              <div><dt>Kaydedilen tahsilat</dt><dd>{money(row.actual)}</dd><small>{row.actual!=null?dateLabel(order.receiptDate):row.waiting?"Tahsilat bekliyor":"—"}</small></div>
              <div><dt>Gelen − beklenen</dt><dd className={row.difference!=null&&row.difference<0?"danger":""}>{row.difference==null?"—":money(row.difference)}</dd></div>
            </dl>
            <div className="collection-people"><span>Satıcı: <strong>{row.seller}</strong></span><span>Parayı alan: <strong>{row.recipient}</strong></span></div>
            {!!row.refund&&<p className="subtle">Kayıtlı iade: {money(row.refund)} · İadeden sonra kalan tahsilat: {money(row.netActual)}</p>}
            {!!flags.length&&<div className="collection-flags">{flags.map(flag=><span key={flag} className="pill warning">{flag}</span>)}</div>}
            <div className="actions">
              <button type="button" onClick={()=>onOpenOrder(order)}>Satış detayını aç</button>
              {row.waiting&&!row.protected&&order.status==="packed"&&(order.packagingSelection===undefined||order.packagingPackedDate)&&<button className="primary" type="button" onClick={()=>onReceipt(order)}>Tahsilatı kaydet</button>}
              {row.waiting&&order.status==="pending"&&<span className="subtle">Paketleme bekliyor; önce siparişi kontrol et.</span>}
              {row.waiting&&order.status==="packed"&&order.packagingSelection!==undefined&&!order.packagingPackedDate&&<span className="subtle">Ambalaj maliyeti kesinleşmeli.</span>}
            </div>
          </article>;
        })}
      </div>:<p className="subtle">Bu filtreye uyan satış bulunamadı.</p>}
    </section>
    <p className="subtle collection-disclaimer">Olası mükerrerler aynı platform referansı veya referans yoksa aynı gün/ürün/adet örüntüsüyle işaretlenir. Bu bir kontrol uyarısıdır; ayrı gerçek siparişler olabilir. Hiçbir kayıt otomatik silinmez veya değiştirilmez.</p>
  </>;
}
