import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateStockValue, historicalStockRates } from "../lib/shop-stock-value.ts";
const data = {
 users: [{id:1,name:"Fırat"},{id:2,name:"Mert"}],
 products: [{id:1,name:"A",stock:2,dolapListPrice:20000,gardropsListPrice:18000},{id:2,name:"B",stock:1,dolapListPrice:0,gardropsListPrice:20000}],
 purchases: [{total:30000,payerId:1,paymentDate:"2026-01-01",payments:[{payerId:1,amount:30000}],lines:[{productId:1,quantity:3,usedQuantity:1,unitCost:10000,ownerId:1,firstPartnerShare:50}]},{total:7000,payerId:null,paymentDate:null,payments:[{payerId:2,amount:3500}],lines:[{productId:2,quantity:1,usedQuantity:0,unitCost:7000,ownerId:null,firstPartnerShare:50}]}],
 orders: [{platform:"Dolap",status:"packed",gross:10000,receiptAmount:8000,receiptDate:"2026-01-02",shipping:500,shippingPayerId:1},{platform:"Dolap",status:"packed",gross:10000,receiptAmount:5000,receiptDate:"2026-01-02",shipping:0,refunds:[{}]}],settings:{defaultPacking:500}
};
test("remaining cost, ownership/payer, partial listing and separate platform alternatives", () => {
 const value = calculateStockValue(data,{Dolap:10,Gardrops:20,packing:500});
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
