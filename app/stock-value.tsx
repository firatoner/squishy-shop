"use client";

import { useState } from "react";
import { Boxes, Wallet, Coins } from "lucide-react";
import { calculateStockValue, historicalStockRates, stockPlatforms, type StockValueData } from "@/lib/shop-stock-value";
const moneyFormatter = new Intl.NumberFormat("tr-TR", { style: "currency", currency: "TRY" });
const money = (n: number | null) => n == null ? "—" : moneyFormatter.format(n / 100);
function decimal(s: string, max: number) {
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(s.trim())) return null;
  const n = Number(s.replace(",", "."));
  return n <= max ? n : null;
}
export function StockValuePage({ data }: { data: StockValueData }) {
  const history = historicalStockRates(data);
  const [dolap, setDolap] = useState(history.Dolap.rate?.toString() ?? "");
  const [gardrops, setGardrops] = useState(history.Gardrops.rate?.toString() ?? "");
  const [packing, setPacking] = useState((data.settings.defaultPacking / 100).toFixed(2));
  const packingValue = decimal(packing, 1000000);
  const stock = calculateStockValue(data, { Dolap: decimal(dolap, 100), Gardrops: decimal(gardrops, 100), packing: packingValue == null ? null : Math.round(packingValue * 100) });
  return <>
    <header className="section-header"><div><h1>Stok Değeri</h1><p>Eldeki ürünlerin alış maliyeti ve liste fiyatları üzerinden satış potansiyeli.</p></div></header>
    <div className="metrics">
      <div className="metric"><Boxes className="icon" size={22}/><div>Satılabilir stok (partiler)</div><strong className="metric-value">{stock.units} adet</strong><span className="subtle">{stock.rows.length} ürün çeşidi</span></div>
      <div className="metric"><Wallet className="icon" size={22}/><div>Stok alış maliyeti</div><strong className="metric-value">{money(stock.cost)}</strong><span className="subtle">Kalan ürünlere bağlı sermaye</span></div>
      <div className="metric"><Coins className="icon" size={22}/><div>Ödenen maliyet payı</div><strong className="metric-value">{money(stock.recordedPaid)}</strong><span className="subtle">Ödeme kayıtlarına göre</span></div>
    </div>
    {stock.unmatched > 0 && <p className="panel">Uyarı: Ürün stok sayıları ile alış parti miktarları arasında {stock.unmatched} adet fark var. Değerler yalnız kayıtlı kalan partilerden hesaplandı.</p>}
    <div className="panel stack">
      <h2>Satış tahmini</h2>
      <p className="subtle">Aynı stoğun tamamı iki alternatif platformda ayrı ayrı satılmış gibi hesaplanır; sonuçlar toplanmaz. Liste fiyatı, tek ürünlü sipariş ve aşağıdaki kesinti varsayımları kullanılır. İndirim, iade, vergi ve diğer genel giderler dahil değildir. Gerçek tahsilat garantisi değildir.</p>
      <div className="form-row">
        <label>Dolap kesinti ve kargo (%)<input inputMode="decimal" value={dolap} onChange={e => setDolap(e.target.value)} placeholder="Örn. 15"/><small className="subtle">{history.Dolap.rate == null ? "Geçmiş tahsilat verisi yok." : "Geçmiş " + history.Dolap.count + " tahsilattan ağırlıklı %" + history.Dolap.rate + " öneri."}</small></label>
        <label>Gardrops kesinti ve kargo (%)<input inputMode="decimal" value={gardrops} onChange={e => setGardrops(e.target.value)} placeholder="Örn. 5"/><small className="subtle">{history.Gardrops.rate == null ? "Geçmiş tahsilat verisi yok." : "Geçmiş " + history.Gardrops.count + " tahsilattan ağırlıklı %" + history.Gardrops.rate + " öneri."}</small></label>
      </div>
      <label>Ürün başına paketleme (₺)<input inputMode="decimal" value={packing} onChange={e => setPacking(e.target.value)}/><small className="subtle">Başlangıç değeri mevcut varsayılan paketleme gideridir.</small></label>
      <div className="table-wrap"><table><thead><tr><th>Tahmin kalemi</th>{stockPlatforms.map(p => <th key={p}>{p}</th>)}</tr></thead><tbody>
        <tr><td>Liste fiyatıyla brüt</td>{stockPlatforms.map(p => <td key={p}><strong>{money(stock.projections[p].gross)}</strong></td>)}</tr>
        <tr><td>Fiyatı olan adet</td>{stockPlatforms.map(p => <td key={p}>{stock.projections[p].pricedUnits}{stock.projections[p].missingUnits > 0 && <small className="subtle"> · {stock.projections[p].missingUnits} fiyat eksik</small>}</td>)}</tr>
        <tr><td>Tahmini kesinti ve kargo</td>{stockPlatforms.map(p => <td key={p}>{money(stock.projections[p].deductions)}</td>)}</tr>
        <tr><td>Tahmini tahsilat (paketleme öncesi)</td>{stockPlatforms.map(p => <td key={p}>{money(stock.projections[p].receipt)}</td>)}</tr>
        <tr><td>Paketleme</td>{stockPlatforms.map(p => <td key={p}>{money(stock.projections[p].packing)}</td>)}</tr>
        <tr><td>Gider sonrası tahmini net tutar</td>{stockPlatforms.map(p => <td key={p}><strong>{money(stock.projections[p].net)}</strong></td>)}</tr>
        <tr><td>Fiyatlı stoğun alış maliyeti</td>{stockPlatforms.map(p => <td key={p}>{money(stock.projections[p].pricedCost)}</td>)}</tr>
        <tr><td>Tahmini kâr</td>{stockPlatforms.map(p => <td key={p}><strong>{money(stock.projections[p].profit)}</strong></td>)}</tr>
      </tbody></table></div>
      <p className="subtle">Oranlar geçmiş gerçek tahsilat farklarından gelir; geçmiş indirimleri de içerebilir ve güncel platform tarifesi değildir. Varsayımları düzenleyebilirsin. Geçersiz veya eksik değerlerde tahmin gösterilmez (—).</p>
    </div>
    <div className="panel stack"><h2>Stok sahipliği ve ödeme ayrımı</h2>
      <p className="subtle">Mal sahibi ile alış bedelini ödeyen aynı olmak zorunda değildir. Eski %50 kayıtları ayrıca gösterilir. Ödemeler alış toplamına göre kalan stok maliyetine oransal dağıtılmıştır; ortaklar hesabını değiştirmez.</p>
      <div className="form-row">
        <div className="table-wrap"><table><thead><tr><th>Mal sahibi</th><th>Adet</th><th>Maliyet</th></tr></thead><tbody>{stock.owners.map(o => <tr key={o.name}><td>{o.name}</td><td>{o.units}</td><td>{money(o.cost)}</td></tr>)}</tbody></table></div>
        <div className="table-wrap"><table><thead><tr><th>Alışı ödeyen</th><th>Kalan maliyet payı</th></tr></thead><tbody>{stock.payers.map(p => <tr key={p.name}><td>{p.name}</td><td>{money(p.amount)}</td></tr>)}</tbody></table></div>
      </div>
    </div>
    <div className="panel stack"><h2>Ürün bazında değer</h2><div className="table-wrap"><table><thead><tr><th>Ürün</th><th>Adet</th><th>Mal sahibi</th><th>Alış maliyeti</th><th>Dolap brüt</th><th>Gardrops brüt</th></tr></thead><tbody>{stock.rows.map(row => <tr key={row.id}><td>{row.name}</td><td>{row.units}</td><td>{row.ownerNames.join(", ")}</td><td>{money(row.cost)}</td><td>{money(row.Dolap ? row.Dolap * row.units : null)}</td><td>{money(row.Gardrops ? row.Gardrops * row.units : null)}</td></tr>)}</tbody></table>{stock.rows.length === 0 && <p className="subtle">Kalan stok bulunmuyor.</p>}</div></div>
  </>;
}
