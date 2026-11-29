import {z} from 'zod';
import {indexNames} from '../market-data';
import {localParts,tradingDay} from '../observation/calendar';
import type {OpeningFrame} from './opening-feed';
import {openingSymbol} from './opening-rules';
import {minuteLabel} from './rules';

const name=z.string().trim().min(2).max(30);
const stock=z.object({symbol:openingSymbol,name}).strict();
const benchmark=z.object({symbol:z.string(),name}).strict().refine(
 item=>Object.hasOwn(indexNames,item.symbol)&&indexNames[item.symbol]===item.name,
 '基准需使用已接入指数的名称和代码。'
);
const group=z.object({name,benchmark,stocks:z.tuple([stock,stock])}).strict();
export const rotationRules=z.object({
 day:z.string().refine(day=>tradingDay(day)===true,'请选择交易日历内的开市日。'),
 primary:group,secondary:group
}).strict().refine(r=>r.primary.name!==r.secondary.name&&
 new Set([...r.primary.stocks,...r.secondary.stocks].map(s=>s.symbol)).size===4,
 '两个方向需分别命名，并选择四只不同的股票。');
export type RotationRules=z.infer<typeof rotationRules>;
export type RotationGroup=RotationRules['primary'];
export type RotationSecurity=RotationGroup['stocks'][number];
type Frames=Record<string,OpeningFrame|null|undefined>;
type VerifiedFrame=OpeningFrame&{open:number};
type RotationDecision={state:'primary'|'secondary'|'waiting'|'unknown';reason:string};

function usable(f:OpeningFrame|null|undefined,day:string,end:number,observedAt:Date):f is VerifiedFrame{
 if(!f||!Number.isFinite(Date.parse(f.at)))return false;
 const stamp=localParts(f.at),age=+observedAt-Date.parse(f.at);
 if(stamp.date!==day||stamp.minute<=end||age<0||age>90000||
  typeof f.open!=='number'||!Number.isFinite(f.open)||f.open<=0||!Number.isFinite(f.prev)||f.prev<=0)return false;
 // Earlier inactive minutes may appear in otherwise complete series. They cannot corroborate a price.
 return Array.isArray(f.bars)&&f.bars.length===end-570&&f.bars.every((b,i)=>
  b.end===571+i&&Number.isFinite(b.close)&&b.close>0&&Number.isFinite(b.lots)&&b.lots>=0)&&
  f.bars.slice(-2).every(b=>b.lots>0);
}

function assess(g:RotationGroup,frames:Frames,day:string,end:number,observedAt:Date){
 const [index,leader,peer]=[g.benchmark,...g.stocks].map(s=>frames[s.symbol]);
 if(!usable(index,day,end,observedAt)||!usable(leader,day,end,observedAt)||!usable(peer,day,end,observedAt))return null;
 const above=(f:VerifiedFrame)=>f.bars.slice(-2).every(b=>b.close>=f.open);
 const below=(f:VerifiedFrame)=>f.bars.slice(-2).every(b=>b.close<f.open);
 const belowOpen=index.bars.map(b=>b.lots>0&&b.close<index.open);
 return {
  strong:below(index)&&above(leader)&&above(peer),
  weak:below(leader)&&below(peer),
  indexRetreated:belowOpen.some((value,i)=>value&&belowOpen[i-1]),
  leader
 };
}

function limitPriceNote(stock:RotationSecurity,f:VerifiedFrame){
 const limit=f.upperLimit;
 if(typeof limit!=='number'||!Number.isFinite(limit)||limit<=f.prev||f.open>limit||
  f.bars.some(b=>b.close>limit)||f.bars.at(-1)?.close!==limit)return '';
 let touch=false,dip=false,returnMinute=0;
 for(const b of f.bars){
  if(b.lots<=0)continue;
  if(b.close===limit){
   if(dip){returnMinute=b.end;dip=false;}
   touch=true;
  }else if(touch){dip=true;}
 }
 return returnMinute?' '+stock.name+' 曾以涨停价结束一分钟，随后一分钟收低，'+minuteLabel(returnMinute)+' 的分钟末价回到涨停价。':'';
}

function strengthReason(g:RotationGroup,end:number){
 return minuteLabel(end-1)+'、'+minuteLabel(end)+' 两个分钟末，'+g.benchmark.name+' 均低于开盘点位，'+
  g.stocks.map(s=>s.name).join('、')+' 均在各自开盘价或以上。';
}

export function rotationDecision(r:RotationRules,frames:Frames,end:number,observedAt:Date):RotationDecision{
 if(!Number.isFinite(+observedAt)||!Number.isInteger(end)||end<571||end>600)
  return {state:'unknown',reason:'时点超出开盘观察窗口。'};
 const now=localParts(observedAt);
 if(r.day!==now.date||tradingDay(now.date)!==true||now.minute!==end+1)
  return {state:'unknown',reason:'行情检查时点与本次交易日的最新完整分钟不一致。'};
 if(end===571)return {state:'waiting',reason:'等待第二个完整交易分钟。'};
 const primary=assess(r.primary,frames,r.day,end,observedAt);
 if(!primary)return {state:'unknown',reason:r.primary.name+' 的基准或观察股缺少同期有效分钟行情，暂无法核实。'};
 if(primary.strong)return {
  state:'primary',
  reason:strengthReason(r.primary,end)+limitPriceNote(r.primary.stocks[0],primary.leader)
 };
 if(!primary.weak||!primary.indexRetreated)return {
  state:'waiting',
  reason:r.primary.name+' 未出现已确认的相对承接；切换观察还需其基准出现回撤，且两只观察股连续两分钟收在各自开盘价以下。'
 };
 const secondary=assess(r.secondary,frames,r.day,end,observedAt);
 if(!secondary)return {state:'unknown',reason:r.secondary.name+' 的基准或观察股缺少同期有效分钟行情，暂无法核实。'};
 if(secondary.strong)return {
  state:'secondary',
  reason:r.primary.benchmark.name+' 已出现回撤，'+r.primary.stocks.map(s=>s.name).join('、')+
   ' 连续两个分钟末低于各自开盘价。'+strengthReason(r.secondary,end)
 };
 return {state:'waiting',reason:r.primary.name+' 两只观察股偏弱，'+r.secondary.name+' 尚未出现连续两分钟的相对承接。'};
}
