"use client";

import { useState } from "react";
import { Boxes, Package, Wallet, AlertTriangle } from "lucide-react";
import { calculateSupplyPlan, type SupplyPlanData } from "@/lib/shop-supply-plan";

const moneyFmt=new Intl.NumberFormat("tr-TR",{style:"currency",currency:"TRY"});
const numFmt=new Intl.NumberFormat("tr-TR",{maximumFractionDigits:1});
const money=(value:number|null)=>value==null?"Bilinmiyor":moneyFmt.format(value/100);
const number=(value:number|null)=>value==null?"—":numFmt.format(value);
const duration=(days:number|null)=>days==null?"Hesaplanamadı":days===0?"Tükendi":days<1?"< 1 gün":number(days)+" gün";
const dateDisplay=(date:string|null)=>date?date.split("-").reverse().join("."):"—";
const sourceLabel={tracked:"Kayıtlı tüketim",mixed:"Tüketim + tarifeler",recipe:"Tarife tahmini",none:"Veri yok"};
export function SupplyPlanPage({data,today}:{data:SupplyPlanData;today:string}) {
  const [windowDays,setWindowDays]=useState(30);
  const [leadDays,setLeadDays]=useState(7);
  const [targetDays,setTargetDays]=useState(14);
  const [neededOnly,setNeededOnly]=useState(true);
  const result=calculateSupplyPlan(data,{today,windowDays,leadDays,targetDays});
  const productRows=neededOnly?result.products.filter(row=>row.suggested>0||row.urgent):result.products;
  const packagingRows=neededOnly?result.packaging.filter(row=>row.suggested>0||row.urgent):result.packaging;
  return <>
    <header className="section-header"><div><h1>Tedarik ve ambalaj planı</h1><p>Satış hızına göre ne zaman, ne kadar ve tahmini kaç liraya stok almalısınız?</p></div></header>
    <div className="panel stack">
      <div className="form-row">
        <label>Satış geçmişi<select value={windowDays} onChange={event=>setWindowDays(Number(event.target.value))}><option value="14">Son 14 gün</option><option value="30">Son 30 gün</option><option value="60">Son 60 gün</option></select></label>
        <label>Tedarik süresi<select value={leadDays} onChange={event=>setLeadDays(Number(event.target.value))}>{[0,3,7,10,14,21,30].map(day=><option key={day} value={day}>{day===0?"Aynı gün":day+" gün"}</option>)}</select></label>
        <label>Teslim sonrası hedef stok<select value={targetDays} onChange={event=>setTargetDays(Number(event.target.value))}>{[7,14,21,30,45,60].map(day=><option key={day} value={day}>{day} günlük</option>)}</select></label>
      </div>
      <p className="subtle">{dateDisplay(result.from)} – {dateDisplay(result.through)} · {result.demandOrders} talep içeren sipariş. Plan, {leadDays} gün tedarik + {targetDays} gün hedef stoğu ve kayıtlı düşük stok eşiğini kapsar.</p>
    </div>
    <div className="metrics">
      <div className="metric"><Boxes className="icon" size={22}/><div>Ürün alım önerisi</div><strong className="metric-value">{result.productTotals.suggested} adet</strong><span className="subtle">{result.productTotals.needed} ürün · {result.productTotals.urgent} uyarı</span></div>
      <div className="metric"><Package className="icon" size={22}/><div>Ambalaj alım önerisi</div><strong className="metric-value">{result.packagingTotals.suggested} adet</strong><span className="subtle">{result.pendingOrders} paketlenmeyi bekliyor</span></div>
      <div className="metric"><Wallet className="icon" size={22}/><div>Tahmini alım sermayesi</div><strong className="metric-value">{money(result.knownCost)}</strong><span className="subtle">{result.unknownRows?result.unknownRows+" kalemin fiyatı bilinmiyor; kısmi toplam":"Son kaydedilen alım fiyatları"}</span></div>
    </div>
    <div className="panel stack">
      <div className="section-header"><div><h2>Ürün alım listesi</h2><p className="subtle">Mevcut ürün stoğu bekleyen satışların rezervini zaten içermez. İptal ve stoğa sağlam dönen iadeler talep hızından düşülür.</p></div>
        <label><input type="checkbox" checked={neededOnly} onChange={event=>setNeededOnly(event.target.checked)}/> Yalnız öneriler / uyarılar</label>
      </div>
      {productRows.length===0?<p className="subtle">Seçtiğiniz dönemde alım gerektiren ürün bulunmuyor.</p>:
        <div className="table-wrap"><table><thead><tr><th>Ürün</th><th>Stok</th><th>Son {windowDays} gün</th><th>Tükenme tahmini</th><th>Hedef / alım</th><th>Son alış / plan maliyeti</th></tr></thead>
        <tbody>{productRows.map(row=><tr key={row.id}><td><strong>{row.name}</strong>{row.urgent&&<div className="subtle"><AlertTriangle size={13}/> Stok uyarısı</div>}{row.sparse&&<div className="subtle">{row.recentOrders===0?"Satış verisi yok":"Az sayıda satış"}</div>}</td>
          <td>{row.stock}<div className="subtle">Eşik: {row.threshold}</div></td><td>{row.recentUnits} adet<div className="subtle">{number(row.rate)} / gün</div></td>
          <td>{duration(row.daysLeft)}{row.duringLead!=null&&<div className="subtle">Tedarikte: {row.duringLead}</div>}</td><td>{row.target} / <strong>{row.suggested} adet</strong></td>
          <td>{money(row.unitCost)} / adet<div><strong>{money(row.estimatedCost)}</strong></div>{row.costDate&&<div className="subtle">{row.supplier?row.supplier+" · ":""}{dateDisplay(row.costDate)}</div>}</td></tr>)}</tbody></table></div>}
      <p className="subtle">Fiyatı bilinen ürünlerin tahmini maliyeti: <strong>{money(result.productTotals.knownCost)}</strong>{result.productTotals.unknownRows>0?"; "+result.productTotals.unknownUnits+" adet fiyatı belirsiz.":""}</p>
    </div>
    <div className="panel stack">
      <h2>Ambalaj alım listesi</h2>
      <p className="subtle">{result.trackedPackOrders>0?result.trackedPackOrders+" gerçek paket tüketimi kaydı; eksik satıcı örnekleri tarifelerle tamamlanır.":"Henüz gerçek tüketim örneği yok; son siparişlerin satıcıları ve kayıtlı tarifelerden tahmin."} {result.pendingOrders} bekleyen siparişin malzemeleri ayrıca ayrıldı{result.pendingDefaultOrders>0?" ("+result.pendingDefaultOrders+" sipariş tarife ile tahmin)":""}. {result.fallbackConfiguredOrders>0?"Satıcısı bilinmeyen "+result.fallbackConfiguredOrders+" sipariş için genel malzeme adedi kullanıldı.":""}</p>
      <p className="subtle">Fiyatlandırılmış kullanılabilir stok esas alınır. Eski fiyatı bilinmeyen ambalajlar fiziksel stokta görünür ancak takipli paketleme için hazır kabul edilmez.</p>
      {packagingRows.length===0?<p className="subtle">Seçtiğiniz dönemde ambalaj alımı gerekmiyor.</p>:
        <div className="table-wrap"><table><thead><tr><th>Malzeme</th><th>Fiyatlı / fiziksel stok</th><th>Bekleyen / kullanılabilir</th><th>Tüketim hızı</th><th>Tükenme tahmini</th><th>Hedef / alım</th><th>Son alış / plan maliyeti</th></tr></thead>
        <tbody>{packagingRows.map(row=><tr key={row.id}><td><strong>{row.name}</strong>{row.urgent&&<div className="subtle"><AlertTriangle size={13}/> Stok uyarısı</div>}{row.sparse&&<div className="subtle">Az veri</div>}</td>
          <td>{row.pricedStock} / {row.stock}{row.unpricedStock>0&&<div className="subtle">{row.unpricedStock} fiyatı belirsiz</div>}</td>
          <td>{row.reserved} / {row.available}{row.shortfall>0&&<div className="subtle">{row.shortfall} adet mevcut sipariş açığı</div>}</td>
          <td>{number(row.rate)} / gün<div className="subtle">{sourceLabel[row.source as keyof typeof sourceLabel]}</div></td><td>{duration(row.daysLeft)}</td>
          <td>{row.target} / <strong>{row.suggested} adet</strong></td><td>{money(row.unitCost)} / adet<div><strong>{money(row.estimatedCost)}</strong></div>{row.costDate&&<div className="subtle">{dateDisplay(row.costDate)}</div>}</td></tr>)}</tbody></table></div>}
      <p className="subtle">Fiyatı bilinen ambalajların tahmini maliyeti: <strong>{money(result.packagingTotals.knownCost)}</strong>{result.packagingTotals.unknownRows>0?"; "+result.packagingTotals.unknownUnits+" adet fiyatı belirsiz.":""}</p>
    </div>
    <p className="subtle">Bu ekran yalnızca plan önerir. Sipariş vermez, stok ayırmaz veya değiştirmez. Düşük stok eşiği, satış verisi yoksa tek başına alım tabanı olabilir. Son alış fiyatı gelecekte değişebilir; kargo ve diğer tedarik giderleri dahil değildir.</p>
  </>;
}
