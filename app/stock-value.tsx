"use client";

import { useState } from "react";
import { Boxes, Wallet, Coins } from "lucide-react";
import { estimateSellerPackagingDefaults } from "@/lib/shop-packaging";
import { calculateStockValue, stockReceiptHistory, stockPlatforms, type StockValueData } from "@/lib/shop-stock-value";
const moneyFormatter = new Intl.NumberFormat("tr-TR", { style: "currency", currency: "TRY" });
const money = (n: number | null) => n == null ? "—" : moneyFormatter.format(n / 100);
const percent = (n:number|null) => n == null ? "—" : new Intl.NumberFormat("tr-TR",{maximumFractionDigits:2}).format(n)+"%";
function decimal(s: string, max: number) {
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(s.trim())) return null;
  const n = Number(s.replace(",", "."));
  return n <= max ? n : null;
}
// Blank means automatic; a nonblank invalid number must not silently switch to automatic.
const override=(s:string)=>s.trim()===""?null:decimal(s,100)??Number.NaN;
const sourceLabel=(source:"product"|"platform"|"manual"|"unknown")=>source==="product"?"Ürün geçmişi":source==="platform"?"Platform ortalaması":source==="manual"?"Elle girilen":"Veri yok";
export function StockValuePage({ data }: { data: StockValueData }) {
  const history = stockReceiptHistory(data).platform;
  const [dolap, setDolap] = useState("");
  const [gardrops, setGardrops] = useState("");
  const [dolapShipping,setDolapShipping]=useState("");
  const [gardropsShipping,setGardropsShipping]=useState("");
  const [packing, setPacking] = useState("");
  const [productId,setProductId]=useState<number|null>(null);
  const manualPacking=packing.trim()!=="";
  const members=[...data.users].sort((a,b)=>a.id-b.id);
  const materials=data.packagingMaterials??[];
  const purchases=data.packagingPurchases??[];
  const fallback=data.settings.defaultPacking;
  const ownerRecipes=estimateSellerPackagingDefaults(materials,purchases,members,fallback);
  const packingValue=decimal(packing,1000000);
  const packingOverride=packingValue==null?null:Math.round(packingValue*100);
  const packingByOwner=manualPacking?undefined:Object.fromEntries(ownerRecipes.map(recipe=>[recipe.id,recipe.cost]));
  const packingCommon=manualPacking?undefined:(ownerRecipes[1]?.cost??fallback);
  const stock = calculateStockValue(data, {
    Dolap:override(dolap), Gardrops:override(gardrops),
    shipping:{Dolap:override(dolapShipping),Gardrops:override(gardropsShipping)},
    packing: manualPacking?packingOverride:fallback, packingByOwner, packingCommon
  });
  const selected=stock.rows.find(row=>row.id===productId)??stock.rows[0];
  return <>
    <header className="section-header"><div><h1>Stok Değeri</h1><p>Eldeki ürünler, gerçek satış geçmişi ve tahmini kazanç.</p></div></header>
    <div className="metrics">
      <div className="metric"><Boxes className="icon" size={22}/><div>Satılabilir stok (partiler)</div><strong className="metric-value">{stock.units} adet</strong><span className="subtle">{stock.rows.length} ürün çeşidi</span></div>
      <div className="metric"><Wallet className="icon" size={22}/><div>Stok alış maliyeti</div><strong className="metric-value">{money(stock.cost)}</strong><span className="subtle">Kalan ürünlere bağlı sermaye</span></div>
      <div className="metric"><Coins className="icon" size={22}/><div>Ödenen maliyet payı</div><strong className="metric-value">{money(stock.recordedPaid)}</strong><span className="subtle">Ödeme kayıtlarına göre</span></div>
    </div>
    {stock.unmatched > 0 && <p className="panel">Uyarı: Ürün stok sayıları ile alış parti miktarları arasında {stock.unmatched} adet fark var. Değerler yalnız kayıtlı kalan partilerden hesaplandı.</p>}
    <div className="panel stack">
      <h2>Stok satılırsa toplam ne kalır?</h2>
      <p className="subtle">Dolap ve Gardrops aynı stoğun iki alternatif satış senaryosu; birbirine eklenmez. Tahmin, mevcut liste fiyatları ve gerçek tahsilat geçmişine dayanır.</p>
      <div className="table-wrap"><table><thead><tr><th>Mağaza toplamı</th>{stockPlatforms.map(p=><th key={p}>{p}</th>)}</tr></thead><tbody>
        <tr><td>Hesaba yatacak tahmini tutar</td>{stockPlatforms.map(p=><td key={p}><strong>{money(stock.projections[p].receipt)}</strong></td>)}</tr>
        <tr><td>Kargo ve paketleme sonrası net</td>{stockPlatforms.map(p=><td key={p}><strong>{money(stock.projections[p].net)}</strong></td>)}</tr>
        <tr><td>Stok alış bedeli düşüldükten sonra kâr</td>{stockPlatforms.map(p=><td key={p}><strong>{money(stock.projections[p].profit)}</strong></td>)}</tr>
        <tr><td>Hesaplanabilen stok</td>{stockPlatforms.map(p=><td key={p}>{stock.partnerScenarios[p].estimatedUnits}/{stock.units} adet</td>)}</tr>
      </tbody></table></div>
    </div>
    <div className="panel stack">
      <h2>Ortaklara kalan tahmini tutar</h2>
      <p className="subtle">Kişisel malı sahibi kendisi satıyor varsayılır; ortak malın kârı kayıtlı oranla bölünür. Stok alış bedeli her zaman ödeyen kişiye döner. Bu tutarlar satış sonrası giderler düşüldükten sonra sermaye iadesi + kârdır; gerçek banka tahsilatı değildir; mevcut ortak borçları ve alacakları dahil edilmez.</p>
      <div className="form-row">
        {stockPlatforms.map(platform=>{
          const scenario=stock.partnerScenarios[platform];
          return <div className="panel stack" key={platform}>
            <h3>{platform}</h3>
            {scenario.unestimatedUnits>0&&<p className="subtle">{scenario.estimatedUnits} adet hesaplandı, {scenario.unestimatedUnits} adet tahmin dışında. Aşağıdakiler kısmi toplamdır.</p>}
            {scenario.partners.map(person=><div key={person.id} className="metric">
              <span>{person.name} · tahmini eline geçecek</span>
              <strong className="metric-value">{money(scenario.estimatedUnits?person.combined.total:null)}</strong>
              <small className="subtle">Sermaye: {money(scenario.estimatedUnits?person.combined.capital:null)} · Kâr: {money(scenario.estimatedUnits?person.combined.profit:null)}</small>
              <div className="table-wrap"><table><thead><tr><th>Kaynak</th><th>Sermaye</th><th>Kâr</th><th>Toplam</th></tr></thead><tbody>
                {(["personal","common","unknown"] as const).map(key=><tr key={key}><td>{key==="personal"?"Kişisel mallar":key==="common"?"Ortak mallar":"Sahibi belirsiz mallar"}</td><td>{money(scenario.estimatedUnits?person[key].capital:null)}</td><td>{money(scenario.estimatedUnits?person[key].profit:null)}</td><td>{money(scenario.estimatedUnits?person[key].total:null)}</td></tr>)}
              </tbody></table></div>
            </div>)}
            <div className="table-wrap"><table><thead><tr><th>Mağaza mutabakatı</th><th>Tutar</th></tr></thead><tbody>
              <tr><td>Ortaklara atanan toplam</td><td>{money(scenario.estimatedUnits?scenario.assignedNet:null)}</td></tr>
              <tr><td>Atanamayan sermaye</td><td>{money(scenario.estimatedUnits?scenario.unassigned.combined.capital:null)}</td></tr>
              <tr><td>Atanamayan kâr</td><td>{money(scenario.estimatedUnits?scenario.unassigned.combined.profit:null)}</td></tr>
              <tr><td>Gider sonrası hesaplanan mağaza neti</td><td><strong>{money(scenario.estimatedUnits?scenario.estimatedNet:null)}</strong></td></tr>
              <tr><td>Hesap farkı</td><td>{money(scenario.estimatedUnits?scenario.reconciliationDifference:null)}</td></tr>
            </tbody></table></div>
            <small className="subtle">{scenario.personalUnits} kişisel · {scenario.commonUnits} ortak · {scenario.unknownOwnerUnits} sahibi belirsiz adet. {scenario.legacySharedUnits>0&&scenario.legacySharedUnits+" adet eski %50 kaydı, iki ortağın alışı ödediği için yalnız bu tahminde ortak kabul edildi."}</small>
          </div>;
        })}
      </div>
      <p className="subtle">Atanamayan tutar, ödeme kaydı bulunmayan/ödenmemiş sermayeyi veya sahibi ve kâr paylaşımı doğrulanmayan malları gösterir. Sahibi belirsiz malların ödenmiş sermayesi ödeyene yazılabilir, ancak kârı otomatik bölünmez. Zarar varsa ilgili kâr payını azaltır.</p>
    </div>

    <div className="panel stack">
      <h2 id="stock-detail-heading">Ürüne özel satış tahmini</h2>
      <p className="subtle">Tahsil edilmiş ve iadesiz satışlardan hesaplanır. Aynı platformda en az 2 uygun sipariş varsa ürüne ait oran, aksi halde o platformun genel oranı kullanılır. Birden fazla ürünlü siparişte tahsilat, anlaşılmış brüt ürün fiyatlarına göre oransal dağıtılır: tek ürünün kesin tahsilatı değildir.</p>
      {selected && <>
      <label>Ürün seç<select value={selected.id} onChange={e=>setProductId(Number(e.target.value))}>{[...stock.rows].sort((a,b)=>a.name.localeCompare(b.name,"tr")).map(row=><option key={row.id} value={row.id}>{row.name} · {row.units} adet</option>)}</select></label>
      <div className="metrics">
        <div className="metric"><span>Kalan adet</span><strong className="metric-value">{selected.units}</strong></div>
        <div className="metric"><span>Ortalama birim maliyet</span><strong className="metric-value">{money(Math.round(selected.cost/selected.units))}</strong></div>
        <div className="metric"><span>Toplam alış maliyeti</span><strong className="metric-value">{money(selected.cost)}</strong></div>
      </div>
      <div className="table-wrap"><table><thead><tr><th>Satış kalemi</th>{stockPlatforms.map(p=><th key={p}>{p}</th>)}</tr></thead><tbody>
        <tr><td>Güncel liste fiyatı / adet</td>{stockPlatforms.map(p=><td key={p}><strong>{money(selected.platforms[p].price)}</strong></td>)}</tr>
        <tr><td>Ürünün geçmiş satış örneği</td>{stockPlatforms.map(p=>{const h=selected.platforms[p].history;return <td key={p}>{h.count} sipariş · {h.units} adet{h.mixedCount>0&&<small className="subtle"> · {h.mixedCount} karma sepet</small>}</td>})}</tr>
        <tr><td>Geçmiş ortalama satış fiyatı / adet</td>{stockPlatforms.map(p=><td key={p}>{money(selected.platforms[p].history.averageGross)}</td>)}</tr>
        <tr><td>Geçmiş ortalama gerçek tahsilat / adet</td>{stockPlatforms.map(p=><td key={p}>{money(selected.platforms[p].history.averageReceipt)}</td>)}</tr>
        <tr><td>Üründe gözlenen tahsilat kesintisi</td>{stockPlatforms.map(p=><td key={p}>{percent(selected.platforms[p].history.deductionRate)}</td>)}</tr>
        <tr><td>Tahminde kullanılan kesinti oranı</td>{stockPlatforms.map(p=><td key={p}>{percent(selected.platforms[p].deduction.rate)}<br/><small className="subtle">{sourceLabel(selected.platforms[p].deduction.source)}</small></td>)}</tr>
        <tr><td>Tahmini hesaba yatan / adet</td>{stockPlatforms.map(p=><td key={p}><strong>{money(selected.platforms[p].unitReceipt)}</strong></td>)}</tr>
        <tr><td>Haricen ödenen kargo / adet</td>{stockPlatforms.map(p=><td key={p}>{money(selected.platforms[p].unitShipping)}<br/><small className="subtle">{sourceLabel(selected.platforms[p].shipping.source)}</small></td>)}</tr>
        <tr><td>Ortalama paketleme / adet</td>{stockPlatforms.map(p=><td key={p}>{money(selected.platforms[p].packing==null?null:Math.round(selected.platforms[p].packing!/selected.units))}</td>)}</tr>
        <tr><td>Tahmini net kâr / adet</td>{stockPlatforms.map(p=><td key={p}><strong>{money(selected.platforms[p].unitProfit)}</strong></td>)}</tr>
        <tr><td>Kalan stoktan tahmini tahsilat</td>{stockPlatforms.map(p=><td key={p}>{money(selected.platforms[p].receipt)}</td>)}</tr>
        <tr><td>Kalan stoktan gider sonrası net tutar</td>{stockPlatforms.map(p=><td key={p}><strong>{money(selected.platforms[p].net)}</strong></td>)}</tr>
        <tr><td>Kalan stoktan tahmini toplam kâr</td>{stockPlatforms.map(p=><td key={p}><strong>{money(selected.platforms[p].profit)}</strong></td>)}</tr>
      </tbody></table></div></>}
      {!selected && <p className="subtle">Kalan stok bulunmuyor.</p>}
    </div>
    <div className="panel stack">
      <h2>Mağaza genelinde satış tahmini</h2>
      <p className="subtle">Aynı stok iki farklı platformda satılmış gibi hesaplanır; sonuçlar toplanmaz. Her ürünün kendi geçmiş oranı kullanılır. Tahsilat zaten platform kesintisi sonrasıdır; yalnız ayrı ödenen kargo ve paketleme tekrar düşülür. Varsayımlar: liste fiyatından satış, tek ürünlü sipariş, yeni iade/indirim/vergi ve diğer genel giderler hariç.</p>
      <div className="stack">
        {manualPacking?<p className="subtle">Paketleme: elle girilen tek tutar tüm ürünlere uygulanıyor ({money(packingOverride)} / adet).</p>:<>
          <p className="subtle">Paketleme: kişisel malda sahibinin tarifesi; ortak ve sahibi belirsiz malda ikinci ortağın (tam paket) tarifesi varsayılır.</p>
          <div className="form-row">{ownerRecipes.map(recipe=><div key={recipe.id} className="metric"><span>{recipe.name} · paketleme / adet</span><strong className="metric-value">{money(recipe.cost)}</strong><small className="subtle">{recipe.unitCost==null?"Fiyatlı parti veya tarifede eksik veri; ayarlardaki manuel varsayılan kullanılıyor.":"Mevcut fiyatlı partilerden FIFO maliyet tahmini."}</small></div>)}</div>
          <p className="subtle">Bir sonraki paket için hesaplanan maliyet, bütün stok satılırken aynı kalacak varsayılmıştır; gelecekteki ambalaj alış fiyatı ve stok yeterliliği değişebilir.</p>
        </>}
      </div>
      <details>
        <summary>Tahmin varsayımlarını düzenle</summary>
        <div className="form-row">
          <label>Dolap tahsilat kesintisi (%)<input inputMode="decimal" value={dolap} onChange={e=>setDolap(e.target.value)} placeholder="Otomatik"/><small className="subtle">Genel: {percent(history.Dolap.deductionRate)} · {history.Dolap.count} sipariş</small></label>
          <label>Gardrops tahsilat kesintisi (%)<input inputMode="decimal" value={gardrops} onChange={e=>setGardrops(e.target.value)} placeholder="Otomatik"/><small className="subtle">Genel: {percent(history.Gardrops.deductionRate)} · {history.Gardrops.count} sipariş</small></label>
          <label>Dolap haricen ödenen kargo (%)<input inputMode="decimal" value={dolapShipping} onChange={e=>setDolapShipping(e.target.value)} placeholder="Otomatik"/><small className="subtle">Genel: {percent(history.Dolap.shippingRate)}</small></label>
          <label>Gardrops haricen ödenen kargo (%)<input inputMode="decimal" value={gardropsShipping} onChange={e=>setGardropsShipping(e.target.value)} placeholder="Otomatik"/><small className="subtle">Genel: {percent(history.Gardrops.shippingRate)}</small></label>
        </div>
        <label>Ürün başına tek paketleme bedeli (₺)<input inputMode="decimal" value={packing} onChange={e=>setPacking(e.target.value)} placeholder="Otomatik · satıcı tarifesi"/></label>
        <p className="subtle">Boş değer otomatik tahmindir. Yüzdeyi elle girersen o platformdaki bütün ürünlerde o değeri kullanırız. Geçersiz veya eksik veride tahmin gösterilmez. Bu ayarlar yalnız bu hesaplamaya aittir.</p>
        <button type="button" onClick={()=>{setDolap("");setGardrops("");setDolapShipping("");setGardropsShipping("");setPacking("");}}>Otomatik varsayımlara dön</button>
      </details>
      <div className="table-wrap"><table><thead><tr><th>Tahmin kalemi</th>{stockPlatforms.map(p => <th key={p}>{p}</th>)}</tr></thead><tbody>
        <tr><td>Liste fiyatıyla brüt</td>{stockPlatforms.map(p => <td key={p}><strong>{money(stock.projections[p].gross)}</strong></td>)}</tr>
        <tr><td>Fiyatı olan adet</td>{stockPlatforms.map(p => <td key={p}>{stock.projections[p].pricedUnits}{stock.projections[p].missingUnits > 0 && <small className="subtle"> · {stock.projections[p].missingUnits} fiyat eksik</small>}</td>)}</tr>
        <tr><td>Tam tahmini olan adet</td>{stockPlatforms.map(p=><td key={p}>{stock.projections[p].estimatedUnits}</td>)}</tr>
        <tr><td>Tahmini platform kesintisi</td>{stockPlatforms.map(p => <td key={p}>{money(stock.projections[p].deductions)}</td>)}</tr>
        <tr><td>Tahmini hesaba yatan tutar</td>{stockPlatforms.map(p => <td key={p}>{money(stock.projections[p].receipt)}</td>)}</tr>
        <tr><td>Haricen ödenen kargo</td>{stockPlatforms.map(p => <td key={p}>{money(stock.projections[p].externalShipping)}</td>)}</tr>
        <tr><td>Paketleme</td>{stockPlatforms.map(p => <td key={p}>{money(stock.projections[p].packing)}</td>)}</tr>
        <tr><td>Gider sonrası tahmini net tutar</td>{stockPlatforms.map(p => <td key={p}><strong>{money(stock.projections[p].net)}</strong></td>)}</tr>
        <tr><td>Fiyatlı stoğun alış maliyeti</td>{stockPlatforms.map(p => <td key={p}>{money(stock.projections[p].pricedCost)}</td>)}</tr>
        <tr><td>Tahmini kâr</td>{stockPlatforms.map(p => <td key={p}><strong>{money(stock.projections[p].profit)}</strong></td>)}</tr>
      </tbody></table></div>
      <p className="subtle">Bir ürünün tahmini eksikse ilgili toplam tutar da gösterilmez; fiyatı olmayan stok ayrı belirtilir. Oranlar geçmiş performanstan hesaplanır, güncel platform ücreti veya kesin tahsilat değildir.</p>
    </div>
    {stock.ownerProjections.length>0&&<div className="panel stack">
      <h2>Kişisel stoktan tahmini kazanç</h2>
      <p className="subtle">Yalnız sahibi belli kişisel ürünler. Her ortak kendi malını kendisi satar varsayımı kullanılarak kârın tamamı sahibine yazılır. Net tutar mağazaya kalan toplamdır; stok bedeli gerçek ödeyene iade edilir. Ortak mal ve diğer ortağın yaptığı satışlar bu senaryoya dahil değil.</p>
      <div className="table-wrap"><table><thead><tr><th>Mal sahibi</th><th>Adet</th><th>Alış maliyeti</th>{stockPlatforms.map(p=><th key={p}>{p} kâr</th>)}</tr></thead><tbody>{stock.ownerProjections.map(o=><tr key={o.name}><td>{o.name}</td><td>{o.units}</td><td>{money(o.cost)}</td>{stockPlatforms.map(p=><td key={p}><strong>{money(o.platforms[p].profit)}</strong></td>)}</tr>)}</tbody></table></div>
    </div>}
    <div className="panel stack"><h2>Stok sahipliği ve ödeme ayrımı</h2>
      <p className="subtle">Mal sahibi ile alış bedelini ödeyen aynı olmak zorunda değildir. Açıkça ortak seçilen ve sahibi belirsiz eski kayıtlar ayrıdır. Ödemeler alış toplamına göre kalan stok maliyetine oransal dağıtılmıştır; ortaklar hesabını değiştirmez.</p>
      <div className="form-row">
        <div className="table-wrap"><table><thead><tr><th>Mal sahibi</th><th>Adet</th><th>Maliyet</th></tr></thead><tbody>{stock.owners.map(o => <tr key={o.name}><td>{o.name}</td><td>{o.units}</td><td>{money(o.cost)}</td></tr>)}</tbody></table></div>
        <div className="table-wrap"><table><thead><tr><th>Alışı ödeyen</th><th>Kalan maliyet payı</th></tr></thead><tbody>{stock.payers.map(p => <tr key={p.name}><td>{p.name}</td><td>{money(p.amount)}</td></tr>)}</tbody></table></div>
      </div>
    </div>
    <div className="panel stack"><h2>Ürün bazında değer</h2><div className="table-wrap"><table><thead><tr><th>Ürün</th><th>Adet</th><th>Alış maliyeti</th>{stockPlatforms.map(p=><th key={p}>{p} tahmini toplam kâr</th>)}</tr></thead><tbody>{stock.rows.map(row=><tr key={row.id}><td><button type="button" onClick={()=>{setProductId(row.id);document.getElementById("stock-detail-heading")?.scrollIntoView({behavior:"smooth"});}}>{row.name}</button><small className="subtle">{row.ownerNames.join(", ")}</small></td><td>{row.units}</td><td>{money(row.cost)}</td>{stockPlatforms.map(p=><td key={p}>{money(row.platforms[p].profit)}</td>)}</tr>)}</tbody></table>{stock.rows.length === 0 && <p className="subtle">Kalan stok bulunmuyor.</p>}</div></div>
  </>;
}
