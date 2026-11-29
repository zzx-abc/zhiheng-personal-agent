import {z} from 'zod';
import {localParts} from '../observation/calendar';
import {minuteLabel} from './rules';
import type {OpeningFrame} from './opening-feed';

export const openingSymbol=z.string().regex(/^(?:sh(?:60|68)|sz(?:00|30))\d{4}$/);
const stock=z.object({name:z.string().trim().min(2).max(12),symbol:openingSymbol});
const rise=z.number().finite().positive().max(30);
export const openingRules=z.object({
 notifyOutcome:z.boolean().optional(),
 anchors:z.tuple([stock,stock]),follower:stock,anchorMode:z.enum(['any','all']),
 anchorTrigger:z.enum(['percent','high_open_limit']).optional(),anchorPct:rise.optional(),followerPct:rise,endMinute:z.number().int().min(572).max(600)
}).strict().refine(r=>r.anchorTrigger==='high_open_limit'?r.anchorPct===undefined:r.anchorPct!==undefined,'请确认锚股价格条件。').refine(r=>new Set([...r.anchors,r.follower].map(s=>s.symbol)).size===3,'三只观察对象须各不相同');
export type OpeningRules=z.infer<typeof openingRules>;
export type OpeningStock=OpeningRules['follower'];
type Decision={state:'waiting'|'linked'|'out_of_order'|'no_anchor'|'no_follow'|'unknown';reason:string;
 anchorMinute:number|null;followerMinute:number|null};

export function openingDecision(r:OpeningRules,frames:OpeningFrame[],date:string,end:number):Decision{
 const verdict=(state:Decision['state'],reason:string,anchorMinute:number|null=null,followerMinute:number|null=null)=>({state,reason,anchorMinute,followerMinute});
 if(!Number.isInteger(end)||end<571||end>r.endMinute||frames.length!==3||frames.some(f=>
  localParts(f.at).date!==date||localParts(f.at).minute<end||!Number.isFinite(f.prev)||f.prev<=0||
  f.bars.length!==end-570||f.bars.some((b,i)=>b.end!==571+i||!(b.close>0&&Number.isFinite(b.close))||!(b.lots>0)))){
  return verdict('unknown','缺少同一交易日且有成交的完整分钟线，无法核实先后。');
 }
 const atLimit=r.anchorTrigger==='high_open_limit';
 if(atLimit&&frames.slice(0,2).some(f=>typeof f.open!=='number'||!Number.isFinite(f.open)||f.open<=0||
  typeof f.upperLimit!=='number'||!Number.isFinite(f.upperLimit)||f.upperLimit<=f.prev||
  f.open>f.upperLimit||f.bars.some(b=>b.close>f.upperLimit!))){
  return verdict('unknown','锚股当日的实际开盘价或交易所限价在腾讯报价中缺失或矛盾，无法核实高开及分钟涨停价条件。');
 }
 const meets=(f:OpeningFrame,i:number,pct:number)=>f.bars[i].close*100>=f.prev*(100+pct)-1e-8;
 const meetsAnchor=(f:OpeningFrame,i:number)=>atLimit
  ?f.open!>f.prev&&f.bars[i].close===f.upperLimit
  :meets(f,i,r.anchorPct!);
 let anchorMinute:number|null=null,followMinute:number|null=null;
 for(let i=0;i<end-570;i++){
  const flags=[meetsAnchor(frames[0],i),meetsAnchor(frames[1],i)];
  if(!anchorMinute&&(r.anchorMode==='all'?flags.every(Boolean):flags.some(Boolean)))anchorMinute=571+i;
  if(!followMinute&&meets(frames[2],i,r.followerPct))followMinute=571+i;
 }
 if(followMinute&&(!anchorMinute||followMinute<=anchorMinute))return verdict('out_of_order','跟随股先于锚股或在同一分钟首次达到标准，无法认定先后联动。',anchorMinute,followMinute);
 if(anchorMinute&&followMinute)return verdict('linked',minuteLabel(anchorMinute)+' 锚股达到已确认标准，'+minuteLabel(followMinute)+' '+r.follower.name+' 首次达到跟随标准。',anchorMinute,followMinute);
 if(end===r.endMinute)return anchorMinute?verdict('no_follow','锚股达到标准，观察时段内跟随股没有达到标准。',anchorMinute):verdict('no_anchor','观察时段内锚股没有达到标准。');
 return verdict('waiting',anchorMinute?'锚股已达到标准，等待后续分钟。':'等待锚股达到标准。',anchorMinute);
}
