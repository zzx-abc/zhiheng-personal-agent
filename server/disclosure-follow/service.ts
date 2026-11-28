import {all,db,exec,id,one,transaction} from '../db';
import {permitted,requireScope,scopeFor,type Scope} from '../feishu/unified-store';
import {readPost} from '../feishu/content';
import {listDisclosures,inspectDisclosure,type Disclosure,type Inspection} from './source';

type State='active'|'paused'|'stopped';
type Status='baseline'|'checked'|'partial'|'failed'|'interrupted';
type Stock={name:string;symbol:string};
type Inputs={list:typeof listDisclosures;inspect:typeof inspectDisclosure};
const live:Inputs={list:listDisclosures,inspect:inspectDisclosure};
const dayMs=86400_000;
const chinaDay=(d:Date)=>new Date(+d+8*3600_000).toISOString().slice(0,10);
const shiftDay=(day:string,days:number)=>new Date(Date.parse(day+'T00:00:00Z')+days*dayMs).toISOString().slice(0,10);
const plus=(d:Date,minutes:number)=>new Date(+d+minutes*60000).toISOString();
function nextDaily(at:Date){const today=new Date(chinaDay(at)+'T19:30:00+08:00');return new Date(+today+(+today>+at?0:dayMs)).toISOString();}
const owner=(s:Scope)=>JSON.stringify([s.app,s.tenant,s.sender,s.chat,s.generation]);
const key=(s:string)=>s.toUpperCase().replace(/^F-(.*)$/,(_,suffix:string)=>'F-'+suffix.toLowerCase());

db.exec(`
CREATE TABLE IF NOT EXISTS disclosure_follows(
 id TEXT PRIMARY KEY,owner TEXT NOT NULL,run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
 symbol TEXT NOT NULL,name TEXT NOT NULL,question TEXT NOT NULL,
 origin TEXT REFERENCES records(id) ON DELETE CASCADE,origin_quote TEXT,
 state TEXT NOT NULL,created_at TEXT NOT NULL,next_at TEXT,cursor TEXT,baseline_day TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1,checking TEXT);
CREATE INDEX IF NOT EXISTS disclosure_due ON disclosure_follows(state,next_at);
CREATE TABLE IF NOT EXISTS disclosure_checks(
 id TEXT PRIMARY KEY,follow TEXT NOT NULL REFERENCES disclosure_follows(id) ON DELETE CASCADE,
 at TEXT NOT NULL,status TEXT NOT NULL,summary TEXT NOT NULL,range_from TEXT,range_to TEXT);
CREATE TABLE IF NOT EXISTS disclosure_documents(
 follow TEXT NOT NULL REFERENCES disclosure_follows(id) ON DELETE CASCADE,document TEXT NOT NULL,title TEXT NOT NULL,
 day TEXT NOT NULL,url TEXT NOT NULL,state TEXT NOT NULL,priority INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,
 retry_at TEXT,reason TEXT,proof TEXT,receipt TEXT UNIQUE,delivery TEXT,message_id TEXT,
 PRIMARY KEY(follow,document));
CREATE INDEX IF NOT EXISTS disclosure_notice_queue ON disclosure_documents(delivery);
CREATE TABLE IF NOT EXISTS disclosure_gaps(follow TEXT NOT NULL REFERENCES disclosure_follows(id) ON DELETE CASCADE,
 day TEXT NOT NULL,retry_at TEXT NOT NULL,baseline INTEGER NOT NULL,PRIMARY KEY(follow,day));
-- A presented list may reference multiple mandates. The text is one rendered
-- reply, so invalidate that reply without touching independent runs or user input.
CREATE VIEW IF NOT EXISTS disclosure_reply_references AS
 SELECT r.id AS run_id, ref.value ->> '$.id' AS follow FROM runs r,
 json_each(CASE WHEN json_valid(r.result) THEN r.result END,'$.feishu.disclosureView') ref
 WHERE r.mode='feishu_ingest' AND ref.type='object';
CREATE TRIGGER IF NOT EXISTS disclosure_remove_derived_replies BEFORE DELETE ON disclosure_follows BEGIN
 DELETE FROM feishu_replies WHERE run_id IN (SELECT run_id FROM disclosure_reply_references WHERE follow=OLD.id);
 UPDATE runs SET result=NULL,status='stale' WHERE id IN (SELECT run_id FROM disclosure_reply_references WHERE follow=OLD.id);
END;
-- A reply computed just before deletion may finish persisting after it.
CREATE TRIGGER IF NOT EXISTS disclosure_reject_deleted_reply AFTER UPDATE OF result ON runs
 WHEN NEW.mode='feishu_ingest' AND NEW.result IS NOT NULL AND EXISTS(
  SELECT 1 FROM disclosure_reply_references ref WHERE ref.run_id=NEW.id AND NOT EXISTS(
   SELECT 1 FROM disclosure_follows f WHERE f.id=ref.follow)) BEGIN
 UPDATE runs SET result=NULL,status='stale' WHERE id=NEW.id;
END;
`);
type Task={id:string;owner:string;run_id:string;symbol:string;name:string;question:string;origin:string|null;origin_quote:string|null;
 state:State;created_at:string;next_at:string|null;cursor:string|null;baseline_day:string;revision:number;checking:string|null};
type DocumentRow={follow:string;document:string;title:string;day:string;url:string;state:string;proof:string|null;receipt:string|null;delivery:string|null;message_id:string|null;attempts:number};
type Check={at:string;status:Status;summary:string};
type Finding={date:string;title:string;url:string;quote:string;excerpt:string;locator:string;finding:string;delivery:string};
export type FollowView={id:string;stock:Stock;question:string;state:State;createdAt:string;nextAt:string|null;lastCheck:Check|null;lastFinding:Finding|null;checking:boolean;baselineReady:boolean};
function task(k:string){return one<Task>('SELECT * FROM disclosure_follows WHERE id=?',key(k));}
function inbox(runId:string,s:Scope,savedSource=false){
 const bound=scopeFor(runId);
 if(!bound||bound.scene!=='p2p'||owner(bound)!==owner(s))return null;
 const row=one<{type:string;content:string}>(`SELECT i.type,i.content FROM feishu_inbox i JOIN runs r ON r.id=i.run_id
 WHERE i.run_id=? AND i.generation=? AND i.sender=? AND i.chat=? AND i.message_id=? AND r.mode='feishu_ingest'
 AND r.status NOT IN ('cancelled','failed') AND (r.status!='stale' OR ?=1)`,runId,s.generation,s.sender,s.chat,bound.messageId,savedSource?1:0);
 if(!row)return null;
 try{const raw=JSON.parse(row.content);return row.type==='text'?String(raw.text||''):row.type==='post'?readPost(raw).text:null;}catch{return null;}
}
function originalCurrent(recordId:string,quote:string,s:Scope){
 const r=one<{run_id:string|null;content:string}>(`SELECT r.run_id,r.content FROM records r WHERE r.id=? AND role='user' AND kind IN ('note','message')
 AND NOT EXISTS(SELECT 1 FROM memories m WHERE m.source_id=r.id AND m.status='withdrawn')
 AND NOT EXISTS(SELECT 1 FROM topics t WHERE t.id=r.topic_id AND t.status!='active')
 AND NOT EXISTS(SELECT 1 FROM record_context c JOIN records changed ON changed.id=c.record_id WHERE c.parent_id=r.id AND changed.kind='correction')`,recordId);
 if(!r?.content.includes(quote))return false;
 if(one("SELECT 1 FROM sqlite_master WHERE name='judgment_corrections'")&&one('SELECT 1 FROM judgment_corrections WHERE record_id=?',recordId))return false;
 if(r.run_id)return !!inbox(r.run_id,s,true)?.includes(quote)&&!!one("SELECT 1 FROM sqlite_master WHERE name='judgment_turns'")&&
   !!one('SELECT 1 FROM judgment_turns WHERE record_id=? AND run_id=?',recordId,r.run_id);
 return !!one('SELECT 1 FROM record_context WHERE record_id=?',recordId)&&!scopeFor(recordId);
}
function originCurrent(t:Task,s:Scope){
 // A model's old reply may be stale after an unrelated memory edit. Its user
 // message remains a source only while its identity, wording and corrections validate.
 const command=inbox(t.run_id,s,true);
 return !!command&&(t.origin?!!t.origin_quote&&(t.origin_quote.includes(t.question)||command.includes(t.question))&&originalCurrent(t.origin,t.origin_quote,s):command.includes(t.question));
}
function permission(t:Task){const s=scopeFor(t.run_id);return s&&owner(s)===t.owner&&permitted(s,true)&&originCurrent(t,s)?s:null;}
function owned(s:Scope,k:string){requireScope(s,true);const t=task(k);return t&&owner(s)===t.owner?t:null;}
function finding(row?:DocumentRow):Finding|null{
 if(!row?.proof)return null;
 const evidence=JSON.parse(row.proof) as Extract<Inspection,{status:'matched'}>;
 return {date:row.day,title:row.title,url:row.url,quote:evidence.quote,locator:evidence.locator,excerpt:evidence.excerpt,
  finding:evidence.finding,delivery:row.delivery||'pending'};
}
function view(t:Task,exact?:DocumentRow):FollowView{
 const last=one<Check>("SELECT at,status,summary FROM disclosure_checks WHERE follow=? AND status!='running' ORDER BY rowid DESC LIMIT 1",t.id);
 const match=exact||one<DocumentRow>("SELECT * FROM disclosure_documents WHERE follow=? AND proof IS NOT NULL ORDER BY day DESC,rowid DESC LIMIT 1",t.id);
 return {id:t.id,stock:{name:t.name,symbol:t.symbol},question:t.question,state:t.state,createdAt:t.created_at,nextAt:t.next_at,
  lastCheck:last||null,lastFinding:finding(match),checking:!!t.checking,baselineReady:!!t.cursor&&!one('SELECT 1 FROM disclosure_gaps WHERE follow=? AND baseline=1',t.id)};
}
export function getFollow(s:Scope,k:string){const t=owned(s,k);return t&&permission(t)?view(t):null;}
export function listFollows(s:Scope){requireScope(s,true);return all<Task>('SELECT * FROM disclosure_follows WHERE owner=? ORDER BY rowid DESC',owner(s)).filter(permission).map(t=>view(t));}
type CreateInput={stock:Stock;question:string;origin?:{recordId:string;quote:string}|null};
export function createFollow(s:Scope,input:CreateInput,runId:string):FollowView{
 requireScope(s,true);
 const command=inbox(runId,s),bound=scopeFor(runId);
 const q=input.question.trim(),{stock,origin}=input;
 if(!command||bound?.eventId!==s.eventId||bound?.messageId!==s.messageId||!q||q.length>1000||!stock.name.trim()||stock.name.length>30||
   !/^(?:sh(?:60|68)|sz(?:00|30))\d{4}$/.test(stock.symbol))throw Error('无法核对此次委托的来源或证券。');
 if(origin?(!(origin.quote.includes(q)||command.includes(q))||!originalCurrent(origin.recordId,origin.quote,s)):!command.includes(q))throw Error('找不到本人这段有效原话。');
 return transaction(()=>{
  const existing=one<Task>(`SELECT * FROM disclosure_follows WHERE owner=? AND (run_id=? OR
   (state='active' AND symbol=? AND question=? AND origin IS ?)) ORDER BY rowid DESC LIMIT 1`,owner(s),runId,stock.symbol,q,origin?.recordId||null);
  if(existing&&permission(existing))return view(existing);
  const created=one<{created_at:string}>('SELECT created_at FROM runs WHERE id=?',runId)!.created_at;
  const k='F-'+id().slice(0,8);
  exec(`INSERT INTO disclosure_follows(id,owner,run_id,symbol,name,question,origin,origin_quote,state,created_at,next_at,baseline_day)
   VALUES(?,?,?,?,?,?,?,?,'active',?,?,?)`,k,owner(s),runId,stock.symbol,stock.name,q,origin?.recordId||null,origin?.quote||null,created,created,chinaDay(new Date(created)));
  return view(task(k)!);
 });
}
function invalidate(k:string){
 exec("UPDATE disclosure_checks SET status='interrupted',summary='委托或来源发生变化，本次检查已中止。' WHERE follow=? AND status='running'",k);
 exec("UPDATE disclosure_documents SET delivery='cancelled' WHERE follow=? AND delivery='queued'",k);
 exec("UPDATE disclosure_documents SET delivery='unknown' WHERE follow=? AND delivery='sending'",k);
 exec('UPDATE disclosure_follows SET revision=revision+1,checking=NULL,next_at=NULL WHERE id=?',k);
}
export function changeFollow(s:Scope,k:string,state:State,at=new Date()):FollowView{
 const t=owned(s,k);if(!t||!permission(t))throw Error('找不到有效的本人委托。');
 if(t.state===state)return view(t);
 if(t.state==='stopped')throw Error('此委托已结束，请重新说明需要跟进的问题。');
 return transaction(()=>{
  invalidate(t.id);
  if(state==='active'){
   // Restart from a new baseline, including for a resume later on the same day.
   exec("DELETE FROM disclosure_gaps WHERE follow=?",t.id);
   exec("UPDATE disclosure_documents SET state='skipped' WHERE follow=? AND state IN ('pending','unreadable','deferred')",t.id);
  }
  exec('UPDATE disclosure_follows SET state=?,next_at=?,baseline_day=?,cursor=? WHERE id=?',state,state==='active'?at.toISOString():null,
    state==='active'?chinaDay(at):t.baseline_day,state==='active'?null:t.cursor,t.id);
  return view(task(t.id)!);
 });
}
export function deleteFollow(s:Scope,k:string){const t=owned(s,k);if(!t)return false;return !!exec('DELETE FROM disclosure_follows WHERE id=?',t.id).changes;}
export function requestFollowCheck(s:Scope,k:string,at=new Date()):FollowView{
 const t=owned(s,k);if(!t||!permission(t)||t.state!=='active')throw Error('此委托未启用，请先查看当前状态。');
 if(!t.checking)transaction(()=>{
  // A manual recheck reopens a bounded set of unreadable PDFs. The counter is
  // kept, so a persistent scan returns to the acknowledged gap after one try.
  exec(`UPDATE disclosure_documents SET state='unreadable',retry_at=NULL WHERE rowid IN (
   SELECT rowid FROM disclosure_documents WHERE follow=? AND state='deferred' ORDER BY attempts,day DESC LIMIT 3)`,t.id);
  exec('UPDATE disclosure_follows SET next_at=? WHERE id=?',at.toISOString(),t.id);
 });
 return view(task(t.id)!);
}
function claim(at:Date){
 return transaction(()=>{
  // Invalid scopes are retired from scheduling so they do not starve other owners or generations.
  for(const t of all<Task>("SELECT * FROM disclosure_follows WHERE state='active' AND next_at<=? AND checking IS NULL ORDER BY next_at,rowid",at.toISOString())){
   if(!permission(t)){invalidate(t.id);exec("UPDATE disclosure_follows SET state='paused' WHERE id=?",t.id);continue;}
   const run=id();
   exec('UPDATE disclosure_follows SET checking=? WHERE id=?',run,t.id);
   exec("INSERT INTO disclosure_checks(id,follow,at,status,summary) VALUES(?,?,?,'running','正在查询巨潮公告和原文。')",run,t.id,at.toISOString());
   return {...t,checking:run};
  }
  return null;
 });
}
function stillCurrent(t:Task){
 const fresh=task(t.id);
 return !!fresh&&fresh.state==='active'&&fresh.revision===t.revision&&fresh.checking===t.checking&&!!permission(fresh);
}
function addDocuments(t:Task,items:Disclosure[],baseline:boolean){
 for(const item of items){
  const significant=/年度报告|季度报告|半年度|经营|业绩|合同|订单|销售|营收/.test(item.title);
  exec(`INSERT OR IGNORE INTO disclosure_documents(follow,document,title,day,url,state,priority)
   VALUES(?,?,?,?,?,?,?)`,t.id,item.id,item.title,item.date,item.url,baseline?'baseline':'pending',significant?1:0);
 }
}
function finish(t:Task,status:Status,summary:string,next:string,from:string,to:string){
 exec('UPDATE disclosure_checks SET status=?,summary=?,range_from=?,range_to=? WHERE id=? AND status=\'running\'',status,summary,from,to,t.checking);
 exec('UPDATE disclosure_follows SET checking=NULL,next_at=? WHERE id=? AND checking=?',next,t.id,t.checking);
}
export async function tickDisclosureFollows(at=new Date(),inputs:Inputs=live):Promise<boolean>{
 const t=claim(at);if(!t)return false;
 const stock={name:t.name,symbol:t.symbol},today=chinaDay(at),baseline=t.cursor===null;
 // Re-read the latest completed date for announcements added later on the same date.
 const from=t.cursor||t.baseline_day;
 let to=baseline?t.baseline_day:[today,shiftDay(from,5)].sort()[0];
 try{
  const signal=AbortSignal.timeout(60000);
  let listing=await inputs.list({stock,from,to,signal});
  if(!stillCurrent(t))return true;
  if(!listing.complete&&to!==from){
   to=from;listing=await inputs.list({stock,from,to,signal});
   if(!stillCurrent(t))return true;
  }
  transaction(()=>{
   // Rows missed in an incomplete first snapshot may predate the mandate.
   // A later successful overlapping query cannot turn those rows into new evidence.
   const uncertainBaseline=!!one('SELECT 1 FROM disclosure_gaps WHERE follow=? AND baseline=1',t.id);
   if(uncertainBaseline){
    addDocuments(t,listing.items.filter(item=>item.date===t.baseline_day),true);
    addDocuments(t,listing.items.filter(item=>item.date!==t.baseline_day),baseline);
   }else addDocuments(t,listing.items,baseline);
   if(!listing.complete)exec('INSERT OR IGNORE INTO disclosure_gaps VALUES(?,?,?,?)',t.id,from,plus(at,240),baseline?1:0);
   if(listing.complete)exec('DELETE FROM disclosure_gaps WHERE follow=? AND day BETWEEN ? AND ?',t.id,from,to);
   // Moving beyond a capped single day is safe only because that day's gap is retained separately.
   const cursor=to===from&&to<today&&!baseline?shiftDay(to,1):to;
   exec('UPDATE disclosure_follows SET cursor=? WHERE id=?',cursor,t.id);
  });
  const gap=one<{day:string;baseline:number}>('SELECT day,baseline FROM disclosure_gaps WHERE follow=? AND retry_at<=? ORDER BY retry_at LIMIT 1',t.id,at.toISOString());
  if(gap){
   exec('UPDATE disclosure_gaps SET retry_at=? WHERE follow=? AND day=?',plus(at,240),t.id,gap.day);
   try{
    const retry=await inputs.list({stock,from:gap.day,to:gap.day,signal});
    if(!stillCurrent(t))return true;
    transaction(()=>{addDocuments(t,retry.items,!!gap.baseline);if(retry.complete)exec('DELETE FROM disclosure_gaps WHERE follow=? AND day=?',t.id,gap.day);});
   }catch{/* The durable gap remains visible and has a retry time. */}
  }
  const rows=all<DocumentRow>(`SELECT * FROM disclosure_documents WHERE follow=? AND state IN ('pending','unreadable')
   AND (retry_at IS NULL OR retry_at<=?) ORDER BY attempts,priority DESC,day DESC,rowid LIMIT 3`,t.id,at.toISOString());
  let found=0;
  for(const row of rows){
   if(!stillCurrent(t))return true;
   let result:Inspection;
   try{result=await inputs.inspect({stock,question:t.question.includes(stock.name)?t.question:stock.name+'的'+t.question,
      askedAt:t.origin&&t.origin_quote?.includes(t.question)?one<{created_at:string}>('SELECT created_at FROM records WHERE id=?',t.origin)!.created_at:t.created_at,
      item:{id:row.document,title:row.title,date:row.day,url:row.url},signal});}
   catch{result={status:'unreadable',reason:'未能读取或核验公告正文。'};}
   if(!stillCurrent(t))return true;
   if(result.status==='matched'){
    exec("UPDATE disclosure_documents SET state='matched',attempts=attempts+1,proof=?,receipt=?,delivery='queued',reason=NULL WHERE follow=? AND document=?",
      JSON.stringify(result),id(),t.id,row.document);found++;
   }else{
    const state=result.status==='unreadable'&&row.attempts>=2?'deferred':result.status;
    const retryAt=state==='unreadable'?plus(at,row.attempts===0?60:1440):null;
    exec('UPDATE disclosure_documents SET state=?,attempts=attempts+1,retry_at=?,reason=? WHERE follow=? AND document=?',
     state,retryAt,result.status==='unreadable'?result.reason:null,t.id,row.document);
   }
  }
  if(!stillCurrent(t))return true;
  const n=(sql:string)=>one<{n:number}>('SELECT count(*) n FROM '+sql,t.id)!.n;
  const pending=n("disclosure_documents WHERE follow=? AND state='pending'");
  const unreadable=n("disclosure_documents WHERE follow=? AND state='unreadable'");
  const deferred=n("disclosure_documents WHERE follow=? AND state='deferred'");
  const gaps=n('disclosure_gaps WHERE follow=?');
  const behind=to<today,partial=gaps>0||pending>0||unreadable>0||deferred>0||behind;
  const detail=[baseline?'建立目录基线，已列出的历史公告不发送。':'检查巨潮公告 '+from+' 至 '+to+'。',
   '目录列出 '+listing.items.length+' 份。',rows.length?'本轮核对 '+rows.length+' 份，找到 '+found+' 条有原文的回应。':'',
   pending?'还有 '+pending+' 份待查。':'',unreadable?'有 '+unreadable+' 份正文暂未核实。':'',deferred?'有 '+deferred+' 份多次未能读取，可手动重查。':'',gaps?'有 '+gaps+' 天的目录尚不完整。':'',
   behind?'正在按日期补查。':''].join('');
  const retry=one<{n:string|null}>('SELECT min(retry_at) n FROM disclosure_documents WHERE follow=? AND state=\'unreadable\'',t.id)?.n;
  const gapRetry=one<{n:string|null}>('SELECT min(retry_at) n FROM disclosure_gaps WHERE follow=?',t.id)?.n;
  const next=[nextDaily(at),...(pending||behind?[plus(at,10)]:[]),...[retry,gapRetry].filter((v):v is string=>!!v)].sort()[0];
  finish(t,partial?'partial':baseline?'baseline':'checked',detail,next,from,to);
 }catch{
  if(stillCurrent(t))finish(t,'failed','本轮未能完成巨潮公告检查，已保留之前的执行记录和待核实文件。',plus(at,60),from,to);
 }finally{
  // Revocation during a request must invalidate the claim, including any queued proof.
  const fresh=task(t.id);
  if(fresh?.checking===t.checking&&!stillCurrent(t))transaction(()=>{invalidate(t.id);exec("UPDATE disclosure_follows SET state='paused' WHERE id=?",t.id);});
 }
 return true;
}
export function recoverDisclosureFollows(at=new Date()){
 transaction(()=>{
  exec("UPDATE disclosure_checks SET status='interrupted',summary='后台上次检查中断，已重新排队。' WHERE status='running'");
  exec("UPDATE disclosure_follows SET checking=NULL,next_at=? WHERE checking IS NOT NULL AND state='active'",at.toISOString());
  exec("UPDATE disclosure_documents SET delivery='unknown' WHERE delivery='sending'");
 });
}
export function currentDisclosureNotice(receipt:string){
 const row=one<DocumentRow>("SELECT * FROM disclosure_documents WHERE receipt=? AND delivery='sending'",receipt);
 const t=row&&task(row.follow),s=t&&t.state==='active'&&permission(t),f=finding(row);
 if(!row||!t||!s||!f)return null;
 const question=t.question.length>85?t.question.slice(0,84)+'…':t.question;
 const levelInQuote=/\d[\d.,\s]*(?:亿|万)?(?:元|笔|单|个百分点|[%％])/.test(f.quote);
 const levelInFinding=/\d[\d.,]*\s*(?:亿|万|元|笔|单|个百分点|[%％])/.test(f.finding);
 const text=[t.name+' · '+f.finding,'对应你先前的关注「'+question+'」'];
 if(levelInQuote&&!levelInFinding&&f.quote.length<=160)text.push('公告披露「'+f.quote+'」');
 text.push(f.date+'《'+f.title+'》'+f.locator,f.url,'回复“看依据”可展开原文。');
 return {id:receipt,scope:s,followId:t.id,text:text.join('\n')};
}
export function claimDisclosureNotice(_at=new Date()){
 return transaction(()=>{
  for(const row of all<{receipt:string}>("SELECT receipt FROM disclosure_documents WHERE delivery='queued' ORDER BY rowid")){
   exec("UPDATE disclosure_documents SET delivery='sending' WHERE receipt=? AND delivery='queued'",row.receipt);
   const notice=currentDisclosureNotice(row.receipt);
   if(notice)return notice;
   finishDisclosureNotice(row.receipt,'cancelled');
  }
  return null;
 });
}
export function finishDisclosureNotice(receipt:string,status:'sent'|'failed'|'unknown'|'cancelled',messageId?:string){
 // If a pause races an already-submitted request its status is provisionally
 // unknown. A later concrete platform acknowledgment resolves that uncertainty.
 const acknowledged=status==='sent'&&!!messageId;
 exec(`UPDATE disclosure_documents SET delivery=?,message_id=? WHERE receipt=?
  AND (delivery='sending' OR (delivery='unknown' AND ?=1))`,
  status==='sent'&&!messageId?'unknown':status,messageId||null,receipt,acknowledged?1:0);
}
export function followForMessage(s:Scope,message:string){
 requireScope(s,true);
 const row=one<DocumentRow>(`SELECT d.* FROM disclosure_documents d JOIN disclosure_follows f ON f.id=d.follow
  WHERE f.owner=? AND d.message_id=? AND d.delivery='sent'`,owner(s),message);
 const t=row&&owned(s,row.follow);return t&&permission(t)?view(t,row):null;
}
export function exportDisclosureFollows(){
 const entries=all<Task>('SELECT * FROM disclosure_follows ORDER BY rowid').filter(permission);
 return {follows:entries.map(t=>view(t)),checks:entries.flatMap(t=>all('SELECT follow,at,status,summary,range_from,range_to FROM disclosure_checks WHERE follow=? ORDER BY rowid',t.id)),
 documents:entries.flatMap(t=>all('SELECT follow,document,title,day,url,state,reason,proof,delivery FROM disclosure_documents WHERE follow=? ORDER BY rowid',t.id))};
}
