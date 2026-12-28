export type PackagingMaterialInput={id:number;name:string;quantity:number;perOrder:number};
export type PackagingPurchaseInput={id:number;materialId:number;date:string;quantity:number;remaining:number;totalCost:number;remainingCost:number;payerId:number;note?:string|null};
export type PackagingSelection={materialId:number;quantity:number};
type Member={id:number;name:string};
const safeAmount=(x:number)=>Number.isSafeInteger(x)&&x>=0;
export function packagingMaterialKind(name:string){
  const normalized=name.toLocaleLowerCase("tr-TR").normalize("NFD").replace(/\p{Diacritic}/gu,"").trim();
  if(normalized==="kutu"||normalized.startsWith("kutu "))return "box";
  if(normalized==="kartvizit"||normalized.startsWith("kartvizit "))return "card";
  if(normalized==="sticker"||normalized.startsWith("sticker "))return "sticker";
  return null;
}
export function packagingDefaults(materials:PackagingMaterialInput[],sellerId:number,users:Member[]):PackagingSelection[]{
  const [first,second]=[...users].sort((a,b)=>a.id-b.id);
  if(sellerId!==first?.id&&sellerId!==second?.id)return [];
  const kinds=sellerId===first?.id?["box"]:["box","card","sticker"];
  return kinds.flatMap(kind=>{
    const exact=kind==="box"?"kutu":kind==="card"?"kartvizit":"sticker";
    const matches=materials.filter(m=>packagingMaterialKind(m.name)===kind)
      .sort((a,b)=>Number(b.name.toLocaleLowerCase("tr-TR").trim()===exact)-Number(a.name.toLocaleLowerCase("tr-TR").trim()===exact)||a.id-b.id);
    const material=matches[0];
    return material?[{materialId:material.id,quantity:Number.isSafeInteger(material.perOrder)?Math.max(1,material.perOrder):1}]:[];
  });
}
export function estimatePackagingRecipe(materials:PackagingMaterialInput[],purchases:PackagingPurchaseInput[],recipe:PackagingSelection[],through?:string){
  const byMaterial=new Map<number,number>();
  let invalidSelection=false;
  for(const entry of recipe){
    if(!Number.isSafeInteger(entry.quantity)||entry.quantity<0||!Number.isSafeInteger(entry.materialId)){
      invalidSelection=true;continue;
    }
    if(entry.quantity>0)byMaterial.set(entry.materialId,(byMaterial.get(entry.materialId)??0)+entry.quantity);
  }
  let knownCost=0,missingQuantity=0;
  const payers=new Map<number,number>();
  const lines=[...byMaterial].map(([materialId,quantity])=>{
    const material=materials.find(m=>m.id===materialId);
    const availableQuantity=material&&safeAmount(material.quantity)?material.quantity:0;
    let outstanding=Math.min(quantity,availableQuantity),cost=0;
    let pricedQuantity=0;
    const lots=purchases.filter(p=>p.materialId===materialId&&p.remaining>0&&safeAmount(p.remaining)&&safeAmount(p.remainingCost)&&(!through||p.date<=through))
      .sort((a,b)=>a.date.localeCompare(b.date)||a.id-b.id);
    for(const lot of lots){
      const take=Math.min(outstanding,lot.remaining);
      if(!take)continue;
      const part=Math.round(lot.remainingCost*take/lot.remaining);
      cost+=part;pricedQuantity+=take;outstanding-=take;
      payers.set(lot.payerId,(payers.get(lot.payerId)??0)+part);
      if(!outstanding)break;
    }
    const missing=quantity-pricedQuantity;
    knownCost+=cost;missingQuantity+=missing;
    return {materialId,quantity,cost:missing===0?cost:null,knownCost:cost,missingQuantity:missing,availableQuantity};
  });
  return {totalCost:invalidSelection||missingQuantity>0?null:knownCost,knownCost,missingQuantity,invalidSelection,
    payers:[...payers].map(([payerId,amount])=>({payerId,amount})),lines};
}

/** Next-package cost estimate, not a reservation or valuation of all future packaging. */
export function estimateSellerPackagingDefaults(materials:PackagingMaterialInput[],purchases:PackagingPurchaseInput[],users:Member[],fallback:number|null){
  const members=[...users].sort((a,b)=>a.id-b.id);
  return members.map((member,index)=>{
    const recipe=packagingDefaults(materials,member.id,members);
    const required=index===0?["box"]:["box","card","sticker"];
    const kinds=new Set<string|null>(recipe.map(selection=>packagingMaterialKind(materials.find(m=>m.id===selection.materialId)?.name??"")));
    const quote=estimatePackagingRecipe(materials,purchases,recipe);
    const complete=required.every(kind=>kinds.has(kind));
    const unitCost=complete?quote.totalCost:null;
    return {id:member.id,name:member.name,unitCost,cost:unitCost??fallback,recipe};
  });
}
