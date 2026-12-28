"use client";

import { useState } from "react";
import { Calculator } from "lucide-react";
import { stockPlatforms, type StockPlatform, type StockValueData } from "@/lib/shop-stock-value";
import { estimateSellerPackagingDefaults } from "@/lib/shop-packaging";
import { calculateSmartPrice, pricingRateEvidence, remainingProductCost, type PricingGoal } from "@/lib/shop-smart-pricing";
const formatter=new Intl.NumberFormat("tr-TR",{style:"currency",currency:"TRY"});
const money=(n:number|null|undefined)=>n==null?"—":formatter.format(n/100);
const percent=(n:number|null|undefined)=>n==null?"—":new Intl.NumberFormat("tr-TR",{maximumFractionDigits:2}).format(n)+"%";
const inputMoney=(value:number|null|undefined)=>value==null?"":(value/100).toFixed(2).replace(".",",");
function decimal(s:string,max:number){
  if(!/^\d+(?:[.,]\d{1,2})?$/.test(s.trim()))return null;
  const n=Number(s.replace(",","."));
  return n<=max?n:null;
}
const moneyValue=(s:string)=>{const n=decimal(s,100000000);return n==null?null:Math.round(n*100);};
const blankOr=(s:string,fallback:number|null,max:number)=>s.trim()===""?fallback:decimal(s,max);
const sourceName=(source:string)=>source==="product"?"Ürünün satış geçmişi":source==="platform"?"Platform ortalaması":"Yeterli veri yok";
export function SmartPricingPage({data,defaultSellerId}:{data:StockValueData & {settings:StockValueData["settings"] & {minimumSaleProfit?:number}};defaultSellerId?:number}){
  const [productId,setProductId]=useState<number|null>(data.products.find(p=>p.stock>0)?.id??null);
  const [sellerId,setSellerId]=useState(defaultSellerId??[...data.users].sort((a,b)=>a.id-b.id)[0]?.id??0);
  const [costInput,setCostInput]=useState("");
  const [packInput,setPackInput]=useState("");
  const [goalMode,setGoalMode]=useState<"profit"|"margin">("profit");
  const [goalInput,setGoalInput]=useState(inputMoney((data.settings.minimumSaleProfit||10000)));
  const [offers,setOffers]=useState<Record<StockPlatform,string>>({Dolap:"",Gardrops:""});
  const [deductions,setDeductions]=useState<Record<StockPlatform,string>>({Dolap:"",Gardrops:""});
  const [shipping,setShipping]=useState<Record<StockPlatform,string>>({Dolap:"",Gardrops:""});
  const product=data.products.find(p=>p.id===productId);
  const remaining=remainingProductCost(data,productId);
  const productCost=costInput.trim()===""?remaining.average:moneyValue(costInput);
  const recipes=estimateSellerPackagingDefaults(data.packagingMaterials??[],data.packagingPurchases??[],data.users,data.settings.defaultPacking);
  const recipe=recipes.find(r=>r.id===sellerId);
  const autoPack=recipe?.cost??data.settings.defaultPacking;
  const packing=packInput.trim()===""?autoPack:moneyValue(packInput);
  const evidence=pricingRateEvidence(data,productId);
  const desired=goalMode==="profit"?moneyValue(goalInput):decimal(goalInput,100);
  const goal:PricingGoal|null=desired==null?null:goalMode==="profit"?{kind:"profit",amount:desired}:{kind:"margin",percent:desired};
  const results=Object.fromEntries(stockPlatforms.map(platform=>{
    const list=platform==="Dolap"?product?.dolapListPrice:product?.gardropsListPrice;
    const offer=offers[platform].trim()===""?(list&&list>0?list:null):moneyValue(offers[platform]);
    const deductionRate=blankOr(deductions[platform],evidence[platform].deductionRate,100);
    const shippingRate=blankOr(shipping[platform],evidence[platform].shippingRate,100);
    return [platform,{offer,deductionRate,shippingRate,...calculateSmartPrice({cost:productCost,packing,deductionRate,shippingRate,goal,offer})}];
  })) as Record<StockPlatform,{offer:number|null;deductionRate:number|null;shippingRate:number|null}&ReturnType<typeof calculateSmartPrice>>;
  const both=stockPlatforms.map(p=>({platform:p,profit:results[p].offerEstimate?.profit??null}));
  const comparison=both.every(p=>p.profit!=null)?both[0].profit===both[1].profit?"İki fiyat senaryosu aynı tahmini kârı veriyor.":(both[0].profit!>both[1].profit!?"Dolap":"Gardrops")+" girilen fiyatlarda daha yüksek tahmini kâr bırakıyor.":null;
  function selectProduct(id:number|null){setProductId(id);setCostInput("");setOffers({Dolap:"",Gardrops:""});setDeductions({Dolap:"",Gardrops:""});setShipping({Dolap:"",Gardrops:""});}
  return <>
    <header className="section-header"><div><h1>Akıllı Fiyatlandırma</h1><p>Maliyetini karşılayan ve hedeflediğin kârı sağlayan satış fiyatını hesapla.</p></div></header>
    <div className="panel form">
      <div className="panel-head"><h2><Calculator size={20} aria-hidden="true"/> Hesaplama</h2><span className="subtle">Liste fiyatlarını değiştirmez</span></div>
      <div className="form-row">
        <label>Ürün<select value={productId??""} onChange={e=>selectProduct(e.target.value===""?null:Number(e.target.value))}>
          <option value="">Yeni ürün / manuel hesapla</option>
          {[...data.products].sort((a,b)=>a.name.localeCompare(b.name,"tr")).map(p=><option key={p.id} value={p.id}>{p.name} · {p.stock} adet</option>)}
        </select></label>
        <label>Satıcı / paketleme<select value={sellerId} onChange={e=>{setSellerId(Number(e.target.value));setPackInput("");}}>{data.users.map(member=><option key={member.id} value={member.id}>{member.name}</option>)}</select></label>
        <label>Birim alış maliyeti (₺)<input inputMode="decimal" value={costInput} onChange={e=>setCostInput(e.target.value)} placeholder={remaining.average==null?"Maliyeti gir":inputMoney(remaining.average)}/>
          <small className="subtle">{costInput.trim()!==""?"Elle girilen maliyet.":remaining.units>0?"Kalan "+remaining.units+" adedin ağırlıklı maliyeti: "+money(remaining.average)+" · Parti aralığı "+money(remaining.min)+"–"+money(remaining.max):"Kalan maliyet kaydı yok; elle birim maliyet gir."}</small></label>
        <label>Paketleme maliyeti (₺)<input inputMode="decimal" value={packInput} onChange={e=>setPackInput(e.target.value)} placeholder={inputMoney(autoPack)}/>
          <small className="subtle">{packInput.trim()!==""?"Elle girilen maliyet.":recipe?.unitCost!=null?"Satıcının tarifesi: fiyatlı ambalaj stoklarından FIFO tahmini.":"Fiyatlı ambalaj stoğu/tarife eksik; ayarlardaki varsayılan paketleme tutarı kullanılıyor."}</small></label>
        <label>Kâr hedefi türü<select value={goalMode} onChange={e=>{const mode=e.target.value as "profit"|"margin";setGoalMode(mode);setGoalInput(mode==="margin"?"30":inputMoney((data.settings.minimumSaleProfit||10000)));}}><option value="profit">Ürün başına net kâr (₺)</option><option value="margin">Net kâr marjı (% satış fiyatı)</option></select></label>
        <label>{goalMode==="profit"?"Hedef net kâr (₺)":"Hedef net kâr marjı (%)"}<input inputMode="decimal" value={goalInput} onChange={e=>setGoalInput(e.target.value)} /></label>
      </div>
      <p className="subtle">Hedef net kâr = tahmini tahsilat − haricen ödenen kargo − paketleme − alış maliyeti. Marj ise net kârın brüt satış fiyatına oranıdır. Hesap 1 ürünün 1 siparişte satıldığı varsayımıyla yapılır. Ayarlarda pozitif hedef yoksa 100 TL örnek hedefle başlar; istediğin tutarı girebilirsin.</p>
    </div>
    <div className="form-row">
      {stockPlatforms.map(platform=>{
        const result=results[platform], history=evidence[platform], offered=result.offerEstimate;
        return <section className="panel form" key={platform}>
          <h2>{platform}</h2>
          <div className="metric"><span>Hedef kâr için gereken fiyat</span><strong className="metric-value">{money(result.targetPrice)}</strong>
            <small className="subtle">Başabaş fiyat: {money(result.breakEven)} · Yukarı tam liraya yuvarlandı.</small>
          </div>
          {result.reason==="nonpositive"&&<p className="form-error">Kesintiler ve harici kargo gelir oranını tüketiyor; bu varsayımlarla başabaş fiyat hesaplanamaz.</p>}
          {result.reason==="margin-impossible"&&<p className="form-error">Hedef marj, kesintilerden sonra kalan gelir oranına eşit veya daha yüksek. Daha düşük bir marj seç.</p>}
          {result.reason==="missing"&&<p className="subtle">Hesap için maliyet, paketleme, kesinti ve kargo oranı gerekiyor.</p>}
          {goal==null&&<p className="subtle">Geçerli bir kâr hedefi gir.</p>}
          <div className="table-wrap"><table><thead><tr><th>Hedef fiyat senaryosu</th><th>Tutar</th></tr></thead><tbody>
            <tr><td>Hesaba yatacak tahmini</td><td>{money(result.targetEstimate?.receipt)}</td></tr>
            <tr><td>Haricen ödenen kargo</td><td>{money(result.targetEstimate?.externalShipping)}</td></tr>
            <tr><td>Giderlerden sonra net</td><td>{money(result.targetEstimate?.net)}</td></tr>
            <tr><td>Alış ve gider sonrası kâr</td><td><strong>{money(result.targetEstimate?.profit)}</strong></td></tr>
            <tr><td>Net kâr marjı</td><td>{percent(result.targetEstimate?.margin)}</td></tr>
          </tbody></table></div>
          <div className="stack"><h3>Satış fiyatını dene</h3>
            <label>Satış fiyatı (₺)<input inputMode="decimal" value={offers[platform]} onChange={e=>setOffers(previous=>({...previous,[platform]:e.target.value}))} placeholder={inputMoney(platform==="Dolap"?product?.dolapListPrice:product?.gardropsListPrice)||"Fiyat gir"}/><small className="subtle">Boş bırakılırsa seçili ürünün mevcut liste fiyatı kullanılır.</small></label>
            <div className="form-totals">
              <div className="inline"><span>Hesaba yatacak</span><strong>{money(offered?.receipt)}</strong></div>
              <div className="inline"><span>Gider sonrası net</span><strong>{money(offered?.net)}</strong></div>
              <div className="inline"><span>Net kâr</span><strong>{money(offered?.profit)}</strong></div>
              <div className="inline"><span>Kâr marjı</span><strong>{percent(offered?.margin)}</strong></div>
              {offered?.meetsGoal!=null&&<small>{offered.meetsGoal?"Hedef karşılanıyor":"Hedef karşılanmıyor"}</small>}
            </div>
          </div>
          <details>
            <summary>Geçmiş veriler ve kesinti varsayımları</summary>
            <p className="subtle">{sourceName(history.source)} · {history.count} tahsil edilmiş sipariş{history.from?" · "+history.from+" – "+history.through:""} · {history.mixedCount} karma sepet. Ürün özelinde {history.productCount} örnek.</p>
            <div className="form-row">
              <label>Tahsilat kesintisi (%)<input inputMode="decimal" value={deductions[platform]} onChange={e=>setDeductions(prev=>({...prev,[platform]:e.target.value}))} placeholder={percent(history.deductionRate)}/><small className="subtle">{deductions[platform]!==""?"Elle girilen oran":"Kullanılan: "+percent(result.deductionRate)}</small></label>
              <label>Harici kargo (%)<input inputMode="decimal" value={shipping[platform]} onChange={e=>setShipping(prev=>({...prev,[platform]:e.target.value}))} placeholder={percent(history.shippingRate)}/><small className="subtle">{shipping[platform]!==""?"Elle girilen oran":"Kullanılan: "+percent(result.shippingRate)}</small></label>
            </div>
          </details>
          <p className="subtle">{deductions[platform]!==""||shipping[platform]!==""?"Elle değiştirilen oran kullanılıyor.":sourceName(history.source)+" ("+history.count+" sipariş"+(history.from?", "+history.from+" – "+history.through:"")+")"}. Kesinti: {percent(result.deductionRate)} · ayrı kargo: {percent(result.shippingRate)}.</p>
        </section>;
      })}
    </div>
    {comparison&&<div className="panel"><strong>{comparison}</strong><p className="subtle">Bu yalnız girilen fiyat ve geçmiş kesinti oranları üzerinden karşılaştırmadır; satılma ihtimali veya piyasa fiyatı tahmini değildir.</p></div>}
    <div className="panel stack"><h3>Hesap nasıl çalışıyor?</h3><p className="subtle">İadesiz, tahsil edilmiş satışlar esas alınır. Aynı ürün ve platformda iki veya daha fazla uygun satış varsa ürüne özel geçmiş; aksi halde platform ortalaması kullanılır. Karma sepetler brüt ürün fiyatlarına göre tahmini paylaştırılır. Tahsilat platform kesintisi sonrasıdır; ayrıca ödenen kargo ikinci kez platform kesintisi olarak düşülmez. Yeni indirim, iade, vergi ve genel giderler dahil değildir. Alıcı talebi, rakipler veya güncel platform tarifeleri kontrol edilmemiştir. Sonuç önerisi maliyet tabanlıdır ve hiçbir liste fiyatı otomatik değişmez.</p></div>
  </>;
}
