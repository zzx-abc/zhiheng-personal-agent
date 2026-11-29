import {all,db,exec,id,one,transaction} from '../db';
import {permitted,requireScope,type Scope} from '../feishu/unified-store';
import {localParts,tradingDay} from '../observation/calendar';
import {readMaterialDraft} from './material-drafts';
import {openingFrame,type OpeningFrame} from './opening-feed';
import {verifyRotationIdentities} from './rotation-feed';
import {rotationDecision,rotationRules,type RotationRules} from './rotation-rules';
import {minuteLabel} from './rules';
import {strategyOwner} from './workspace';

db.exec(`CREATE TABLE IF NOT EXISTS rotation_watches(
 id TEXT PRIMARY KEY,draft TEXT NOT NULL REFERENCES material_strategy_drafts(run_id) ON DELETE CASCADE,
 owner TEXT NOT NULL,scope TEXT NOT NULL,day TEXT NOT NULL,rules TEXT NOT NULL,state TEXT NOT NULL,
 last_slot INTEGER NOT NULL DEFAULT 0,last TEXT,UNIQUE(draft,owner,day));
 CREATE TABLE IF NOT EXISTS rotation_rechecks(
 watch TEXT PRIMARY KEY REFERENCES rotation_watches(id) ON DELETE CASCADE,minute INTEGER NOT NULL,after_ms INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS rotation_reports(
 watch TEXT NOT NULL REFERENCES rotation_watches(id) ON DELETE CASCADE,kind TEXT NOT NULL,state TEXT NOT NULL,
 reason TEXT NOT NULL,at TEXT NOT NULL,minute INTEGER,evidence TEXT NOT NULL,receipt TEXT UNIQUE NOT NULL,
 delivery TEXT NOT NULL,PRIMARY KEY(watch,kind));
 CREATE TRIGGER IF NOT EXISTS rotation_source_removed AFTER UPDATE OF body ON material_strategy_drafts
 WHEN OLD.body IS NOT NULL AND NEW.body IS NULL BEGIN DELETE FROM rotation_watches WHERE draft=OLD.run_id; END;`);

type Watch={id:string;draft:string;scope:string;day:string;rules:string;state:'active'|'paused'|'finished';last_slot:number;last:string|null};
type Verdict=ReturnType<typeof rotationDecision>;
type Report={kind:'primary'|'secondary'|'summary';state:Verdict['state'];reason:string;at:string;minute:number|null;receipt:string;delivery:string};
type Send=(chat:string,text:string,uuid:string)=>Promise<{code:number;messageId?:string}>;
const summaryMinute=600;
const reportFields='kind,state,reason,at,minute,receipt,delivery';
const defaultIO={
 clock:()=>new Date(),verify:verifyRotationIdentities,frame:openingFrame,
 source:(s:Scope,draft:string)=>{const view=readMaterialDraft(s,draft);return view?.status==='succeeded'&&!!view.body;}
};
type WatchIO=typeof defaultIO;

export async function configureRotationWatch(scope:Scope,draftId:string,input:RotationRules,confirmed:boolean,io=defaultIO){
 requireScope(scope,true);
 const rules=rotationRules.parse(input);
 if(!confirmed||!io.source(scope,draftId))throw Error('请先核对本次方向观察和有效的材料草案。');
 const owner=strategyOwner(scope),serialized=JSON.stringify(rules);
 const existing=()=>one<Watch>('SELECT * FROM rotation_watches WHERE draft=? AND owner=? AND day=?',draftId,owner,rules.day);
 const old=existing();
 if(old?.state==='active'&&old.rules===serialized)return old.id;
 const checkTime=()=>{
  const {date,minute}=localParts(io.clock());
  if(tradingDay(rules.day)!==true||rules.day<date||(rules.day===date&&minute>=570))throw Error('请选择尚未开盘的已知交易日。');
 };
 checkTime();
 const groups=[rules.primary,rules.secondary];
 await io.verify(groups.flatMap(g=>g.stocks),groups.map(g=>g.benchmark));
 requireScope(scope,true);
 if(!io.source(scope,draftId))throw Error('观察来源已变更，请重新核对。');
 checkTime();
 return transaction(()=>{
  const current=existing();
  if(current?.state==='active'){
   if(current.rules===serialized)return current.id;
   throw Error('本日已有其他方向配置，请先暂停原观察。');
  }
  if(current){
   if(current.state!=='paused'||current.last_slot>0)throw Error('本次观察已有执行记录。');
   exec("UPDATE rotation_watches SET state='active',scope=?,rules=?,last=NULL WHERE id=?",JSON.stringify(scope),serialized,current.id);
   return current.id;
  }
  const key=id();
  exec("INSERT INTO rotation_watches(id,draft,owner,scope,day,rules,state) VALUES(?,?,?,?,?,?,'active')",
   key,draftId,owner,JSON.stringify(scope),rules.day,serialized);
  return key;
 });
}

export function listRotationWatches(scope:Scope,draftId?:string){
 requireScope(scope,true);
 const owner=strategyOwner(scope);
 const rows=draftId===undefined
  ?all<Watch>('SELECT * FROM rotation_watches WHERE owner=? ORDER BY day DESC,rowid DESC LIMIT 40',owner)
  :all<Watch>('SELECT * FROM rotation_watches WHERE owner=? AND draft=? ORDER BY day DESC LIMIT 20',owner,draftId);
 return rows.filter(w=>defaultIO.source(scope,w.draft)).slice(0,10)
  .map(w=>({id:w.id,draft:w.draft,state:w.state,day:w.day,rules:rotationRules.parse(JSON.parse(w.rules)),last:w.last,
   recent:all<Report>('SELECT '+reportFields+' FROM rotation_reports WHERE watch=? ORDER BY rowid DESC',w.id)}));
}

export function pauseRotationWatch(scope:Scope,draftId:string,watchId:string){
 requireScope(scope,true);
 exec("UPDATE rotation_watches SET state='paused' WHERE id=? AND draft=? AND owner=? AND state IN ('active','finished')",
  watchId,draftId,strategyOwner(scope));
 exec(`UPDATE rotation_reports SET delivery='已暂停' WHERE watch IN
  (SELECT id FROM rotation_watches WHERE id=? AND draft=? AND owner=? AND state='paused') AND delivery='等待私聊连接'`,
  watchId,draftId,strategyOwner(scope));
}

function authorized(w:Watch,s:Scope,io:WatchIO){
 const row=one<{state:string}>('SELECT state FROM rotation_watches WHERE id=?',w.id);
 if(!row||row.state==='paused')return false;
 if(permitted(s,true)&&io.source(s,w.draft))return true;
 exec("UPDATE rotation_watches SET state='paused',last='资料或私聊授权已失效。' WHERE id=?",w.id);
 exec("UPDATE rotation_reports SET delivery='授权已失效' WHERE watch=? AND delivery='等待私聊连接'",w.id);
 return false;
}

function storeReport(w:Watch,kind:Report['kind'],result:Verdict,at:Date,end:number|null,evidence:string){
 exec(`INSERT OR IGNORE INTO rotation_reports(watch,kind,state,reason,at,minute,evidence,receipt,delivery)
 VALUES(?,?,?,?,?,?,?,?,'等待私聊连接')`,w.id,kind,result.state,result.reason,at.toISOString(),end,evidence,id());
}
function message(w:Watch,rules:RotationRules,r:Report,at:Date){
 const summary=r.kind==='summary',sent=localParts(at);
 const late=summary&&(sent.date!==rules.day||sent.minute>summaryMinute+1);
 const heading=summary?'10:00 方向观察小结'+(late?'（补发）':''):'开盘方向观察';
 const label=summary?'09:31–10:00':minuteLabel(r.minute!);
 const next=r.state==='primary'||r.state==='secondary'?'下一步核对该方向是否延续，以及个股自身条件。':
  r.state==='unknown'?'本次资料不足，保持观望。':'尚未形成稳定分化，继续按原计划观察。';
 const previous=summary?all<{kind:'primary'|'secondary';minute:number}>(
  "SELECT kind,minute FROM rotation_reports WHERE watch=? AND kind IN ('primary','secondary') ORDER BY minute",w.id)
  .map(p=>minuteLabel(p.minute)+' '+rules[p.kind].name).join('，'):'';
 const direction=r.state==='primary'||r.state==='secondary'?'相对承接 · '+rules[r.state].name:'';
 return ['知衡 · '+heading,rules.day+' '+label+' 北京时间',direction,r.reason,next,previous?'窗口内曾确认 · '+previous:'',
  '腾讯分钟行情 · 两组样本对照，仅用于观察。'].filter(Boolean).join('\n');
}

// Claim before sending. An interrupted/ambiguous attempt never becomes a second push after restart.
async function flush(w:Watch,s:Scope,rules:RotationRules,send:Send|null,io:WatchIO){
 const ready=all<Report>("SELECT "+reportFields+" FROM rotation_reports WHERE watch=? AND delivery='等待私聊连接' ORDER BY rowid",w.id);
 for(const r of ready){
  const at=io.clock(),{date,minute}=localParts(at);
  if(r.kind!=='summary'&&(date!==w.day||minute!==r.minute!+1)){
   exec("UPDATE rotation_reports SET delivery='已过提醒时点' WHERE receipt=? AND delivery='等待私聊连接'",r.receipt);
   continue;
  }
  if(!send||!authorized(w,s,io))continue;
  const text=message(w,rules,r,at);
  if(!exec("UPDATE rotation_reports SET delivery='送达未知' WHERE receipt=? AND delivery='等待私聊连接'",r.receipt).changes)continue;
  try{
   const result=await send(s.chat,text,r.receipt);
   exec('UPDATE rotation_reports SET delivery=? WHERE receipt=?',result.code===0&&result.messageId?'已送达平台':result.code>0?'发送失败':'送达未知',r.receipt);
  }catch{/* The receipt may already have reached the platform. */}
 }
}

async function observe(w:Watch,s:Scope,rules:RotationRules,end:number,io:WatchIO,recheck:boolean){
 const objects=[rules.primary,rules.secondary].flatMap(g=>[g.benchmark,...g.stocks]);
 const unique=new Map(objects.map(o=>[o.symbol,o]));
 const frames:Record<string,OpeningFrame|null>={};
 await Promise.all(Array.from(unique.values(),async stock=>{
  try{frames[stock.symbol]=await io.frame(stock,rules.day,end);}
  catch{frames[stock.symbol]=null;}
 }));
 const at=io.clock(),local=localParts(at);
 if(local.date!==w.day||local.minute!==end+1||!authorized(w,s,io))return;
 const result=rotationDecision(rules,frames,end,at);
 const qualified=result.state==='primary'||result.state==='secondary';
 // An API may still serve the previous quote seconds after a minute boundary. Retry missing
 // evidence once during this same minute; a later slot must use a new synchronized batch.
 const retryable=result.state==='unknown'&&!recheck&&at.getUTCSeconds()<45;
 const summary=end===summaryMinute&&!retryable;
 const reason=minuteLabel(end)+' · '+result.reason;
 transaction(()=>{
  // A newer slot or a source change can overtake slow reads.
  if(!exec("UPDATE rotation_watches SET last=?,state=? WHERE id=? AND state='active' AND last_slot=?",
   reason,summary?'finished':'active',w.id,end).changes)return;
  if(retryable){
   const retryAt=Math.max(Math.floor(+at/60000)*60000+30000,+at+10000);
   exec('INSERT OR REPLACE INTO rotation_rechecks(watch,minute,after_ms) VALUES(?,?,?)',w.id,end,retryAt);
  }
  if(summary||qualified){
   const evidence=JSON.stringify({source:'腾讯开盘分时',day:rules.day,end,frames});
   if(summary)storeReport(w,'summary',result,at,end,evidence);
   else if(result.state==='primary'||result.state==='secondary')storeReport(w,result.state,result,at,end,evidence);
  }
 });
}

export async function tickRotationWatches(send:Send|null,io=defaultIO){
 type Due=Watch&{unsent:number;retryAfter:number|null};
 const pending=all<Due>(`SELECT w.*,q.after_ms AS retryAfter,
  EXISTS (SELECT 1 FROM rotation_reports r WHERE r.watch=w.id AND r.delivery='等待私聊连接') AS unsent
  FROM rotation_watches w LEFT JOIN rotation_rechecks q ON q.watch=w.id AND q.minute=w.last_slot
  WHERE w.state='active' OR (w.state='finished' AND unsent=1)`);
 for(const w of pending){
  const at=io.clock(),{date,minute}=localParts(at);
  if(date<w.day||(date===w.day&&minute<572))continue;
  if(w.state==='active'&&date===w.day&&minute<=summaryMinute+1&&!w.unsent&&
   (at.getUTCSeconds()<5||(w.last_slot===minute-1&&(w.retryAfter===null||+at<w.retryAfter))))continue;
  if(w.state==='finished'&&!send)continue;
  const s:Scope=JSON.parse(w.scope),rules=rotationRules.parse(JSON.parse(w.rules));
  if(!authorized(w,s,io))continue;
  if(w.state==='active'){
   if(date>w.day||minute>summaryMinute+1){
    const reason='10:00 最后一轮没有留存完整的同时点判断，无法确认窗口结束时哪个方向更强。';
    transaction(()=>{
     if(exec("UPDATE rotation_watches SET state='finished',last=? WHERE id=? AND state='active'",reason,w.id).changes)
      storeReport(w,'summary',{state:'unknown',reason},at,null,'{}');
    });
   }else if(at.getUTCSeconds()>=5){
    const end=minute-1;
    const first=exec("UPDATE rotation_watches SET last_slot=? WHERE id=? AND state='active' AND last_slot<?",end,w.id,end).changes;
    if(first)exec('DELETE FROM rotation_rechecks WHERE watch=?',w.id);
    const recheck=!first&&exec('DELETE FROM rotation_rechecks WHERE watch=? AND minute=? AND after_ms<=?',w.id,end,+at).changes>0;
    if(first||recheck)await observe(w,s,rules,end,io,recheck);
   }
  }
  await flush(w,s,rules,send,io);
 }
}
