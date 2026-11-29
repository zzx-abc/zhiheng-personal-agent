import {createHash} from 'node:crypto';
import {all,one} from '../db';
import {readPost} from '../feishu/content';
import './db';
import {permitted,type Scope} from '../feishu/unified-store';
import {themeCatalog} from '../observation/themes';
import {rulesSchema} from '../personal-watch/rules';
import type {PriorQuestion,QuestionMaterial} from './question-match';

type QuestionRow={id:string;text:string;createdAt:string};
type MaterialRow={id:string;title:string;asset_id:string;createdAt:string;version:number};
type ReceiptRow={id:string;channel:string;sender:string;conversation:string;message_id:string|null;event_key:string};
type Result={questions:PriorQuestion[];material:QuestionMaterial};

function hasTable(name:string){return !!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",name);}

// The receipt belongs to the entry, not the deduplicated file. A missing or mixed identity
// makes the entry's title, purpose and current version unsafe to return to this destination.
export function visibleEntry(key:string,s?:Scope){
 const rows=all<ReceiptRow>(`SELECT i.id,i.channel,i.sender,i.conversation,i.message_id,i.event_key FROM library_submissions x LEFT JOIN library_ingestions i ON i.id=x.ingestion_id WHERE x.entry_id=?`,key);
 return rows.length>0&&rows.every(i=>{
  if(i.channel==='web')return i.sender==='local'&&i.conversation==='local'&&i.message_id===null;
  return !!(s&&i.channel==='feishu'&&i.sender===s.sender&&i.conversation===s.chat&&i.message_id
    &&i.event_key===JSON.stringify([s.app,s.tenant,i.message_id])&&one(`SELECT 1 FROM feishu_scopes
      WHERE app=? AND tenant=? AND sender=? AND chat=? AND scene='p2p' AND generation=? AND message_id=?`,s.app,s.tenant,s.sender,s.chat,s.generation,i.message_id));
 });
}
const activeEntry=`e.owner='local' AND e.status='active' AND e.retention='library'
 AND NOT EXISTS(SELECT 1 FROM library_annotations a WHERE a.entry_id=e.id AND a.status='active' AND a.kind='correction')`;

export function authoredRecords(s?:Scope,options:{before?:string;recordId?:string}={}){
 const {before,recordId}=options;
 const turns=hasTable('judgment_turns');
 const corrected=hasTable('judgment_corrections')?' AND NOT EXISTS(SELECT 1 FROM judgment_corrections j WHERE j.record_id=r.id)':'';
 const local=`(r.run_id IS NULL AND EXISTS(SELECT 1 FROM record_context c WHERE c.record_id=r.id)
   AND NOT EXISTS(SELECT 1 FROM feishu_scopes h WHERE h.run_id=r.id)
   ${turns?'AND NOT EXISTS(SELECT 1 FROM judgment_turns j WHERE j.record_id=r.id)':''})`;
 const dm=s&&turns?` OR EXISTS(SELECT 1 FROM judgment_turns j JOIN feishu_scopes h ON h.run_id=j.run_id
   JOIN runs x ON x.id=j.run_id JOIN feishu_inbox i ON i.run_id=j.run_id
   WHERE j.record_id=r.id AND r.run_id=j.run_id AND h.app=? AND h.tenant=? AND h.sender=? AND h.chat=? AND h.generation=? AND h.scene='p2p'
   AND x.status='succeeded' AND i.sender=h.sender AND i.chat=h.chat AND i.message_id=h.message_id AND i.generation=h.generation
   AND i.content!='{}')`:'';
 return all<QuestionRow>(`SELECT r.id,r.content AS text,r.created_at AS createdAt FROM records r
  WHERE r.role='user' AND r.kind IN ('message','note') AND (? IS NULL OR r.created_at<?) AND (? IS NULL OR r.id=?) AND length(r.content) BETWEEN 2 AND 4000
  AND (${local}${dm}) ${corrected}
  AND NOT EXISTS(SELECT 1 FROM memories m WHERE m.source_id=r.id AND m.status='withdrawn')
  AND NOT EXISTS(SELECT 1 FROM topics t WHERE t.id=r.topic_id AND t.status!='active')
  AND NOT EXISTS(SELECT 1 FROM records changed WHERE changed.kind='correction' AND changed.role='user'
    AND changed.created_at>=r.created_at AND EXISTS(
     SELECT 1 FROM record_context c WHERE c.record_id=changed.id AND c.parent_id=r.id))
  ORDER BY r.created_at DESC,r.rowid DESC LIMIT 150`,before??null,before??null,recordId??null,recordId??null,...(s&&turns?[s.app,s.tenant,s.sender,s.chat,s.generation]:[]));
}

export function authoredPrefix(text:string){
 // An attributed block may span lines or paragraphs. A first-person sentence inside it belongs to the quoted speaker.
 const header=/(?:^|(?<=[。！？!?；;\n]))\s*(?:[【「]?)(?:(?:我(?:来|先)?|帮我|群里)?(?:转发|转述|转贴|转帖|转载|摘录|摘抄|粘贴)(?:自|一|的|下|内容|原文|这|群|文章|新闻|研报|材料|[：:，,。\n]|$)|(?:以下|下面|后面)(?:是|为)?(?:我)?(?:转发|摘录|引用|转载|复制|粘贴|附上|来自|是|为)?(?:的|自)?(?:群聊|原文|文章|材料|研报|作者|群友|他人|别人的)|(?:原文|作者原话|群友原话|文章摘录|材料原文|研报摘录|转载内容)[：:])/;
 const offset=text.search(header);
 return (offset<0?text:text.slice(0,offset)).trim();
}
type InstructionRow={id:string;instruction:string;created_at:string;channel:string;message_id:string|null};
function copiedInstruction(i:InstructionRow,e:{kind:string;mime:string|null;hash:string|null},s?:Scope){
 // For a plain-text capture the receiver can assign the same string to both the asset and the instruction.
 // Only a distinct purpose/attachment caption identifies the person's words.
 if(e.kind==='note')return false;
 if(e.mime==='text/plain'&&createHash('sha256').update(i.instruction).digest('hex')===e.hash)return true;
 if(i.channel!=='feishu'||e.kind!=='article'||!s)return false;
 const inbox=one<{type:string;content:string}>(`SELECT i.type,i.content FROM feishu_inbox i JOIN feishu_scopes h ON h.run_id=i.run_id
  WHERE h.app=? AND h.tenant=? AND h.sender=? AND h.chat=? AND h.generation=? AND h.scene='p2p' AND h.message_id=?`,
  s.app,s.tenant,s.sender,s.chat,s.generation,i.message_id);
 if(!inbox)return true;
 try{
  const raw=JSON.parse(inbox.content);
  const received=inbox.type==='text'?raw?.text:inbox.type==='post'?readPost(raw).text:null;
  return typeof received!=='string'||received.trim()===i.instruction.trim();
 }catch{return true;}
}

function submissionQuestions(before:string,s?:Scope){
 const entries=all<{id:string;kind:string;asset_id:string;created_at:string;mime:string|null;hash:string|null}>(`SELECT e.id,e.kind,e.asset_id,e.created_at,a.mime,a.hash FROM library_entries e LEFT JOIN library_assets a ON a.id=e.asset_id
  WHERE ${activeEntry} AND e.created_at<? AND (e.kind='note' OR EXISTS(SELECT 1 FROM library_submissions x
   JOIN library_ingestions i ON i.id=x.ingestion_id WHERE x.entry_id=e.id AND length(trim(i.instruction)) BETWEEN 2 AND 4000))
  ORDER BY e.created_at DESC,e.rowid DESC LIMIT 150`,before);
 const rows:QuestionRow[]=[];
 for(const e of entries){
  if(!visibleEntry(e.id,s))continue;
  if(e.kind==='note'){
   // Only a text note is the person's own authored material. Never turn a report's body into their question.
   const text=all<{body:string}>(`SELECT c.body FROM library_chunks c JOIN library_assets a ON a.id=c.asset_id
     WHERE a.mime='text/plain' AND c.asset_id=? ORDER BY c.ordinal LIMIT 5`,e.asset_id).map(x=>x.body).join('\n');
   if(text&&text.length<=4000)rows.push({id:'note:'+e.id,text,createdAt:e.created_at});
  }
  for(const i of all<InstructionRow>(`SELECT i.id,i.instruction,i.created_at,i.channel,i.message_id
    FROM library_submissions x JOIN library_ingestions i ON i.id=x.ingestion_id WHERE x.entry_id=? AND i.created_at<?
    AND length(trim(i.instruction)) BETWEEN 2 AND 4000`,e.id,before)){
   if(!copiedInstruction(i,e,s)&&!rows.some(x=>x.id==='submission:'+i.id))rows.push({id:'submission:'+i.id,text:i.instruction,createdAt:i.created_at});
  }
 }
 return rows;
}

function visibleNames(s?:Scope){
 const names=new Set(themeCatalog().flatMap(t=>t.members.filter(m=>m.verified).map(m=>m.name)));
 if(s&&hasTable('personal_watches')){
  const plans=all<{scope:string;rules:string}>(`SELECT scope,rules FROM personal_watches WHERE owner=? AND state IN
   ('active','holding','paused','expired','ended') ORDER BY rowid DESC LIMIT 60`,JSON.stringify([s.app,s.tenant,s.sender,s.chat,s.generation]));
  for(const plan of plans){
   try{
    const prior=JSON.parse(plan.scope);
    if(prior.scene!=='p2p'||prior.app!==s.app||prior.tenant!==s.tenant||prior.sender!==s.sender||prior.chat!==s.chat||prior.generation!==s.generation)continue;
    const checked=rulesSchema.safeParse(JSON.parse(plan.rules));
    if(checked.success)for(const stock of [checked.data.stock,...checked.data.peers])names.add(stock.name);
   }catch{/* An unbound legacy configuration does not contribute identities. */}
  }
 }
 return [...names];
}

export function readQuestionSources(entryId:string,scope?:Scope):Result|null{
 if(scope&&!permitted(scope,true))return null;
 const e=one<MaterialRow>(`SELECT e.id,e.title,e.asset_id,e.created_at AS createdAt,e.version FROM library_entries e
  WHERE e.id=? AND ${activeEntry} AND e.kind IN ('report','article','material') AND e.parse_state IN ('ready','partial')`,entryId);
 if(!e?.asset_id||!visibleEntry(entryId,scope))return null;
 const chunks=all<{id:string;locator:string;body:string}>('SELECT id,locator,body FROM library_chunks WHERE asset_id=? ORDER BY ordinal LIMIT 64',e.asset_id);
 if(!chunks.length)return null;
 const names=visibleNames(scope);
 const questions=[...authoredRecords(scope,{before:e.createdAt}),...submissionQuestions(e.createdAt,scope)]
  .map(q=>({...q,text:authoredPrefix(q.text)}))
  .sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(q=>({...q,subjects:names.filter(name=>q.text.includes(name))}))
  .filter(q=>q.subjects.length).slice(0,150);
 return {questions,material:{id:e.id,title:e.title,createdAt:e.createdAt,chunks}};
}
