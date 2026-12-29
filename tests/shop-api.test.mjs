import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { handleShopRequest, ShopError } from "../lib/shop-api.ts";

test("protects state, mutations, and CSV with individual app sessions", async () => {
  const members = new Map();
  const sessions = new Map();
  const writes = [];
  const env = {
    secureCookies: true,
    setupToken: "isolated-test-setup-key-never-use-in-production",
    async rpc(group, { p_action, p_data, p_actor }) {
      if(group==="idempotency_replay")return {found:false};
      if(group==="idempotent_write"){group=p_data.group;p_data=p_data.payload;}
      if (group === "write") {
        writes.push({ action: p_action, actorId: p_actor, ...p_data });
        return { ok: true, id: writes.length };
      }
      if (group === "read") {
        return {
          users: [...members.values()].map(({ id, username, name }) => ({ id, username, name })),
          orders: [], stock: [],
          expenses: [{ date: "2026-11-15", category: "Kutu", note: "＝2+2", amount: 150, payerId: 1, actorId: 2 }],
        };
      }
      switch (p_action) {
        case "session":
          return { needsSetup: members.size === 0, user: sessions.get(p_data.tokenHash) ?? null };
        case "setup": {
          if (members.size) throw new ShopError(409, "Recorded");
          p_data.users.forEach((user, index) => members.set(user.username, { id: index + 1, ...user }));
          const { id, username, name } = members.values().next().value;
          const signedIn = { id, username, name };
          sessions.set(p_data.tokenHash, signedIn);
          return signedIn;
        }
        case "limit": return { allowed: true };
        case "credentials": return members.get(p_data.username) ?? null;
        case "login": {
          const { id, username, name } = [...members.values()].find((member) => member.id === p_data.id);
          const signedIn = { id, username, name };
          sessions.set(p_data.tokenHash, signedIn);
          return signedIn;
        }
        case "clear-limit": return {};
        case "logout": sessions.delete(p_data.tokenHash); return {};
        default: throw new Error("Unexpected RPC " + p_action);
      }
    },
  };
  const call = (action, { body, cookie, origin = "https://shop.example" } = {}) => {
    const url = new URL("/api/" + action, "https://shop.example");
    const request = new Request(url, {
      method: body ? "POST" : "GET",
      headers: { ...(body && { "Content-Type": "application/json", Origin: origin, "Idempotency-Key":randomUUID() }), ...(cookie && { Cookie: cookie }) },
      body: body && JSON.stringify(body),
    });
    return handleShopRequest(request, url.pathname.split("/").at(-1), env);
  };

  assert.deepEqual(await (await call("session")).json(), { needsSetup: true, user: null });
  assert.equal((await call("export?kind=expenses")).status, 401);
  assert.equal((await call("product", { body: {} })).status, 401);
  const users = [
    { name: "Bir", username: "bir", password: "pass-phrase-first" },
    { name: "İki", username: "iki", password: "pass-phrase-second" },
  ];
  assert.equal((await call("setup", { body: { token: "incorrect", users } })).status, 403);
  const setup = await call("setup", { body: { token: env.setupToken, users } });
  assert.equal(setup.status, 200);
  const firstCookie = setup.headers.get("set-cookie");
  assert.match(firstCookie, /^__Host-squishy_session=.*HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+; Secure$/);
  assert.notEqual([...members.values()][0].passwordHash, users[0].password);
  assert.equal((await call("login", { body: { ...users[1], password: "wrong" } })).status, 401);
  const login = await call("login", { body: users[1] });
  assert.equal(login.status, 200);
  const secondCookie = login.headers.get("set-cookie").split(";")[0];
  assert.notEqual(firstCookie.split(";")[0], secondCookie);
  const actualFirstCookie = firstCookie.split(";")[0];
  assert.equal((await call("expense", { cookie: secondCookie, origin: "https://outside.example", body: {} })).status, 403);
  const expense = { category: "Kutu", date: "2026-11-15", amount: 150, payerId: 1, actorId: 9 };
  assert.equal((await call("expense", { cookie: secondCookie, body: expense })).status, 200);
  assert.equal(writes[0].actorId, 2);
  const orderStatus = { id: 5, revision:0, status: "returned", date: "2026-11-15", returns: [{ productId: 2, quantity: 1 }] };
  assert.equal((await call("order-status", { cookie: secondCookie, body: orderStatus })).status, 200);
  assert.deepEqual(writes[1].returns, orderStatus.returns);
  const freight = { id: 5, revision: 1, date: "2026-11-15", returnShippingAmount: 5099, returnShippingPayerId: 2, returnShippingShare: 50 };
  assert.equal((await call("order-return-shipping", { cookie: secondCookie, body: { ...freight, returnShippingPayerId: null } })).status, 400);
  assert.equal((await call("order-return-shipping", { cookie: secondCookie, body: { ...freight, returnShippingShare: 101 } })).status, 400);
  assert.equal((await call("order-return-shipping", { cookie: secondCookie, body: freight })).status, 200);
  assert.equal(writes.at(-1).returnShippingAmount, 5099);
  assert.equal(writes.at(-1).returnShippingPayerId, 2);
  assert.equal(writes.at(-1).returnShippingShare, 50);
  const unpacks = { id: 5, revision: 2, status: "pending", date: "2026-11-15" };
  assert.equal((await call("order-status", { cookie: secondCookie, body: unpacks })).status, 200);
  assert.equal(writes.at(-1).status, "pending");
  assert.equal(writes.at(-1).revision, 2);
  assert.equal((await call("order-status", { cookie: secondCookie, body: { ...unpacks, revision: undefined } })).status, 400);
  assert.equal((await call("purchase", { cookie: actualFirstCookie, body: { name: "Koli", date: "2026-11-15", total: 2,
    lines: [{ productId: 1, quantity: 1, unitCost: 1 }] } })).status, 400);

  const report = await call("export?kind=expenses&from=2026-11-01&to=2026-11-30", { cookie: secondCookie });
  assert.equal(report.status, 200);
  const csv = await report.text();
  assert.match(csv, /"15\.11\.2026";"Kutu";"1,50";"Bir";"İki";"'＝2\+2"/u);
  const empty = await call("export?kind=expenses&from=2026-12-01", { cookie: secondCookie });
  assert.doesNotMatch(await empty.text(), /Kutu/);
  assert.equal((await call("logout", { cookie: actualFirstCookie, body: {} })).status, 200);
  assert.equal((await call("state", { cookie: actualFirstCookie })).status, 401);
  assert.equal((await call("state", { cookie: secondCookie })).status, 200);
});

test("transfer matching validates actual receivables without changing the transfer", async () => {
  const { prepareTransferAllocation } = await import("../lib/shop-transfer-integrity.ts");
  const day="2026-12-01";
  const sale={id:7,date:day,status:"packed",shipping:0,packing:1000,platformFee:0,
    receiptDate:day,receiptAmount:20000,recipientId:2,
    lines:[{productId:1,productName:"Test",purchaseId:1,lotId:1,lineId:1,quantity:1,agreedPrice:20000,unitCost:10000,firstPartnerShare:50}]};
  const original={id:3,senderId:2,recipientId:1,date:day,amount:16000,note:"",allocations:[{amount:2000,orderId:7}]};
  const another={id:4,senderId:2,recipientId:1,date:day,amount:3000,note:"",allocations:[{orderId:7,amount:3000}]};
  const state={users:[{id:1},{id:2}],orders:[sale],purchases:[{id:1,payerId:1,paymentDate:day,total:10000}],cash:[],expenses:[],partnerTransfers:[original,another]};
  const input={id:3,expectedAllocations:[{orderId:7,amount:2000}],allocations:[{orderId:7,amount:12000}]};
  const proof=prepareTransferAllocation(state,input);
  assert.deepEqual(proof.allocationLimits,[{orderId:7,total:15000,eligibleDate:day}]);
  assert.deepEqual(original.allocations,[{amount:2000,orderId:7}]);
  assert.throws(()=>prepareTransferAllocation(state,{...input,allocations:[{orderId:7,amount:12001}]}));
  assert.throws(()=>prepareTransferAllocation(state,{...input,expectedAllocations:[]}));
  assert.deepEqual(prepareTransferAllocation(state,{...input,allocations:[]}).allocationLimits,[]);
  assert.throws(()=>prepareTransferAllocation(state,{senderId:1,recipientId:2,date:day,amount:2000,allocations:[{orderId:7,amount:2000}]}));
  assert.throws(()=>prepareTransferAllocation(state,{senderId:2,recipientId:1,date:"2026-11-30",amount:2000,allocations:[{orderId:7,amount:2000}]}));
  const refunded={...state,orders:[{...sale,refunds:[{lineId:1,productId:1,date:"2026-12-02",quantity:1,restocked:0,amount:6000}]}]};
  assert.throws(()=>prepareTransferAllocation(refunded,input));
  const latePaid={...state,purchases:[{id:1,payerId:1,paymentDate:"2026-12-02",total:10000}]};
  assert.throws(()=>prepareTransferAllocation(latePaid,input));
});

test("packaging purchases and explicit per-sale plans validate independently of legacy packing", async () => {
  const writes=[];
  const env={secureCookies:false,async rpc(group,{p_action,p_data}) {
    if(group==="auth"&&p_action==="session") return {user:{id:1}};
    if(group==="idempotency_replay")return {found:false};
    if(group==="idempotent_write"){group=p_data.group;p_data=p_data.payload;}
    writes.push({group,p_action,p_data});return {ok:true};
  }};
  const call=(action,body)=>handleShopRequest(new Request("http://shop.test/api/"+action,{method:"POST",
    headers:{"Content-Type":"application/json",Origin:"http://shop.test",Cookie:"squishy_session="+"a".repeat(43),"Idempotency-Key":randomUUID()},
    body:JSON.stringify(body)}),action,env);
  const p={materialId:1,quantity:8,totalCost:6400,payerId:2,date:"2026-12-01",note:"bulk"};
  assert.equal((await call("packaging-purchase",p)).status,200);
  assert.equal(writes[0].group,"inventory_write");assert.deepEqual(writes[0].p_data,p);
  assert.equal((await call("packaging-purchase",{...p,totalCost:0})).status,400);
  const order={platform:"Dolap",date:"2026-12-01",sellerId:1,platformFee:0,shipping:0,
    lines:[{productId:1,quantity:1,agreedPrice:10000}],packagingSelection:[],packing:0};
  assert.equal((await call("order-by-seller",order)).status,200);
  assert.deepEqual(writes[1].p_data.packagingSelection,[]);
  assert.equal(writes[1].p_data.packingPayerId,null);
  assert.equal((await call("order-by-seller",{...order,packagingSelection:[{materialId:1,quantity:1},{materialId:1,quantity:2}]})).status,400);
  assert.equal((await call("order-by-seller",{...order,packagingSelection:[{materialId:1,quantity:0}]})).status,400);
  assert.equal((await call("order-by-seller",{...order,packagingSelection:undefined,packing:500,packingPayerId:1})).status,200);
  assert.equal(writes[2].p_data.packagingSelection,undefined);
  assert.equal(writes[2].p_data.packingPayerId,1);
});

test("financial requests require a UUID, committed retries replay, payload mismatch is rejected", async()=>{
 const saved=new Map();let writes=0;let replayReads=0;
 const env={secureCookies:false,async rpc(group,{p_action,p_actor,p_data}){
   if(group==="auth"&&p_action==="session")return {user:{id:1}};
   const key=p_actor+":"+p_data.requestId;
   if(group==="idempotency_replay"){
     replayReads++;
     const prior=saved.get(key);
     if(!prior)return {found:false};
     if(prior.action!==p_action||prior.hash!==p_data.payloadHash)throw new ShopError(409,"Key mismatch");
     return {found:true,result:prior.result};
   }
   if(group==="idempotent_write"){
     const prior=saved.get(key);
     if(prior)return prior.result;
     assert.equal(p_data.group,"inventory_write");
     const result={ok:true,id:++writes};
     saved.set(key,{action:p_action,hash:p_data.payloadHash,result});
     return result;
   }
   throw Error("Unexpected "+group);
 }};
 const payload={materialId:1,quantity:5,totalCost:500,payerId:1,date:"2026-12-01",note:"fixture"};
 const call=(requestId,body=payload,action="packaging-purchase")=>handleShopRequest(new Request("http://shop.test/api/"+action,{method:"POST",
   headers:{"Content-Type":"application/json",Origin:"http://shop.test",Cookie:"squishy_session="+"a".repeat(43),...(requestId==null?{}:{"Idempotency-Key":requestId})},
   body:JSON.stringify(body)}),action,env);
 assert.equal((await call(null)).status,409);
 assert.equal((await call("bad")).status,400);
 assert.equal(writes,0);
 const id=randomUUID();
 const first=await call(id);assert.equal(first.status,200);
 const firstResult=await first.json();
 const retry=await call(id,Object.fromEntries(Object.entries(payload).reverse()));
 assert.equal(retry.status,200);assert.deepEqual(await retry.json(),firstResult);
 assert.equal(writes,1);
 assert.equal((await call(id,{...payload,totalCost:600})).status,409);
 assert.equal((await call(id,payload,"expense")).status,409);
 assert.equal(writes,1);assert.ok(replayReads>=4);
 // A distinct confirmed intent with identical data is permitted.
 assert.equal((await call(randomUUID())).status,200);
 assert.equal(writes,2);
});

test("browser pending intent keys are stable across object ordering and scoped to actor",async()=>{
 const {pendingRequestId,clearPendingRequest,canonicalJson,requestIdPattern}=await import("../lib/shop-idempotency.ts");
 const a=await pendingRequestId(1,"order",{platform:"Dolap",lines:[{quantity:1,productId:5}]});
 const second=await pendingRequestId(1,"order",{lines:[{productId:5,quantity:1}],platform:"Dolap"});
 assert.equal(a.id,second.id);
 assert.equal(a.key,second.key);
 assert.ok(requestIdPattern.test(a.id));
 assert.equal(canonicalJson({b:2,a:1}),canonicalJson({a:1,b:2}));
 const other=await pendingRequestId(2,"order",{platform:"Dolap",lines:[{quantity:1,productId:5}]});
 assert.notEqual(other.id,a.id);
 assert.notEqual(other.key,a.key);
 const different=await pendingRequestId(1,"order",{platform:"Dolap",lines:[{quantity:2,productId:5}]});
 assert.notEqual(different.id,a.id);
 clearPendingRequest(a.key,a.id);
 const intentional=await pendingRequestId(1,"order",{platform:"Dolap",lines:[{quantity:1,productId:5}]});
 assert.notEqual(intentional.id,a.id);
 clearPendingRequest(intentional.key,intentional.id);
 clearPendingRequest(other.key,other.id);
 clearPendingRequest(different.key,different.id);
});
