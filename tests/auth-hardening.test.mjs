import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, pbkdf2Sync } from "node:crypto";
import { handleShopRequest } from "../lib/shop-api.ts";

const hash = value => createHash("sha256").update(value).digest("hex");
const derive = (password, salt) => pbkdf2Sync(password, Buffer.from(salt,"hex"),600_000,32,"sha256").toString("hex");

test("rate limit spans account, address, pair; success does not clear address budget", async () => {
  const calls = [];
  const env = {secureCookies:true, async rpc(group,{p_action,p_data}) {
    assert.equal(group,"auth");
    calls.push({action:p_action,data:p_data});
    if(p_action==="limit") return {allowed:calls.filter(e=>e.action==="limit").length!==4};
    if(p_action==="credentials") return account;
    if(p_action==="login"){assert.equal(p_data.expectedPasswordHash,account.passwordHash);return {id:1,name:"Test",username:"test"}}
    if(p_action==="clear-limit") return {};
    throw Error("Unexpected action "+p_action);
  }};
  const account={id:1,name:"Test",username:"test",salt:"1".repeat(32),passwordHash:derive("isolated-test-password","1".repeat(32))};
  const call=(username="test")=>handleShopRequest(new Request("https://shop.test/api/login",{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://shop.test","x-vercel-forwarded-for":"192.0.2.1"},body:JSON.stringify({username,password:"isolated-test-password"})}),"login",env);
  assert.equal((await call()).status,200);
  const limits = calls.filter(e=>e.action==="limit").map(e=>e.data);
  assert.deepEqual(limits.map(e=>e.maximum),[60,10,40]);
  assert.ok(limits.every(e=>e.rolling));
  assert.equal(new Set(limits.map(e=>e.key)).size,3);
  assert.deepEqual(calls.filter(e=>e.action==="clear-limit").map(e=>e.data.key),limits.slice(1).map(e=>e.key));
  assert.equal((await call("other")).status,429);
  assert.equal(calls.filter(e=>e.action==="credentials").length,1);
  assert.equal(calls.at(-1).data.key,limits[0].key);
});

test("password change requires current password, rotates session, and logout-all is own account only", async () => {
  const member={id:1,name:"Test",username:"test",salt:"1".repeat(32),passwordHash:derive("isolated-old-password","1".repeat(32))};
  const token="a".repeat(43), other="b".repeat(43), second="c".repeat(43);
  const sessions=new Map([[hash(token),1],[hash(other),1],[hash(second),2]]);
  const calls=[];
  const env={secureCookies:true,async rpc(group,{p_action,p_data}) {
    assert.equal(group,"auth");
    calls.push({action:p_action,data:p_data});
    switch(p_action){
      case "session":return {user:sessions.has(p_data.tokenHash)?{id:sessions.get(p_data.tokenHash),name:member.name,username:member.username}:null};
      case "limit":return {allowed:true};
      case "credentials":return member;
      case "password-change":
        assert.equal(p_data.expectedPasswordHash,member.passwordHash);
        assert.equal(sessions.get(p_data.oldTokenHash),1);
        assert.equal(p_data.passwordHash,derive("isolated-new-password",p_data.salt));
        for(const [key,id] of sessions) if(id===1) sessions.delete(key);
        sessions.set(p_data.tokenHash,1);
        member.salt=p_data.salt;member.passwordHash=p_data.passwordHash;
        return {changed:true};
      case "clear-limit":return {};
      case "logout-all":{const id=sessions.get(p_data.tokenHash);for(const [key,value] of sessions)if(value===id)sessions.delete(key);return {};}
      default:throw Error("Unexpected action "+p_action);
    }
  }};
  const call=(action,token,body,origin="https://shop.test")=>handleShopRequest(new Request("https://shop.test/api/"+action,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,Cookie:"__Host-squishy_session="+token},body:JSON.stringify(body??{})}),action,env);
  const changed = {currentPassword:"isolated-old-password",newPassword:"isolated-new-password"};
  assert.equal((await call("password-change","z".repeat(43),changed)).status,401);
  assert.equal((await call("password-change",token,changed,"https://invalid.test")).status,403);
  assert.equal((await call("password-change",token,{...changed,newPassword:"short"})).status,400);
  assert.equal((await call("password-change",token,{...changed,currentPassword:"wrong"})).status,400);
  assert.equal(calls.some(c=>c.action==="password-change"),false);
  const response=await call("password-change",token,changed);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{ok:true});
  const rotated=response.headers.get("Set-Cookie").split(";")[0].split("=")[1];
  assert.notEqual(rotated,token);
  assert.equal(sessions.has(hash(token)),false);
  assert.equal(sessions.has(hash(other)),false);
  assert.equal(sessions.has(hash(second)),true);
  assert.equal(sessions.has(hash(rotated)),true);
  const logout=await call("logout-all",rotated,{});
  assert.equal(logout.status,200);
  assert.match(logout.headers.get("Set-Cookie"),/Max-Age=0/);
  assert.equal(sessions.has(hash(rotated)),false);
  assert.equal(sessions.has(hash(second)),true);
});
