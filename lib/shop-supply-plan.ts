import { packagingDefaults, type PackagingMaterialInput, type PackagingPurchaseInput, type PackagingSelection } from "./shop-packaging.ts";
import { refundsByLine, type OrderRefund, type PackagingAllocation } from "./shop-partnership.ts";

export type SupplyPlanData = {
  users: { id:number; name:string }[];
  products: { id:number; name:string; stock:number; lowThreshold:number }[];
  purchases: { id:number; date:string; supplier?:string|null; lines:{productId:number;quantity:number;unitCost:number}[] }[];
  orders: {
    id:number; date:string; status:string; sellerId?:number|null; personalSellerId?:number|null;
    lines:{lineId?:number;productId:number;quantity:number}[]; refunds?:OrderRefund[];
    packagingSelection?:PackagingSelection[]; packagingAllocations?:PackagingAllocation[];
    packagingPackedDate?:string|null;
  }[];
  packagingMaterials:(PackagingMaterialInput & {lowThreshold:number})[];
  packagingPurchases?:PackagingPurchaseInput[];
};
export type SupplyOptions = {today:string;windowDays:number;leadDays:number;targetDays:number};
type Cost = {amount:number;quantity:number;date:string;supplier?:string|null};
const safe = (n:number)=>Number.isSafeInteger(n)&&n>=0;
const sum = (entries:{quantity:number}[])=>entries.reduce((total,entry)=>total+entry.quantity,0);
const isActive=(order:SupplyPlanData["orders"][number])=>order.status==="packed"||order.status==="pending"||(order.status==="returned"&&!!order.refunds?.length);
function validate({today,windowDays,leadDays,targetDays}:SupplyOptions) {
  const date = new Date(today+"T00:00:00Z");
  if (!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==today||
      !Number.isInteger(windowDays)||windowDays<1||windowDays>365||
      !Number.isInteger(leadDays)||leadDays<0||leadDays>365||
      !Number.isInteger(targetDays)||targetDays<1||targetDays>365) throw new RangeError("Geçersiz plan dönemi.");
  date.setUTCDate(date.getUTCDate()-windowDays+1);
  return date.toISOString().slice(0,10);
}
function forecast(available:number,threshold:number,rate:number|null,options:SupplyOptions,cost:Cost|null) {
  const stock=Math.max(0,available);
  const duringLead=rate==null?null:Math.ceil(rate*options.leadDays);
  const target=rate==null?threshold:Math.max(threshold,Math.ceil(rate*(options.leadDays+options.targetDays)));
  const suggested=Math.max(0,target-stock);
  const daysLeft=rate!==null&&rate>0?stock/rate:null;
  const urgent=stock<=threshold||(daysLeft!==null&&daysLeft<=options.leadDays);
  const estimatedCost=suggested===0?0:cost?Math.round(cost.amount*suggested/cost.quantity):null;
  return {rate,daysLeft,duringLead,target,suggested,urgent,estimatedCost,
    unitCost:cost?Math.round(cost.amount/cost.quantity):null,costDate:cost?.date??null,supplier:cost?.supplier??null};
}
function summarize(rows:{suggested:number;estimatedCost:number|null;urgent:boolean}[]) {
  const needed=rows.filter(row=>row.suggested>0);
  return {needed:needed.length,urgent:rows.filter(row=>row.urgent).length,
    suggested:needed.reduce((a,b)=>a+b.suggested,0),
    knownCost:needed.reduce((a,b)=>a+(b.estimatedCost??0),0),
    unknownRows:needed.filter(row=>row.estimatedCost==null).length,
    unknownUnits:needed.filter(row=>row.estimatedCost==null).reduce((a,b)=>a+b.suggested,0)};
}
function prioritize<T extends {urgent:boolean;daysLeft:number|null;suggested:number;name:string}>(rows:T[]) {
  return rows.sort((a,b)=>Number(b.urgent)-Number(a.urgent)||(a.daysLeft??Infinity)-(b.daysLeft??Infinity)||
    b.suggested-a.suggested||a.name.localeCompare(b.name,"tr"));
}
export function calculateSupplyPlan(data:SupplyPlanData,options:SupplyOptions) {
  const from=validate(options);
  const inWindow=(date:string)=>date>=from&&date<=options.today;
  const sales=data.orders.filter(order=>isActive(order)&&inWindow(order.date));
  const latest=new Map<number,Cost>();
  for(const purchase of [...data.purchases].filter(p=>p.date<=options.today).sort((a,b)=>b.date.localeCompare(a.date)||b.id-a.id)) {
    for(const line of purchase.lines) if(!latest.has(line.productId)&&safe(line.unitCost)&&line.unitCost>0&&line.quantity>0) {
      latest.set(line.productId,{amount:line.unitCost,quantity:1,date:purchase.date,supplier:purchase.supplier});
    }
  }
  const sold=new Map<number,{units:number;orders:number}>();
  let demandOrders=0;
  for(const order of sales) {
    const refunds=refundsByLine(order.refunds,options.today);
    const groups=new Map<number,number>();
    for(const line of order.lines) {
      // Restocked returns recover sellable stock; damaged returns still deplete it.
      const units=Math.max(0,line.quantity-(refunds.get(line.lineId??0)?.restocked??0));
      if(units>0) groups.set(line.productId,(groups.get(line.productId)??0)+units);
    }
    if(groups.size) demandOrders++;
    for(const [id,units] of groups) {
      const current=sold.get(id)??{units:0,orders:0};
      sold.set(id,{units:current.units+units,orders:current.orders+1});
    }
  }
  const products=prioritize(data.products.map(product=>{
    const recent=sold.get(product.id)??{units:0,orders:0};
    const rate=recent.units>0?recent.units/options.windowDays:null;
    return {id:product.id,name:product.name,stock:product.stock,threshold:product.lowThreshold,recentUnits:recent.units,recentOrders:recent.orders,
      sparse:recent.orders<3,...forecast(product.stock,Math.max(0,product.lowThreshold),rate,options,latest.get(product.id)??null)};
  }));
  // Every tracked packed order is a sample including explicitly empty recipes.
  // Physically consumed packaging is not reversed by cancelled/refunded sales.
  const samples=data.orders.filter(order=>order.packagingPackedDate!=null&&inWindow(order.packagingPackedDate)&&
    order.packagingSelection!==undefined&&order.packagingAllocations!==undefined);
  const actual=new Map<number,number>();
  const buckets=new Map<number,{count:number;units:Map<number,number>}>();
  const sellerKey=(order:SupplyPlanData["orders"][number])=>order.sellerId??order.personalSellerId??0;
  for(const order of samples) {
    const key=sellerKey(order), bucket=buckets.get(key)??{count:0,units:new Map<number,number>()};
    bucket.count++;
    for(const allocation of order.packagingAllocations??[]) if(inWindow(allocation.date)) {
      actual.set(allocation.materialId,(actual.get(allocation.materialId)??0)+allocation.quantity);
      bucket.units.set(allocation.materialId,(bucket.units.get(allocation.materialId)??0)+allocation.quantity);
    }
    buckets.set(key,bucket);
  }
  const pending=data.orders.filter(order=>order.status==="pending"&&order.date<=options.today);
  const knownSellers=data.users.map(user=>user.id);
  function recipe(order:SupplyPlanData["orders"][number]) {
    if(order.packagingSelection!==undefined) return {selection:order.packagingSelection,source:"selection" as const};
    const seller=order.sellerId??order.personalSellerId;
    if(seller!=null&&knownSellers.includes(seller)) return {selection:packagingDefaults(data.packagingMaterials,seller,data.users),source:"seller" as const};
    // Actor and recipient are not reliable seller identities. Use configured defaults only.
    return {selection:data.packagingMaterials.filter(material=>material.perOrder>0).map(material=>({materialId:material.id,quantity:material.perOrder})),source:"configured" as const};
  }
  const planned=new Map<number,number>();
  let pendingDefaultOrders=0;
  for(const order of pending) {
    const choice=recipe(order);
    if(choice.source!=="selection")pendingDefaultOrders++;
    for(const item of choice.selection)planned.set(item.materialId,(planned.get(item.materialId)??0)+item.quantity);
  }
  // Count recent active/recently packed returned orders which physically consumed a tracked recipe.
  const recentPackOrders=sales.filter(order=>order.lines.some(line=>line.quantity>0));
  const forecastUnits=new Map<number,number>();
  let fallbackConfiguredOrders=0, fallbackRecipeOrders=0;
  for(const order of recentPackOrders) {
    const bucket=buckets.get(sellerKey(order));
    if(order.packagingSelection===undefined&&bucket) {
      for(const [materialId,units] of bucket.units) forecastUnits.set(materialId,(forecastUnits.get(materialId)??0)+units/bucket.count);
    } else if(order.packagingPackedDate!=null&&order.packagingAllocations!==undefined&&inWindow(order.packagingPackedDate)) {
      for(const item of order.packagingAllocations) forecastUnits.set(item.materialId,(forecastUnits.get(item.materialId)??0)+item.quantity);
    } else {
      const choice=recipe(order);
      if(choice.source==="configured")fallbackConfiguredOrders++;
      fallbackRecipeOrders++;
      for(const item of choice.selection)forecastUnits.set(item.materialId,(forecastUnits.get(item.materialId)??0)+item.quantity);
    }
  }
  const demandIds=new Set(recentPackOrders.map(order=>order.id));
  // Count tracked usage outside the active-sale sample once: cancellations and
  // orders placed before the lookback still used packaging during the lookback.
  for(const order of samples.filter(order=>!demandIds.has(order.id))) {
    for(const item of order.packagingAllocations??[]) if(inWindow(item.date))
      forecastUnits.set(item.materialId,(forecastUnits.get(item.materialId)??0)+item.quantity);
  }
  // Actual consumption is a lower bound (including closed orders). Use known
  // seller mix to supplement sparse tracking rather than infer missing sellers
  // from the recording actor.
  const packaging=prioritize(data.packagingMaterials.map(material=>{
    const lots=(data.packagingPurchases??[]).filter(lot=>lot.materialId===material.id&&lot.date<=options.today&&
      safe(lot.quantity)&&lot.quantity>0&&safe(lot.remaining)&&safe(lot.totalCost)&&lot.totalCost>0&&safe(lot.remainingCost))
      .sort((a,b)=>b.date.localeCompare(a.date)||b.id-a.id);
    const pricedStock=Math.min(Math.max(0,material.quantity),sum(lots.map(lot=>({quantity:lot.remaining}))));
    const unpricedStock=Math.max(0,material.quantity-pricedStock);
    const reserved=planned.get(material.id)??0;
    const observed=actual.get(material.id)??0;
    const recipeUnits=forecastUnits.get(material.id)??0;
    const rate=samples.length>0||recentPackOrders.length>0?Math.max(observed,recipeUnits)/options.windowDays:null;
    const source=samples.length>0?(fallbackRecipeOrders>0?"mixed":"tracked"):recentPackOrders.length>0?"recipe":"none";
    const available=Math.max(0,pricedStock-reserved);
    const estimate=forecast(available,Math.max(0,material.lowThreshold),rate,options,
      lots[0]?{amount:lots[0].totalCost,quantity:lots[0].quantity,date:lots[0].date}:null);
    // Current pending backlog is owed even if it exceeds all priced inventory.
    const shortfall=Math.max(0,reserved-pricedStock);
    const suggested=estimate.suggested+shortfall;
    const estimatedCost=suggested===0?0:lots[0]?Math.round(lots[0].totalCost*suggested/lots[0].quantity):null;
    return {id:material.id,name:material.name,stock:material.quantity,pricedStock,unpricedStock,reserved,available,shortfall,
      recentUnits: samples.length>0?observed:recipeUnits,projectedUnits:Math.max(observed,recipeUnits),source,samples:samples.length||recentPackOrders.length,
      threshold:material.lowThreshold,sparse:(samples.length||recentPackOrders.length)<3,...estimate,suggested,estimatedCost,urgent:estimate.urgent||shortfall>0};
  }));
  const productTotals=summarize(products),packagingTotals=summarize(packaging);
  return {from,through:options.today,demandOrders,recentPackOrders:recentPackOrders.length,trackedPackOrders:samples.length,
    pendingOrders:pending.length,pendingDefaultOrders,fallbackConfiguredOrders,fallbackRecipeOrders,products,packaging,productTotals,packagingTotals,
    knownCost:productTotals.knownCost+packagingTotals.knownCost,unknownRows:productTotals.unknownRows+packagingTotals.unknownRows};
}
