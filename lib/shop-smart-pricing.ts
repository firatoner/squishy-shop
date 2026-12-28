import { stockReceiptHistory, stockPlatforms, type StockPlatform, type StockValueData } from "./shop-stock-value.ts";
export type PricingGoal={kind:"profit"; amount:number}|{kind:"margin"; percent:number};
export type PricingInputs={cost:number|null;packing:number|null;deductionRate:number|null;shippingRate:number|null;goal:PricingGoal|null;offer:number|null};
const validMoney=(n:number|null):n is number=>n!=null&&Number.isSafeInteger(n)&&n>=0;
const validRate=(n:number|null):n is number=>n!=null&&Number.isFinite(n)&&n>=0&&n<=100;
const maximumPrice=10000000000;
export function remainingProductCost(data:StockValueData,productId:number|null){
  const lots=data.purchases.flatMap(p=>p.lines.filter(l=>l.productId===productId&&l.quantity>l.usedQuantity).map(l=>({quantity:l.quantity-l.usedQuantity,cost:l.unitCost})));
  const units=lots.reduce((sum,l)=>sum+l.quantity,0);
  if(!units)return {units:0,average:null,min:null,max:null};
  return {units,average:Math.round(lots.reduce((sum,l)=>sum+l.quantity*l.cost,0)/units),min:Math.min(...lots.map(l=>l.cost)),max:Math.max(...lots.map(l=>l.cost))};
}
type RateSource="product"|"platform"|"unknown";
export type PricingRateEvidence={source:RateSource;count:number;productCount:number;mixedCount:number;from:string|null;through:string|null;deductionRate:number|null;shippingRate:number|null};
export function pricingRateEvidence(data:StockValueData,productId:number|null):Record<StockPlatform,PricingRateEvidence>{
  const history=stockReceiptHistory(data);
  return Object.fromEntries(stockPlatforms.map(platform=>{
    const product=productId==null?undefined:history.products.get(productId)?.[platform];
    const source:RateSource=product&&product.count>=2?"product":history.platform[platform].count>0?"platform":"unknown";
    const selected=source==="product"?product!:history.platform[platform];
    const dates:string[]=[];
    for(const order of data.orders){
      if(order.platform!==platform||order.status!=="packed"||!order.receiptDate||order.refunds?.length||!Number.isSafeInteger(order.gross)||order.gross<=0
        ||order.receiptAmount==null||!validMoney(order.receiptAmount)||order.receiptAmount>order.gross)continue;
      const shipping=order.netAfterShipping==null||order.shippingPayerId!=null?order.shipping:0;
      if(!validMoney(shipping))continue;
      if(source==="product"){
        const groups=new Map<number,number>();
        for(const line of order.lines??[]){
          if(!Number.isSafeInteger(line.quantity)||line.quantity<=0||!validMoney(line.agreedPrice))continue;
          groups.set(line.productId,(groups.get(line.productId)??0)+line.quantity*line.agreedPrice);
        }
        if(!groups.get(productId!)||[...groups.values()].reduce((a,b)=>a+b,0)!==order.gross)continue;
      }
      dates.push(order.receiptDate);
    }
    dates.sort();
    return [platform,{source,count:selected.count,productCount:product?.count??0,mixedCount:selected.mixedCount,from:dates[0]??null,through:dates.at(-1)??null,
      deductionRate:selected.deductionRate,shippingRate:selected.shippingRate}];
  })) as Record<StockPlatform,PricingRateEvidence>;
}
export type PricingProjection={price:number;receipt:number;externalShipping:number;packing:number;net:number;profit:number;margin:number|null;meetsGoal:boolean|null};
export function calculateSmartPrice(input:PricingInputs){
  const {cost,packing,deductionRate,shippingRate,goal,offer}=input;
  const valid=validMoney(cost)&&validMoney(packing)&&validRate(deductionRate)&&validRate(shippingRate);
  const retention=valid?(100-deductionRate-shippingRate)/100:null;
  const goalValid=goal!=null&&(goal.kind==="profit"?validMoney(goal.amount):validRate(goal.percent));
  function project(price:number|null):PricingProjection|null{
    if(!valid||!validMoney(price)||price>maximumPrice)return null;
    const receipt=Math.round(price*(100-deductionRate!)/100);
    const externalShipping=Math.round(price*shippingRate!/100);
    const net=receipt-externalShipping-packing!;
    const profit=net-cost!;
    const margin=price>0?profit/price*100:null;
    const meetsGoal=!goalValid?null:goal!.kind==="profit"?profit>=goal!.amount:price>0&&profit*100>=price*goal!.percent;
    return {price,receipt,externalShipping,packing:packing!,net,profit,margin,meetsGoal};
  }
  // Round recommended prices UP to whole TRY. Check against the same kuruş-rounded
  // calculation used for the offer instead of relying on an approximate formula.
  function minimum(required:number,marginFraction:number){
    if(!valid||retention==null||retention<=marginFraction+1e-12)return null;
    const raw=(cost!+packing!+required)/(retention-marginFraction);
    if(!Number.isFinite(raw)||raw>maximumPrice)return null;
    let price=Math.max(100,Math.ceil((raw-1e-8)/100)*100);
    // Per-unit receipt and shipping independently round to nearest kuruş.
    const satisfies=(candidate:number)=>{
      const p=project(candidate);
      return !!p&&p.profit>=required+candidate*marginFraction-1e-8;
    };
    if(!satisfies(price)) price=Math.max(price,Math.ceil(((cost!+packing!+required+1)/(retention-marginFraction))/100)*100);
    return price>maximumPrice||!satisfies(price)?null:price;
  }
  const breakEven=minimum(0,0);
  const targetPrice=goalValid?goal!.kind==="profit"?minimum(goal!.amount,0):minimum(0,goal!.percent/100):null;
  return {retention,breakEven,targetPrice,breakEvenEstimate:project(breakEven),targetEstimate:project(targetPrice),offerEstimate:project(offer),
    reason:!valid?"missing" as const:retention!<=0?"nonpositive" as const:goalValid&&goal!.kind==="margin"&&retention!<=goal!.percent/100?"margin-impossible" as const:null};
}
