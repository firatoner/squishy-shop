export const idempotencyHeader="Idempotency-Key";
export const requestIdPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Canonical JSON for stable intent fingerprints; object key ordering is irrelevant. */
export function canonicalJson(value:unknown):string{
  const encoded=JSON.stringify(value,(_key,item)=>{
    if(item&&typeof item==="object"&&!Array.isArray(item)){
      return Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]]));
    }
    return item;
  });
  return encoded??"null";
}

/** Only a one-way intent fingerprint and random UUID are retained in the browser.
 * Pending intents survive reload/relogin in the same tab, not other users.
 */
const pending=new Map<string,string>();
export async function pendingRequestId(actorId:number,action:string,payload:unknown){
  const value=canonicalJson([actorId,action,payload]);
  let key:string;
  if(globalThis.crypto?.subtle){
    const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
    key="squishy-pending-v1:"+Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
  }else{
    // In an unsupported (non-secure) browser do not persist raw payloads.
    key="memory:"+value;
  }
  let saved=pending.get(key);
  if(!saved&&!key.startsWith("memory:")){
    try{saved=sessionStorage.getItem(key)??undefined;}catch{/* blocked storage: in-memory only */}
  }
  if(!saved||!requestIdPattern.test(saved)){
    saved=typeof crypto.randomUUID==="function"?crypto.randomUUID():fallbackUuid();
  }
  pending.set(key,saved);
  if(!key.startsWith("memory:")){
    try{sessionStorage.setItem(key,saved);}catch{/* blocked storage: in-memory only */}
  }
  return {key,id:saved};
}
function fallbackUuid(){
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=(bytes[6]&0x0f)|0x40;bytes[8]=(bytes[8]&0x3f)|0x80;
  const h=Array.from(bytes,n=>n.toString(16).padStart(2,"0")).join("");
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join("-");
}
export function clearPendingRequest(key:string,id:string){
  if(pending.get(key)===id)pending.delete(key);
  if(!key.startsWith("memory:")){
    try{if(sessionStorage.getItem(key)===id)sessionStorage.removeItem(key);}catch{/* storage disabled */}
  }
}
