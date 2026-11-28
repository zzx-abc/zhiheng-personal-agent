import {z} from 'zod';
import {createHash} from 'node:crypto';
import {tradingDay} from '../observation/calendar';
const security=z.object({symbol:z.string().regex(/^(sh60\d{4}|sh68\d{4}|sz00\d{4}|sz30\d{4})$/),name:z.string().min(2).max(12)});
const price=z.number().finite().positive();
export const rulesSchema=z.object({
 stock:security,peers:z.tuple([security,security]),floor:price,zoneTop:price,repairLow:price,cap:price,
 stop:price,trimLow:price,trimHigh:price,target:price,timeLevel:price,percent:price.max(100),
 confirmFrom:z.number().int().min(870).max(896).optional(),confirmUntil:z.number().int().min(870).max(896).optional()
}).refine(r=>new Set([r.stock,...r.peers].map(s=>s.symbol)).size===3&&r.floor<=r.zoneTop&&r.zoneTop<=r.repairLow&&r.repairLow<=r.cap&&r.stop<r.floor&&r.trimLow<=r.trimHigh&&r.cap<r.trimLow&&r.trimHigh<r.target&&(r.confirmFrom??870)<=(r.confirmUntil??896),'价格、确认时段顺序或证券重复');
export type Rules=z.infer<typeof rulesSchema>;
export type Minute={end:number;open:number;close:number;high:number;low:number;lots:number;amount:number};
export type Frame={bars:Minute[];price:number;prev:number;low:number;at:string};
export type Verdict={state:'invalid'|'waiting'|'unknown'|'entry';reason:string;needsPeers?:boolean};
/** Minute numbers are exchange-local, and a bar is stamped with its end. */
export function continuousMinute(minute:number){
 return (minute>=570&&minute<690)||(minute>=780&&minute<897);
}
export function stableSignalId(versionId:string,date:string,kind:string){
 return 'S-'+createHash('sha256').update(JSON.stringify([versionId,date,kind])).digest('hex').slice(0,24);
}
export function signalValidUntil(at:string){
 return new Date(Math.floor(Date.parse(at)/60000)*60000+60000).toISOString();
}
export function minuteLabel(value:number){
 return String(Math.floor(value/60)).padStart(2,'0')+':'+String(value%60).padStart(2,'0');
}
export function entryVerdict(r:Rules,f:Frame,peers:Frame[],minute:number):Verdict{
 const result=(state:Verdict['state'],reason:string)=>({state,reason});
 if(!continuousMinute(minute))return result('waiting','非连续竞价时段，暂停入场判断');
 if(f.bars.some(b=>b.end>minute))return result('unknown','分钟序列晚于本次判断时点');
 if(f.low<r.floor||f.bars.some(b=>b.low<r.floor))return result('invalid','买入前曾跌破计划下限，当天失效');
 let touched=false;
 for(const b of f.bars){
  if(touched)break;
  const traded=[b.open,b.close,b.high,b.low].some(v=>v>=r.floor&&v<=r.zoneTop);
  if(b.open>r.cap||b.high>r.cap&&!traded)return result('invalid','回落到计划区前已经越过限价');
  if(b.high>r.cap&&b.open>r.zoneTop)return result('unknown','同一分钟内回落与上破的顺序不明');
  touched=traded&&b.lots>0;
 }
 if(!touched||minute<(r.confirmFrom??870))return result('waiting','等待回落检验和尾盘观察时段');
 if(minute>(r.confirmUntil??896))return result('waiting','已过本策略的尾盘确认时段');
 if(f.price<r.repairLow||f.price>r.cap)return result('waiting','最新价不在修复区间');
 const end=Math.floor(minute/15)*15;
 const window=(frame:Frame,n:number)=>frame.bars.filter(b=>b.end>n-15&&b.end<=n);
 const lows=(bars:Minute[])=>Math.min(...bars.map(b=>b.low));
 const a=window(f,end-15),b=window(f,end);
 const above=(bars:Minute[],n:number)=>{
  const day=f.bars.filter(x=>x.end<=n);
  const shares=day.reduce((s,x)=>s+x.lots*100,0),amount=day.reduce((s,x)=>s+x.amount,0);
  return shares>0&&bars.at(-1)!.close>amount/shares;
 };
 if(a.length!==15||b.length!==15)return result('unknown','缺少两根完整的15分钟线');
 if(lows(b)<=lows(a)||!above(a,end-15)||!above(b,end))return result('waiting','低点抬高或两次收盘高于当时均价尚未同时满足');
 const stable=(p:Frame)=>{
  const recent=window(p,end),prior=p.bars.filter(x=>x.end<=end-15),since=p.bars.filter(x=>x.end>end-15);
  return recent.length===15&&prior.length>0&&Math.min(lows(since),p.price,p.low)>=lows(prior);
 };
 if(peers.length!==2)return {...result('unknown','同题材行情不完整'),needsPeers:true};
 if(peers.some(p=>p.bars.at(-1)?.end!==minute||window(p,end).length!==15||!p.bars.some(b=>b.end<=end-15)))
  return result('unknown','参照股缺少截至本分钟的完整行情');
 if(!peers.some((p,i)=>p.price>p.prev&&stable(peers[1-i])))return result('waiting','同题材翻红与停止创新低尚未同时满足');
 return result('entry','回落检验、尾盘修复与同题材配合均已满足');
}
export function thirdSession(buy:string){
 let t=Date.parse(buy+'T00:00:00Z'),n=0;
 while(n<3){t+=86400000;const date=new Date(t).toISOString().slice(0,10),day=tradingDay(date);if(day===null)return null;if(day&&++n===3)return date;}
 return null;
}
export function canSell(buy:string,date:string){return date>buy&&tradingDay(date)===true;}
export function lotsAllowed(capital:number,r:Rules){return Math.floor(capital*r.percent/100/(r.cap*100))*100;}

export type Position={buyDay:string;basis:number;reduced:boolean};
export function holdingVerdict(r:Rules,stock:Frame,p:Position,date:string,thirdClose?:number){
 const last=thirdSession(p.buyDay);
 const sellable=canSell(p.buyDay,date);
 let kind='',reason='暂未触及持仓提醒';
 if(stock.price<=r.stop){kind='stop';reason='触及计划失效线';}
 else if(p.reduced&&(stock.price<=p.basis||stock.price>=r.target)){kind='exit';reason='剩余仓位达到保本或目标退出条件';}
 else if(last&&date>last&&thirdClose===undefined){reason='第3个交易日收盘价待核验';}
 else if(last&&date>last&&thirdClose!==undefined&&thirdClose<=r.timeLevel){kind='time';reason='第3个交易日收盘未站上计划门槛';}
 else if(!p.reduced&&stock.price>=r.trimLow&&stock.price<=r.trimHigh){kind='trim';reason='现价进入首笔减仓区间';}
 return {kind:kind&&!sellable?kind+'-locked':kind,reason:reason+'；现价 '+stock.price+(sellable?'':'，买入当日，下一可卖时段再核对')};
}
