import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateWeeklyClosing, weekWindow, mondayOf, todayInIstanbul } from "../lib/shop-weekly-closing.ts";
import { calculatePartnership } from "../lib/shop-partnership.ts";
import { periodSummary } from "../lib/shop-analytics.ts";

const line=(id)=>({lineId:id,lotId:1,purchaseId:1,productId:1,productName:"Oyuncak",quantity:1,agreedPrice:20000,unitCost:10000,firstPartnerShare:50});
const sale=(id,date,extra={})=>({id,date,status:"packed",platform:"Dolap",reference:`REF-${id}`,gross:20000,cost:10000,expectedReceipt:19000,platformFee:1000,shipping:0,packing:0,receiptDate:null,receiptAmount:null,recipientId:null,lines:[line(id)],...extra});
const state={users:[{id:1,name:"Fırat"},{id:2,name:"Mert"}],products:[{id:1,name:"Oyuncak",stock:3,dolapListPrice:20000,gardropsListPrice:20000}],settings:{defaultPacking:0},
  purchases:[{id:1,date:"2026-11-20",total:100000,openingPayerId:1,payerId:null,paymentDate:null,payments:[],lines:[{productId:1,quantity:10,usedQuantity:7,unitCost:10000,firstPartnerShare:50}]}],
  packagingPurchases:[{id:1,materialId:1,date:"2026-12-21",quantity:100,remaining:99,totalCost:80000,remainingCost:79200,payerId:2}],
  packagingMaterials:[{id:1,name:"Kutu",quantity:99,perOrder:1}],
  orders:[
    sale(1,"2026-12-13",{receiptDate:"2026-12-17",receiptAmount:19000,recipientId:2}),
    sale(2,"2026-12-10",{receiptDate:"2026-12-22",receiptAmount:19000,recipientId:2,reference:"",packing:800,packagingSelection:[{materialId:1,quantity:1}],packagingPackedDate:"2026-12-21",packagingAllocations:[{materialId:1,lotId:1,quantity:1,cost:800,payerId:2,date:"2026-12-21"}],refunds:[{lineId:2,productId:1,date:"2026-12-23",quantity:1,restocked:0,amount:2000}]}),
    sale(3,"2026-12-22",{status:"pending",reference:"",packing:900}),
    sale(4,"2026-12-01",{reference:""}),
    sale(5,"2026-12-23",{receiptDate:"2026-12-31",receiptAmount:19000,recipientId:1}),
    sale(6,"2026-12-25"),
    sale(7,"2026-12-24",{receiptDate:"2026-12-24",receiptAmount:19000,recipientId:2}),
  ],expenses:[{date:"2026-12-22",amount:1000,payerId:2,firstPartnerShare:50}],
  cash:[{id:1,kind:"receipt",date:"2026-12-17",amount:19000,memberId:2},
    {id:2,kind:"receipt",date:"2026-12-22",amount:19000,memberId:2},
    {id:2,kind:"refund",date:"2026-12-23",amount:-2000,memberId:2},
    {id:1,kind:"packaging-purchase",date:"2026-12-21",amount:-80000,memberId:2},
    {id:9,kind:"purchase",date:"2026-12-22",amount:-30000,memberId:1},
    {id:1,kind:"expense",date:"2026-12-22",amount:-1000,memberId:2},
    {id:5,kind:"receipt",date:"2026-12-31",amount:19000,memberId:1}],
  partnerTransfers:[{id:1,senderId:2,recipientId:1,date:"2026-12-23",amount:5000,note:"Transfer",allocations:[{orderId:1,amount:4000}]}]};

test("Istanbul business date, Monday-Sunday and WTD cut-off are correct across year",()=>{
  assert.equal(todayInIstanbul(new Date("2026-12-31T22:00:00Z")),"2027-01-01");
  assert.equal(mondayOf("2027-01-01"),"2026-12-28");
  assert.deepEqual(weekWindow("2027-01-01","2027-01-01"),{start:"2026-12-28",end:"2027-01-03",through:"2027-01-01",previousDay:"2026-12-27",partial:true,current:true,days:5});
  assert.equal(weekWindow("2026-12-15","2026-12-24").through,"2026-12-20");
  assert.equal(weekWindow("2027-01-08","2026-12-24").start,"2026-12-21");
});

test("cash and partner report reconcile to source calculators while separating packaging purchase from consumption",()=>{
  const report=calculateWeeklyClosing(state,"2026-12-24","2026-12-24");
  assert.deepEqual(report.summary,periodSummary(state,"2026-12-21","2026-12-24"));
  assert.equal(report.ledger.firstBalance,calculatePartnership(state,"2026-12-21","2026-12-24").firstBalance);
  assert.equal(report.prior.firstBalance,calculatePartnership(state,"2026-12-20","2026-12-20").firstBalance);
  assert.equal(report.balanceDelta,report.ledger.firstBalance-report.prior.firstBalance);
  assert.equal(report.actual.receiptGross,19000);
  assert.equal(report.actual.refunds,2000);
  assert.equal(report.summary.collected,17000);
  assert.equal(report.actual.stockPurchaseCash,30000);
  assert.equal(report.actual.packagingPurchaseCash,80000);
  assert.equal(report.actual.actualPackaging,800);
  assert.equal(report.actual.generalExpenses,1000);
  assert.equal(report.actual.netCash,-94000);
  assert.deepEqual(report.cashByPerson.map(p=>p.externalNet),[-30000,-64000]);
  assert.deepEqual(report.cashByPerson.map(p=>p.afterTransfers),[-25000,-69000]);
  assert.equal(report.currentStock.units,3);
  assert.equal(report.currentStock.cost,30000);
  assert.equal(report.currentStock.packagingCapital,79200);
  assert.equal(report.transferTotal,5000);
  assert.deepEqual(report.unmatchedTransfers.map(t=>t.unmatched),[1000]);
});

test("pending, reviews and actual receipt dates honor the selected cutoff",()=>{
  const report=calculateWeeklyClosing(state,"2026-12-24","2026-12-24");
  assert.deepEqual(report.pending.map(o=>o.id),[4,3,5]);
  assert.equal(report.pendingTotal,57000);
  assert.deepEqual(report.olderPending.map(o=>o.id),[4]);
  assert.deepEqual(report.lateReceipts.map(o=>o.id),[2]);
  assert.deepEqual(report.missingReferences.map(o=>o.id),[2,3,4]);
  assert.deepEqual(report.cashReceiptMismatch,[7]);
  assert.deepEqual(report.payerReviews.find(o=>o.id===3)?.reasons,["Eski/manuel paketleme tutarı: ödeyen kaydı yok"]);
});