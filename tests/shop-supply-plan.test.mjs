import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateSupplyPlan } from "../lib/shop-supply-plan.ts";
const today="2026-12-28", options={today,windowDays:10,leadDays:3,targetDays:7};
const data={
  users:[{id:1,name:"Fırat"},{id:2,name:"Mert"}],
  products:[{id:1,name:"Ürün",stock:2,lowThreshold:1},{id:2,name:"Satılmamış",stock:0,lowThreshold:3},{id:3,name:"Yeni",stock:1,lowThreshold:0}],
  purchases:[{id:1,date:"2026-12-10",supplier:"Tedarikçi",lines:[{productId:1,quantity:20,unitCost:1000}]},
    {id:2,date:"2026-12-20",supplier:"Son",lines:[{productId:1,quantity:10,unitCost:1200}]},
    {id:3,date:"2026-12-30",lines:[{productId:1,quantity:10,unitCost:5000}]}],
  orders:[
    {id:1,date:"2026-12-22",status:"packed",sellerId:1,lines:[{lineId:11,productId:1,quantity:5}],
      refunds:[{lineId:11,productId:1,date:"2026-12-23",quantity:2,restocked:1,amount:1000}],
      packagingSelection:[{materialId:10,quantity:2}],packagingPackedDate:"2026-12-22",
      packagingAllocations:[{materialId:10,lotId:1,quantity:2,cost:200,payerId:1,date:"2026-12-22"}]},
    {id:2,date:"2026-12-24",status:"packed",sellerId:2,lines:[{productId:1,quantity:2}]},
    {id:3,date:"2026-12-26",status:"pending",sellerId:2,lines:[{productId:1,quantity:1}],packagingSelection:[{materialId:10,quantity:4}]},
    {id:4,date:"2026-12-25",status:"cancelled",sellerId:1,lines:[{productId:1,quantity:20}],
      packagingSelection:[{materialId:10,quantity:1}],packagingPackedDate:"2026-12-25",
      packagingAllocations:[{materialId:10,lotId:1,quantity:1,cost:100,payerId:1,date:"2026-12-25"}]},
    {id:5,date:"2026-12-30",status:"pending",sellerId:1,lines:[{productId:1,quantity:30}]},
  ],
  packagingMaterials:[{id:10,name:"Kutu",quantity:5,perOrder:1,lowThreshold:2},{id:11,name:"Sticker",quantity:0,perOrder:1,lowThreshold:1},
    {id:12,name:"Kartvizit",quantity:10,perOrder:1,lowThreshold:0}],
  packagingPurchases:[{id:1,materialId:10,date:"2026-12-12",quantity:10,remaining:2,totalCost:1000,remainingCost:200,payerId:1}],
};
test("product velocity excludes cancelled and future sales, net restocked returns, and estimates real recent costs",()=>{
  const r=calculateSupplyPlan(data,options);
  const product=r.products.find(row=>row.id===1);
  assert.equal(product.recentUnits,7);
  assert.equal(product.recentOrders,3);
  assert.equal(product.rate,.7);
  assert.equal(product.target,7);
  assert.equal(product.suggested,5);
  assert.equal(product.estimatedCost,6000);
  assert.equal(product.costDate,"2026-12-20");
  assert.equal(product.urgent,true);
  const unsold=r.products.find(row=>row.id===2);
  assert.equal(unsold.rate,null);
  assert.equal(unsold.daysLeft,null);
  assert.equal(unsold.suggested,3);
  assert.equal(unsold.estimatedCost,null);
});
test("material forecasts retain consumed cancellations, use seller defaults for sparse data and reserve pending plans",()=>{
  const r=calculateSupplyPlan(data,options);
  assert.equal(r.trackedPackOrders,2);
  assert.equal(r.pendingOrders,1);
  const box=r.packaging.find(row=>row.id===10);
  assert.equal(box.recentUnits,3);
  assert.equal(box.pricedStock,2);
  assert.equal(box.unpricedStock,3);
  assert.equal(box.reserved,4);
  assert.equal(box.available,0);
  assert.equal(box.shortfall,2);
  assert.equal(box.rate,.8); // tracked Fırat box2 + Mert default box1 + pending box4 + cancelled box1
  assert.equal(box.target,8);
  assert.equal(box.suggested,10);
  assert.equal(box.estimatedCost,1000);
  assert.equal(box.source,"mixed");
  const sticker=r.packaging.find(row=>row.id===11);
  assert.equal(sticker.rate,.1);
  assert.equal(sticker.suggested,1);
  assert.equal(sticker.estimatedCost,null);
  assert.ok(r.unknownRows>=2);
  assert.equal(r.knownCost,r.productTotals.knownCost+r.packagingTotals.knownCost);
});
test("no orders means no invented daily rate, minimum stock is explicit, unknown prices remain unknown",()=>{
  const r=calculateSupplyPlan({...data,orders:[],packagingPurchases:[]},options);
  assert.equal(r.products[0].rate,null);
  const b=r.packaging.find(row=>row.id===10);
  assert.equal(b.source,"none");
  assert.equal(b.rate,null); assert.equal(b.suggested,2); assert.equal(b.estimatedCost,null);
  assert.throws(()=>calculateSupplyPlan(data,{...options,windowDays:0}),RangeError);
});
