import {db,one,all,exec,now,transaction} from '../db';
import {requireScope,type Scope} from '../feishu/unified-store';
import {localParts} from '../observation/calendar';
import {marketProposalValid} from './proposal-store';
import {rulesSchema} from './rules';

db.exec(`CREATE TABLE IF NOT EXISTS personal_watch_feedback(
 id INTEGER PRIMARY KEY AUTOINCREMENT, watch TEXT NOT NULL REFERENCES personal_watches(id) ON DELETE CASCADE,
 message_id TEXT NOT NULL, body TEXT, at TEXT NOT NULL, previous INTEGER REFERENCES personal_watch_feedback(id),
 state TEXT NOT NULL CHECK(state IN ('current','superseded','deleted')), UNIQUE(watch,message_id));
 CREATE INDEX IF NOT EXISTS personal_watch_feedback_watch ON personal_watch_feedback(watch,state,id);`);

type ReviewPlan={id:string;state:string;created_at:string;until_day:string|null;rules:string;original:string;buy_day:string|null;last_result:string|null};
type Feedback={id:number;body:string;at:string;previous:number|null};
type Audit={key:string;status:string;detail:string};
type Trade={kind:string;at:string;detail:string};

function planFor(s:Scope,id:string){
 requireScope(s,true);
 const owner=JSON.stringify([s.app,s.tenant,s.sender,s.chat,s.generation]);
 return one<ReviewPlan>('SELECT * FROM personal_watches WHERE owner=? AND id=?',owner,id);
}
function currentNotes(watch:string){
 return all<Feedback>("SELECT * FROM personal_watch_feedback WHERE watch=? AND state='current' ORDER BY id",watch);
}
export function latestWatchFeedbackId(s:Scope,id:string){
 return planFor(s,id)?currentNotes(id).at(-1)?.id??null:null;
}
function dateOf(value?:string){
 if(!value||!Number.isFinite(Date.parse(value)))return '日期未记录';
 return localParts(value).date;
}
function excerpt(value:string,len:number){
 const text=value.trim();
 return text.length>len?text.slice(0,len)+'…':text;
}
function eventSource(row:Audit){
 let detail:{at?:string;reason?:string;evidence?:{stock?:{price?:number;dayLow?:number}}}={};
 try{const parsed=JSON.parse(row.detail);if(parsed&&typeof parsed==='object')detail=parsed;}catch{/* Older rows can contain plain text. */}
 const date=typeof detail.at==='string'?dateOf(detail.at):row.key.match(/:(\d{4}-\d\d-\d\d)$/)?.[1]??'日期未记录';
 const reason=typeof detail.reason==='string'?detail.reason:'原因未结构化保存';
 const price=detail.evidence?.stock?.price,low=detail.evidence?.stock?.dayLow;
 const values=[Number.isFinite(low)&&'当日低点 '+low,Number.isFinite(price)&&'当时价 '+price].filter(Boolean).join('，');
 return {key:row.key,date,reason,values,status:row.status};
}
const states:Record<string,string>={draft:'草稿',active:'观察入场',expired:'已到期',holding:'持仓跟踪中',paused:'已暂停',ended:'已结束'};
function review(s:Scope,id:string,sources:boolean){
 const p=planFor(s,id);if(!p||!marketProposalValid(s,id))return null;
 const rules=rulesSchema.safeParse(JSON.parse(p.rules)),r=rules.success?rules.data:null;
 const events=all<Audit>('SELECT key,detail,status FROM personal_watch_events WHERE watch=? ORDER BY rowid',id).map(eventSource);
 const trades=all<Trade>("SELECT kind,at,detail FROM personal_watch_log WHERE watch=? AND kind IN ('已买','已减仓','已清仓') ORDER BY rowid",id);
 const notes=currentNotes(id);
 const name=r?.stock.name??'个人策略';
 const lines=[name+' · '+id+' · '+(states[p.state]??'状态待核对')];
 if(sources){
  lines.push('计划原文（保存于 '+dateOf(p.created_at)+'）',excerpt(p.original,1800));
  for(const e of events.slice(-20))lines.push(e.date+' ['+e.key+'] '+e.reason+(e.values?'，'+e.values:'')+'。'+e.status);
  if(events.length>20)lines.push('上面展示最近20条提醒，完整明细可从本机导出。');
  for(const t of trades)lines.push(dateOf(t.at)+' 本人登记「'+t.detail+'」');
 }else{
  // Prefer an explicit, verbatim rationale if the owner gave one; a price threshold alone has no motive.
  const rationale=p.original.split(/[。！？；\n]/).map(x=>x.trim()).find(x=>x.length>=6&&x.length<=160&&/我(?:之所以|担心|希望|看重|在意|想验证)|(?:因为|为了).{2,}/.test(x));
  if(rationale)lines.push('计划原文（'+dateOf(p.created_at)+'）「'+rationale+'」');
  if(r)lines.push('原计划等价格回到 '+r.floor+'–'+r.zoneTop+'，再看尾盘修复及同题材配合。');
  const entry=events.filter(e=>e.key.startsWith('entry:')),invalid=events.filter(e=>e.key.startsWith('invalid:'));
  if(entry.length||invalid.length)lines.push('入场条件提醒 '+entry.length+' 次，当日入场失效 '+invalid.length+' 次。');
  const last=events.at(-1);
  if(last)lines.push('最近一条（'+last.date+'）'+last.reason+(last.values?'，'+last.values:'')+'。');
  else lines.push('尚无已记录的条件提醒。');
  if(trades.length)lines.push('本人登记'+trades.map(t=>dateOf(t.at)+' '+t.kind).join('、')+'。');
 }
 if(!trades.length)lines.push(p.buy_day?'登记买入日 '+p.buy_day+'，缺少操作日志。':'目前没有成交登记，实际操作未知。');
 if(p.last_result?.includes('待核验'))lines.push('最近检查待核验，'+excerpt(p.last_result,150));
 if(!notes.length&&!sources)lines.push('本人当时的处理理由尚待补充。');
 for(const n of (sources?notes:notes.slice(-2)))lines.push('本人'+(n.previous?'更正':'补充')+' F-'+n.id+'（'+dateOf(n.at)+'）「'+excerpt(n.body,sources?600:160)+'」');
 if(!sources&&notes.length>2)lines.push('另有 '+(notes.length-2)+' 条本人补充，可查看依据。');
 return lines.join('\n');
}
export function readWatchReview(s:Scope,id:string){return review(s,id,false);}
export function watchReviewSources(s:Scope,id:string){return review(s,id,true);}

export function writeWatchFeedback(s:Scope,id:string,action:'add'|'correct'|'delete',text:string,expectedNoteId?:number){
 if(!planFor(s,id))return '未找到本人的这项策略。';
 const body=text.trim();
 if(action!=='delete'&&(!body||body.length>3000))return '请写下需要保存的说明，最多3000字。';
 if(!s.messageId)throw Error('缺少本人消息编号');
 return transaction(()=>{
  const seen=one<{id:number}>('SELECT id FROM personal_watch_feedback WHERE watch=? AND message_id=?',id,s.messageId);
  if(seen)return '这条消息已处理。';
  const active=currentNotes(id);
  if(action!=='add'&&!expectedNoteId&&active.length>1)return '请选择要'+(action==='correct'?'更正':'删除')+'的说明：'+active.map(n=>'F-'+n.id+'「'+excerpt(n.body,24)+'」').join('、')+'。';
  const previous=action==='add'?null:active.find(n=>expectedNoteId?n.id===expectedNoteId:true);
  if(action!=='add'&&!previous)return '这条说明已更新或没有可修改的本人说明，请查看当前回顾。';
  if(action==='delete'&&previous){
   // Erase every superseded wording in this chain while preserving replay deduplication.
   exec(`WITH RECURSIVE chain(id,previous) AS (
    SELECT id,previous FROM personal_watch_feedback WHERE watch=? AND id=?
    UNION ALL SELECT f.id,f.previous FROM personal_watch_feedback f JOIN chain ON f.id=chain.previous WHERE f.watch=?
   ) UPDATE personal_watch_feedback SET body=NULL,state='deleted' WHERE watch=? AND id IN (SELECT id FROM chain)`,id,previous.id,id,id);
  }else if(previous)exec("UPDATE personal_watch_feedback SET state='superseded' WHERE watch=? AND id=?",id,previous.id);
  const note=one<{id:number}>(`INSERT INTO personal_watch_feedback(watch,message_id,body,at,previous,state)
    VALUES(?,?,?,?,?,?) RETURNING id`,id,s.messageId,action==='delete'?null:body,now(),previous?.id??null,action==='delete'?'deleted':'current')!;
  if(action==='delete')return '已删除这条本人说明及它的旧版本。';
  return (action==='correct'?'已保存更正':'已保存本人说明')+' F-'+note.id+'，以后回顾这项计划时会采用你的原话。';
 });
}
