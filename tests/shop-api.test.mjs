import assert from "node:assert/strict";
import { test } from "node:test";
import { handleShopRequest, ShopError } from "../lib/shop-api.ts";

test("protects state, mutations, and CSV with individual app sessions", async () => {
  const members = new Map();
  const sessions = new Map();
  const writes = [];
  const env = {
    secureCookies: true,
    setupToken: "isolated-test-setup-key-never-use-in-production",
    async rpc(group, { p_action, p_data, p_actor }) {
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
      headers: { ...(body && { "Content-Type": "application/json", Origin: origin }), ...(cookie && { Cookie: cookie }) },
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
  const orderStatus = { id: 5, status: "returned", date: "2026-11-15", returns: [{ productId: 2, quantity: 1 }] };
  assert.equal((await call("order-status", { cookie: secondCookie, body: orderStatus })).status, 200);
  assert.deepEqual(writes[1].returns, orderStatus.returns);
  const freight = { id: 5, revision: 1, date: "2026-11-15", returnShippingAmount: 5099, returnShippingPayerId: 2, returnShippingShare: 50 };
  assert.equal((await call("order-return-shipping", { cookie: secondCookie, body: { ...freight, returnShippingPayerId: null } })).status, 400);
  assert.equal((await call("order-return-shipping", { cookie: secondCookie, body: { ...freight, returnShippingShare: 101 } })).status, 400);
  assert.equal((await call("order-return-shipping", { cookie: secondCookie, body: freight })).status, 200);
  assert.equal(writes.at(-1).returnShippingAmount, 5099);
  assert.equal(writes.at(-1).returnShippingPayerId, 2);
  assert.equal(writes.at(-1).returnShippingShare, 50);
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
    writes.push({group,p_action,p_data});return {ok:true};
  }};
  const call=(action,body)=>handleShopRequest(new Request("http://shop.test/api/"+action,{method:"POST",
    headers:{"Content-Type":"application/json",Origin:"http://shop.test",Cookie:"squishy_session="+"a".repeat(43)},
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
