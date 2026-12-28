import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateSmartPrice, pricingRateEvidence, remainingProductCost } from "../lib/shop-smart-pricing.ts";
import { packagingDefaults, estimatePackagingRecipe, estimateSellerPackagingDefaults } from "../lib/shop-packaging.ts";
import { calculateStockValue, historicalStockRates, stockReceiptHistory } from "../lib/shop-stock-value.ts";
const data = {
 users: [{id:1,name:"Fırat"},{id:2,name:"Mert"}],
 products: [{id:1,name:"A",stock:2,dolapListPrice:20000,gardropsListPrice:18000},{id:2,name:"B",stock:1,dolapListPrice:0,gardropsListPrice:20000}],
 purchases: [{total:30000,payerId:1,paymentDate:"2026-01-01",payments:[{payerId:1,amount:30000}],lines:[{productId:1,quantity:3,usedQuantity:1,unitCost:10000,ownerId:1,firstPartnerShare:50}]},{total:7000,payerId:null,paymentDate:null,payments:[{payerId:2,amount:3500}],lines:[{productId:2,quantity:1,usedQuantity:0,unitCost:7000,ownerId:null,firstPartnerShare:50}]}],
 orders: [{platform:"Dolap",status:"packed",gross:10000,receiptAmount:8000,receiptDate:"2026-01-02",shipping:500,shippingPayerId:1},{platform:"Dolap",status:"packed",gross:10000,receiptAmount:5000,receiptDate:"2026-01-02",shipping:0,refunds:[{}]}],settings:{defaultPacking:500}
};
test("remaining cost, ownership/payer, partial listing and separate platform alternatives", () => {
 const value = calculateStockValue(data,{Dolap:10,Gardrops:20,shipping:{Dolap:0,Gardrops:0},packing:500});
 assert.equal(value.units,3);
 assert.equal(value.cost,27000);
 assert.equal(value.recordedPaid,23500);
 assert.equal(value.payers.find(p=>p.name==="Ödenmemiş").amount,3500);
 assert.equal(value.projections.Dolap.gross,40000);
 assert.equal(value.projections.Dolap.missingUnits,1);
 assert.equal(value.projections.Dolap.profit,15000);
 assert.equal(value.projections.Gardrops.gross,56000);
 assert.equal(value.projections.Gardrops.net,43300);
 assert.equal(value.projections.Gardrops.profit,16300);
 assert.equal(value.unmatched,0);
 assert.equal(value.owners.find(p=>p.name==="Fırat").cost,20000);
});
test("historical rate excludes refunded orders and counts external shipping; unknown assumptions stay unknown", () => {
 assert.deepEqual(historicalStockRates(data), {Dolap:{count:1,rate:25},Gardrops:{count:0,rate:null}});
 const value=calculateStockValue(data,{Dolap:null,Gardrops:20,packing:null});
 assert.equal(value.projections.Dolap.net,null);
 assert.equal(value.projections.Gardrops.profit,null);
});

test("explicit shared ownership is distinct from a legacy custom profit share", () => {
 const fixture = structuredClone(data);
 fixture.purchases[1].lines[0].firstPartnerShare = 35;
 const assumptions = {Dolap:10,Gardrops:20,shipping:{Dolap:0,Gardrops:0},packing:500};
 const legacy = calculateStockValue(fixture,assumptions);
 assert.match(legacy.owners.find(row=>row.units===1).name,/Eski kayıt.*%35.*sahip belirsiz/);
 fixture.purchases[1].lines[0].ownershipKind = "shared";
 const shared = calculateStockValue(fixture,assumptions);
 assert.equal(shared.owners.find(row=>row.units===1).name,"Ortak (kâr payı %35)");
 assert.equal(shared.cost,legacy.cost);
 assert.deepEqual(shared.payers,legacy.payers);
});

test("product-specific receipts reconcile mixed baskets, sparse history falls back, packing and external shipping are separate",()=>{
 const fixture={
  users:[{id:1,name:"A"}],
  products:[{id:1,name:"Fruit",stock:2,dolapListPrice:45000,gardropsListPrice:40000}],
  purchases:[{total:29000,payerId:1,paymentDate:"2026-01-01",payments:[{payerId:1,amount:29000}],lines:[{productId:1,quantity:2,usedQuantity:0,unitCost:14500,ownerId:1,firstPartnerShare:100}]}],
  orders:[
   {platform:"Dolap",status:"packed",gross:45000,receiptAmount:33500,receiptDate:"2026-01-02",shipping:0,netAfterShipping:33500,lines:[{productId:1,quantity:1,agreedPrice:45000}]},
   {platform:"Dolap",status:"packed",gross:60000,receiptAmount:45000,receiptDate:"2026-01-03",shipping:3000,netAfterShipping:42000,shippingPayerId:1,lines:[{productId:1,quantity:1,agreedPrice:40000},{productId:2,quantity:1,agreedPrice:20000}]},
   {platform:"Dolap",status:"packed",gross:45000,receiptAmount:0,receiptDate:"2026-01-04",shipping:0,refunds:[{}],lines:[{productId:1,quantity:1,agreedPrice:45000}]},
   {platform:"Gardrops",status:"packed",gross:40000,receiptAmount:40000,receiptDate:"2026-01-02",shipping:0,netAfterShipping:40000,lines:[{productId:1,quantity:1,agreedPrice:40000}]},
   {platform:"Gardrops",status:"packed",gross:40000,receiptAmount:20000,receiptDate:"2026-01-03",shipping:0,netAfterShipping:20000,lines:[{productId:2,quantity:1,agreedPrice:40000}]},
   {platform:"Gardrops",status:"cancelled",gross:40000,receiptAmount:1000,receiptDate:"2026-01-04",shipping:0,lines:[{productId:1,quantity:1,agreedPrice:40000}]}
  ],settings:{defaultPacking:1000}
 };
 const history=stockReceiptHistory(fixture);
 assert.equal(history.products.get(1).Dolap.averageReceipt,31750);
 assert.equal(history.products.get(1).Dolap.count,2);
 assert.equal(history.products.get(1).Dolap.mixedCount,1);
 const result=calculateStockValue(fixture,{Dolap:null,Gardrops:null,packing:1000});
 const row=result.rows[0];
 assert.equal(row.platforms.Dolap.deduction.source,"product");
 assert.equal(row.platforms.Dolap.shipping.source,"product");
 assert.equal(row.platforms.Dolap.unitReceipt,33618);
 assert.equal(row.platforms.Dolap.unitShipping,1059);
 assert.equal(row.platforms.Dolap.unitProfit,17059);
 assert.equal(row.platforms.Dolap.profit,34118);
 assert.equal(row.platforms.Gardrops.history.averageReceipt,40000);
 assert.equal(row.platforms.Gardrops.deduction.source,"platform");
 assert.equal(row.platforms.Gardrops.unitReceipt,30000);
 assert.equal(row.platforms.Gardrops.unitProfit,14500);
 assert.equal(result.ownerProjections[0].platforms.Dolap.profit,34118);
 const override=calculateStockValue(fixture,{Dolap:10,Gardrops:null,shipping:{Dolap:0},packing:1000});
 assert.equal(override.rows[0].platforms.Dolap.unitReceipt,40500);
 assert.equal(override.rows[0].platforms.Dolap.unitShipping,0);
 assert.equal(override.rows[0].platforms.Dolap.deduction.source,"manual");
 assert.equal(calculateStockValue(fixture,{Dolap:NaN,Gardrops:null,packing:1000}).rows[0].platforms.Dolap.receipt,null);
 const noValidHistory=structuredClone(fixture);
 noValidHistory.orders=[];
 assert.equal(calculateStockValue(noValidHistory,{Dolap:null,Gardrops:null,packing:1000}).rows[0].platforms.Dolap.profit,null);
});

test("partner projection returns capital to actual payer, splits shared profit, and reconciles uncertain ownership",()=>{
 const line=(ownerId,ownershipKind,firstPartnerShare)=>({productId:1,quantity:1,usedQuantity:0,unitCost:10000,ownerId,ownershipKind,firstPartnerShare});
 const purchase=(lines,payments)=>({total:10000,payerId:null,paymentDate:null,payments,lines});
 const fixture={
  users:[{id:2,name:"Mert"},{id:1,name:"Fırat"}],
  products:[{id:1,name:"Product",stock:6,dolapListPrice:20000,gardropsListPrice:20000}],
  purchases:[
   purchase([line(1,"personal",50)],[{payerId:2,amount:10000}]),
   purchase([line(2,"personal",50)],[{payerId:1,amount:10000}]),
   purchase([line(null,"shared",30)],[{payerId:1,amount:10000}]),
   purchase([line(null,"legacy",50)],[{payerId:1,amount:6000},{payerId:2,amount:4000}]),
   purchase([line(null,"legacy",0)],[{payerId:1,amount:10000}]),
   purchase([line(null,"shared",50)],[])
  ],orders:[],settings:{defaultPacking:1000}
 };
 const value=calculateStockValue(fixture,{Dolap:10,Gardrops:10,shipping:{Dolap:0,Gardrops:0},packing:1000});
 const s=value.partnerScenarios.Dolap;
 assert.equal(s.estimatedNet,102000);
 assert.equal(s.estimatedProfit,42000);
 assert.equal(s.personalUnits,2);
 assert.equal(s.commonUnits,3);
 assert.equal(s.legacySharedUnits,1);
 assert.equal(s.unknownOwnerUnits,1);
 assert.deepEqual(s.partners[0].personal,{capital:10000,profit:7000,total:17000});
 assert.deepEqual(s.partners[0].common,{capital:16000,profit:9100,total:25100});
 assert.deepEqual(s.partners[0].unknown,{capital:10000,profit:0,total:10000});
 assert.deepEqual(s.partners[0].combined,{capital:36000,profit:16100,total:52100});
 assert.deepEqual(s.partners[1].combined,{capital:14000,profit:18900,total:32900});
 assert.deepEqual(s.unassigned.combined,{capital:10000,profit:7000,total:17000});
 assert.equal(s.reconciliationDifference,0);
 assert.equal(s.estimatedNet,value.projections.Dolap.net);
 const missing=calculateStockValue(fixture,{Dolap:null,Gardrops:10,shipping:{Dolap:0,Gardrops:0},packing:1000});
 assert.equal(missing.partnerScenarios.Dolap.unestimatedUnits,6);
 assert.equal(missing.partnerScenarios.Dolap.estimatedUnits,0);
 const loss=calculateStockValue(fixture,{Dolap:90,Gardrops:10,shipping:{Dolap:0,Gardrops:0},packing:1000});
 assert.equal(loss.partnerScenarios.Dolap.reconciliationDifference,0);
 assert.equal(loss.partnerScenarios.Dolap.estimatedProfit,-54000);
});

test("seller packaging defaults, FIFO priced lots and actual payer costs",()=>{
 const materials=[{id:1,name:"Kutu",quantity:5,perOrder:1},{id:2,name:"Kartvizit",quantity:5,perOrder:0},{id:3,name:"Sticker",quantity:5,perOrder:2},{id:4,name:"Diğer",quantity:4,perOrder:1}];
 const users=[{id:2,name:"Mert"},{id:1,name:"Fırat"}];
 const lots=[
  {id:2,materialId:1,date:"2026-12-02",quantity:2,remaining:2,totalCost:400,remainingCost:400,payerId:2},
  {id:1,materialId:1,date:"2026-12-01",quantity:3,remaining:1,totalCost:301,remainingCost:101,payerId:1},
  {id:3,materialId:2,date:"2026-12-01",quantity:4,remaining:4,totalCost:100,remainingCost:100,payerId:2},
  {id:4,materialId:3,date:"2026-12-01",quantity:5,remaining:5,totalCost:25,remainingCost:25,payerId:1}
 ];
 assert.deepEqual(packagingDefaults(materials,1,users),[{materialId:1,quantity:1}]);
 assert.deepEqual(packagingDefaults(materials,2,users),[{materialId:1,quantity:1},{materialId:2,quantity:1},{materialId:3,quantity:2}]);
 assert.equal(estimatePackagingRecipe(materials,lots,packagingDefaults(materials,1,users)).totalCost,101);
 const mert=estimatePackagingRecipe(materials,lots,packagingDefaults(materials,2,users));
 assert.equal(mert.totalCost,136);
 assert.deepEqual(mert.payers,[{payerId:1,amount:111},{payerId:2,amount:25}]);
 const fifo=estimatePackagingRecipe(materials,lots,[{materialId:1,quantity:2}]);
 assert.equal(fifo.totalCost,301);
 assert.deepEqual(fifo.payers,[{payerId:1,amount:101},{payerId:2,amount:200}]);
 const presets=estimateSellerPackagingDefaults(materials,lots,users,1000);
 assert.deepEqual(presets.map(p=>[p.name,p.unitCost,p.cost]),[["Fırat",101,101],["Mert",136,136]]);
 const fallback=estimateSellerPackagingDefaults(materials.map(m=>({...m,quantity:0})),[],users,1000);
 assert.deepEqual(fallback.map(p=>[p.name,p.unitCost,p.cost]),[["Fırat",null,1000],["Mert",null,1000]]);
 const unpriced=estimatePackagingRecipe(materials,lots,[{materialId:1,quantity:4}]);
 assert.equal(unpriced.totalCost,null);
 assert.equal(unpriced.knownCost,501);
 assert.equal(unpriced.missingQuantity,1);
 assert.equal(unpriced.lines[0].availableQuantity,5);
 assert.equal(estimatePackagingRecipe(materials,lots,[{materialId:1,quantity:2}],"2026-12-01").totalCost,null);
 assert.equal(estimatePackagingRecipe(materials,lots,[{materialId:1,quantity:-1}]).totalCost,null);
});
test("per-seller packaging costs aggregate product and partner projections consistently",()=>{
 const fixture=structuredClone(data);
 fixture.purchases[0].lines[0].ownerId=1;
 fixture.purchases[1].lines[0].ownerId=null;
 fixture.purchases[1].lines[0].ownershipKind="shared";
 const result=calculateStockValue(fixture,{Dolap:0,Gardrops:0,shipping:{Dolap:0,Gardrops:0},packing:1000,packingByOwner:{1:300},packingCommon:800});
 assert.equal(result.rows.find(r=>r.id===1).platforms.Gardrops.packing,600);
 assert.equal(result.rows.find(r=>r.id===2).platforms.Gardrops.packing,800);
 assert.equal(result.projections.Gardrops.packing,1400);
 assert.equal(result.partnerScenarios.Gardrops.reconciliationDifference,0);
 assert.equal(result.partnerScenarios.Gardrops.estimatedNet,result.projections.Gardrops.net);
 assert.equal(result.ownerProjections[0].platforms.Gardrops.profit,15400);
});

test("cost-based price floors cover expenses and target net profit or margin",()=>{
 const base={cost:14500,packing:1000,deductionRate:25,shippingRate:5,offer:45000};
 const fixed=calculateSmartPrice({...base,goal:{kind:"profit",amount:10000}});
 assert.equal(fixed.breakEven,22200);
 assert.equal(fixed.targetPrice,36500);
 assert.equal(fixed.targetEstimate.meetsGoal,true);
 assert.equal(fixed.offerEstimate.receipt,33750);
 assert.equal(fixed.offerEstimate.externalShipping,2250);
 assert.equal(fixed.offerEstimate.profit,16000);
 assert.equal(calculateSmartPrice({...base,goal:{kind:"margin",percent:30}}).targetPrice,38800);
 assert.equal(calculateSmartPrice({...base,goal:{kind:"margin",percent:70}}).targetPrice,null);
 assert.equal(calculateSmartPrice({...base,goal:{kind:"margin",percent:70}}).reason,"margin-impossible");
 assert.equal(calculateSmartPrice({...base,deductionRate:null,goal:{kind:"profit",amount:10000}}).targetPrice,null);
 assert.equal(calculateSmartPrice({...base,deductionRate:95,goal:{kind:"profit",amount:10000}}).breakEven,null);
});
test("pricing evidence chooses product over platform only with enough valid receipts and dates",()=>{
 const fixture=structuredClone(data);
 fixture.orders=[
  {platform:"Dolap",status:"packed",gross:20000,receiptAmount:15000,receiptDate:"2026-01-01",shipping:0,netAfterShipping:15000,lines:[{productId:1,quantity:1,agreedPrice:20000}]},
  {platform:"Dolap",status:"packed",gross:20000,receiptAmount:15000,receiptDate:"2026-01-02",shipping:0,netAfterShipping:15000,lines:[{productId:1,quantity:1,agreedPrice:20000}]},
  {platform:"Dolap",status:"packed",gross:20000,receiptAmount:10000,receiptDate:"2026-01-03",shipping:0,netAfterShipping:10000,lines:[{productId:2,quantity:1,agreedPrice:20000}]},
  {platform:"Dolap",status:"packed",gross:20000,receiptAmount:1,receiptDate:"2026-01-09",shipping:0,refunds:[{}],lines:[{productId:1,quantity:1,agreedPrice:20000}]}
 ];
 const product=pricingRateEvidence(fixture,1).Dolap;
 assert.equal(product.source,"product");
 assert.equal(product.count,2);
 assert.equal(product.from,"2026-01-01");
 assert.equal(product.through,"2026-01-02");
 assert.equal(product.deductionRate,25);
 const sparse=pricingRateEvidence(fixture,2).Dolap;
 assert.equal(sparse.source,"platform");
 assert.equal(sparse.productCount,1);
 assert.equal(sparse.count,3);
 assert.equal(sparse.through,"2026-01-03");
 assert.equal(pricingRateEvidence(fixture,null).Gardrops.source,"unknown");
 assert.deepEqual(remainingProductCost(fixture,1),{units:2,average:10000,min:10000,max:10000});
 assert.equal(remainingProductCost(fixture,null).average,null);
});
