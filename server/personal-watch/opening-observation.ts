import {db,one,all,exec,id,transaction} from '../db';
import {permitted,requireScope,type Scope} from '../feishu/unified-store';
import {issuerByCode,issuerByShortName} from '../disclosure-follow/source';
import {tradingDay,localParts} from '../observation/calendar';
import {readMaterialDraft} from './material-drafts';
import {openingFrame,type OpeningFrame} from './opening-feed';
import {minuteLabel} from './rules';
import {openingDecision,openingRules,openingSymbol,type OpeningRules,type OpeningStock} from './opening-rules';

db.exec(`CREATE TABLE IF NOT EXISTS opening_observations(
 id TEXT PRIMARY KEY,draft TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,owner TEXT NOT NULL,scope TEXT NOT NULL,rules TEXT NOT NULL,
 created_at TEXT NOT NULL,until_day TEXT NOT NULL,state TEXT NOT NULL,last_slot TEXT,last_result TEXT);
 CREATE UNIQUE INDEX IF NOT EXISTS active_opening_observation ON opening_observations(draft,owner) WHERE state='active';
 CREATE TABLE IF NOT EXISTS opening_sessions(
 watch TEXT NOT NULL REFERENCES opening_observations(id) ON DELETE CASCADE,day TEXT NOT NULL,
 state TEXT NOT NULL,reason TEXT NOT NULL,at TEXT NOT NULL,evidence TEXT NOT NULL,receipt TEXT,delivery TEXT,PRIMARY KEY(watch,day));
 CREATE TRIGGER IF NOT EXISTS opening_source_removed AFTER UPDATE OF body ON material_strategy_drafts WHEN OLD.body IS NOT NULL AND NEW.body IS NULL
 BEGIN DELETE FROM opening_observations WHERE draft=OLD.run_id; END;`);

const owner=(s:Scope)=>JSON.stringify([s.app,s.tenant,s.sender,s.chat,s.generation]);
type Watch={id:string;draft:string;scope:string;rules:string;created_at:string;until_day:string;state:string;last_result:string|null;last_slot:string|null};
const liveSource=(s:Scope,draftId:string)=>{const d=readMaterialDraft(s,draftId);return !!d?.body?.opening&&d.status==='succeeded';};
export async function resolveOpeningStocks(symbols:string[],lookup=issuerByCode){
 if(symbols.length!==3||new Set(symbols).size!==3||symbols.some(s=>!openingSymbol.safeParse(s).success))throw Error('请填写三只不同的沪深股票代码。');
 const signal=AbortSignal.timeout(10000);
 const result=await Promise.all(symbols.map(async symbol=>{
  const match=await lookup(symbol,signal);
  if(!match||match.symbol!==symbol)throw Error(symbol+' 未找到可核对的公开证券名称。');
  return match;
 }));
 return result;
}
// The preview is separate from activation so the user sees the three verified names and roles first.
export async function previewOpeningObjects(s:Scope,draft:string,terms:string[]){
 requireScope(s,true);
 if(!liveSource(s,draft)||terms.length!==3)throw Error('当前资料草案没有可核对的开盘联动。');
 const signal=AbortSignal.timeout(10000);
 const stocks=await Promise.all(terms.map(async term=>{
  const t=term.trim();
  const code=/^(?:00|30|60|68)\d{4}$/.test(t)?(t.startsWith('6')?'sh':'sz')+t:t.toLowerCase();
  const stock=openingSymbol.safeParse(code).success?await issuerByCode(code,signal):await issuerByShortName(t,signal);
  if(!stock)throw Error('无法唯一核实「'+t+'」，请改为证券代码或完整简称。');
  return stock;
 }));
 if(!liveSource(s,draft))throw Error('草案来源已变化。');
 if(new Set(stocks.map(x=>x.symbol)).size!==3)throw Error('锚股与跟随股需为三只不同的证券。');
 return stocks;
}
const defaultInputs={source:liveSource,lookup:issuerByCode,clock:()=>new Date(),frame:openingFrame};
export async function startOpeningObservation(s:Scope,draftId:string,input:OpeningRules,untilDay:string,confirmed:boolean,io=defaultInputs){
 requireScope(s,true);
 const rules=openingRules.parse(input),objects=[...rules.anchors,rules.follower];
 if(!confirmed||!io.source(s,draftId))throw Error('请先核对有效的材料草案，并明确确认分钟观察规则。');
 const matches=await resolveOpeningStocks(objects.map(o=>o.symbol),io.lookup);
 if(matches.some((x,i)=>x.name!==objects[i].name))throw Error('对象名称已改变，请重新核对股票名称和代码。');
 requireScope(s,true);
 if(!io.source(s,draftId))throw Error('资料发生变化，请重新起草。');
 const at=io.clock(),{date,minute}=localParts(at);
 if(tradingDay(untilDay)!==true||untilDay<date||(untilDay===date&&minute>=570))throw Error('请选择尚未开盘的有效截止交易日。');
 return transaction(()=>{
  const old=one<Watch>("SELECT * FROM opening_observations WHERE draft=? AND owner=? AND state='active'",draftId,owner(s));
  if(old){if(old.until_day===untilDay&&old.rules===JSON.stringify(rules))return old.id;throw Error('已有运行中的开盘观察，修改前请先暂停。');}
  const key=id();exec("INSERT INTO opening_observations(id,draft,owner,scope,rules,created_at,until_day,state) VALUES(?,?,?,?,?,?,?,'active')",key,draftId,owner(s),JSON.stringify(s),JSON.stringify(rules),at.toISOString(),untilDay);return key;
 });
}
export function pauseOpeningObservation(s:Scope,draftId:string){
 requireScope(s,true);exec("UPDATE opening_observations SET state='paused' WHERE draft=? AND owner=? AND state='active'",draftId,owner(s));
}
export function currentOpeningObservation(s:Scope,draftId:string){
 requireScope(s,true);
 if(!liveSource(s,draftId))return null;
 const row=one<Watch>('SELECT * FROM opening_observations WHERE draft=? AND owner=? ORDER BY rowid DESC LIMIT 1',draftId,owner(s));
 if(!row)return null;
 const recent=all<{day:string;state:string;reason:string;at:string;delivery:string|null;evidence:string}>(
  'SELECT day,state,reason,at,delivery,evidence FROM opening_sessions WHERE watch=? ORDER BY day DESC LIMIT 5',row.id)
  .map(({evidence,...summary})=>{
   type Snapshot={stock:OpeningStock;at:string;prev:number;bars:OpeningFrame['bars']};
   const saved=JSON.parse(evidence) as {anchorMinute?:number|null;followerMinute?:number|null;securities?:Snapshot[]};
   const points=(saved.securities||[]).map(sec=>{
    const last=sec.bars.at(-1)?.end;
    const minutes=new Set([saved.anchorMinute,saved.followerMinute,last]);
    return {name:sec.stock.name,prev:sec.prev,prices:sec.bars.filter(b=>minutes.has(b.end)).map(b=>({at:minuteLabel(b.end),close:b.close}))};
   });
   return {...summary,points};
  });
 return {id:row.id,state:row.state,untilDay:row.until_day,rules:openingRules.parse(JSON.parse(row.rules)),last:row.last_result,recent};
}
type Send=(chat:string,text:string,uuid:string)=>Promise<{code:number;messageId?:string}>;
async function deliverOpening(s:Scope,w:Watch,rules:OpeningRules,date:string,reason:string,receipt:string,send:Send){
 const claimed=exec("UPDATE opening_sessions SET delivery='送达未知' WHERE receipt=? AND delivery='等待私聊连接'",receipt);
 if(!claimed.changes)return;
 const message=['知衡 · 开盘分钟联动观察',date+' 北京时间',reason,
  '锚股 '+rules.anchors.map(a=>a.name).join('、')+'（'+(rules.anchorMode==='all'?'同分钟两只均':'任一只')+'较昨收达到 '+rules.anchorPct+'%），跟随标准 '+rules.followerPct+'%。',
  '按已结束分钟的腾讯分时价格记录先后。观察编号 '+w.id].join('\n');
 try{
  const result=await send(s.chat,message,receipt);
  exec('UPDATE opening_sessions SET delivery=? WHERE receipt=?',result.code!==0?'发送失败':result.messageId?'已送达平台':'送达未知',receipt);
 }catch{/* Ambiguous transport outcomes stay recorded and are not retried. */}
}
export async function tickOpeningObservations(send:Send|null,io=defaultInputs){
 const at=io.clock(),{date,minute}=localParts(at);
 const watches=all<Watch>("SELECT * FROM opening_observations WHERE state='active'");
 for(const w of watches){
  if(date>w.until_day){exec("UPDATE opening_observations SET state='expired' WHERE id=?",w.id);continue;}
  const start=localParts(w.created_at);
  if(tradingDay(date)!==true||minute<572||start.date===date&&start.minute>=570)continue;
  const rules=openingRules.parse(JSON.parse(w.rules)),end=Math.min(minute-1,rules.endMinute);
  const delayed=minute>rules.endMinute+1,slot=date+' '+minute;
  const prev=one<{state:string;delivery:string|null;receipt:string|null;reason:string}>('SELECT state,delivery,receipt,reason FROM opening_sessions WHERE watch=? AND day=?',w.id,date);
  const stillValid=()=>{
   const s:Scope=JSON.parse(w.scope);
   if(one<{state:string}>('SELECT state FROM opening_observations WHERE id=?',w.id)?.state!=='active')return false;
   if(permitted(s,true)&&io.source(s,w.draft))return true;
   exec("UPDATE opening_observations SET state='paused',last_result='来源或原私聊授权已失效，观察已暂停。' WHERE id=?",w.id);return false;
  };
  if(prev?.delivery==='等待私聊连接'&&prev.receipt){
   if(minute>rules.endMinute+2)exec("UPDATE opening_sessions SET delivery='观察窗口内私聊未连接' WHERE receipt=?",prev.receipt);
   else if(send&&stillValid())await deliverOpening(JSON.parse(w.scope),w,rules,date,prev.reason,prev.receipt,send);
  }
  if(prev&&!['waiting','unknown'].includes(prev.state)||w.last_slot===slot)continue;
  if(delayed&&prev?.state==='unknown'&&w.last_slot?.startsWith(date+' late'))continue;
  if(!stillValid())continue;
  if(at.getUTCSeconds()<5&&!delayed)continue;
  const s:Scope=JSON.parse(w.scope);
  const claimed=exec("UPDATE opening_observations SET last_slot=? WHERE id=? AND state='active' AND last_slot IS ?",delayed?date+' late':slot,w.id,w.last_slot);
  if(!claimed.changes)continue;
  let decision:ReturnType<typeof openingDecision>,evidence='{}';
  const stocks=[...rules.anchors,rules.follower];
  try{
   if(minute>rules.endMinute+2)throw Error('观察窗口已结束，未能取得完整的当时行情。');
   const frames=await Promise.all(stocks.map(stock=>io.frame(stock,date,end)));
   const after=io.clock();
   if(localParts(after).date!==date||frames.some(f=>!Number.isFinite(Date.parse(f.at))||Date.parse(f.at)>+after||+after-Date.parse(f.at)>65000))throw Error('报价已过期，本轮无法判断。');
   decision=openingDecision(rules,frames,date,end);
   evidence=JSON.stringify({anchorMinute:decision.anchorMinute,followerMinute:decision.followerMinute,source:'腾讯分时标签价格 / 同批昨收',securities:frames.map((f,i)=>({stock:stocks[i],url:'https://web.ifzq.gtimg.cn/appstock/app/minute/query?code='+stocks[i].symbol,at:f.at,prev:f.prev,bars:f.bars.map(({end,close,lots})=>({end,close,lots}))}))});
  }catch(err){decision={state:'unknown',reason:err instanceof Error?err.message:'开盘行情暂不可用。',anchorMinute:null,followerMinute:null};}
  if(!stillValid())continue;
  const observed=io.clock(),receipt=decision.state==='linked'?id():null;
  const desc=date+' '+minuteLabel(end)+' · '+decision.reason;
  transaction(()=>{
   exec("INSERT INTO opening_sessions(watch,day,state,reason,at,evidence,receipt,delivery) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(watch,day) DO UPDATE SET state=excluded.state,reason=excluded.reason,at=excluded.at,evidence=excluded.evidence,receipt=excluded.receipt,delivery=excluded.delivery",w.id,date,decision.state,decision.reason,observed.toISOString(),evidence,receipt,receipt?'等待私聊连接':null);
   exec('UPDATE opening_observations SET last_result=? WHERE id=?',desc,w.id);
  });
  if(receipt&&send)await deliverOpening(s,w,rules,date,decision.reason,receipt,send);
 }
}
