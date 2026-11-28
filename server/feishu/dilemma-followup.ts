import {one,type Run} from '../db';
import '../library/db';
import {themeCatalog} from '../observation/themes';
import {currentDilemma} from '../web-dilemma';
import {readPost} from './content';
import {permitted,scopeFor,type Scope} from './unified-store';

type Followup={runId:string;question:string;namesText:string};
type Prior={id:string;status:string;result:string|null;type:string;content:string;incomingAt:string};
const windowMs=30*60*1000;

function namesOnly(text:string){
 const trimmed=text.trim().replace(/[。.]$/,'').trim();
 if(!trimmed||trimmed.length>75)return null;
 const tokens=trimmed.split(/(?:\s*[、，,/和与]\s*|\s+)/u);
 if(tokens.length>2||tokens.some(x=>!x))return null;
 const verified=themeCatalog().flatMap(t=>t.members.filter(m=>m.verified));
 const names:string[]=[];
 for(const token of tokens){
  const matches=verified.filter(m=>m.name===token||m.symbol===token.toLowerCase()||m.symbol.slice(2)===token);
  if(new Set(matches.map(m=>m.symbol)).size!==1||new Set(matches.map(m=>m.name)).size!==1||names.includes(matches[0].name))return null;
  names.push(matches[0].name);
 }
 return names.join('、');
}

function asksForSecurity(answer:string){
 // The app may append original-source or quotation footers after the model's question.
 const body=answer.split(/\n\n(?:核对来源[：:]|你在 \d{4}-\d\d-\d\d 写过[：:])/,1)[0].trim();
 const last=body.replace(/[。！？?!\s]+$/u,'').split(/[。！？?!；;\n]/u).at(-1)?.trim()||'';
 if(!last||last.length>130||/什么(?:意思|含义)|如何(?:选择|判断)|[更最](?:好|强|弱)|值得(?:买|卖)/.test(last))return false;
 const securityLabel='(?:公司名|股票名|标的名|证券名|(?:股票|标的|公司|证券)的?(?:名(?:称|字)?|代码)|名(?:称|字)?[（(]?(?:或|和)代码)';
 const requestsLabel=new RegExp('(?:告诉我|给我|发我|请.{0,6}(?:提供|发|给|说|补充)|(?:能否|方便|可以)(?:告诉|给|发|说|提供|补充)).{0,26}'+securityLabel+'|'+securityLabel+'.{0,12}(?:发给我|告诉我|给我吗)');
 if(requestsLabel.test(last))return true;
 const asksWhich=/哪(?:一|两|几)?(?:只|个|家)(?:股票|标的|公司|证券|票)(?:[呢啊吗]?$|[（(]|在(?:拉升|上涨)[呢啊吗]?$)/;
 const asksTarget=/(?:你(?:想|打算|考虑|说的)|指的|具体(?:指|是)).{0,12}(?:什么(?:标的|公司|股票)|哪(?:一|两)?只)(?:股票|证券)?[呢啊吗]?$/;
 const asksName=/(?:股票|标的|公司|证券).{0,14}(?:叫(?:什么|啥)|是哪(?:一|两|几)?(?:只|个|家)|(?:名(?:称|字)?|代码)(?:是)?什么)[呢啊吗]?$/;
 return /[？?]$/.test(body)&&(asksWhich.test(last)||asksTarget.test(last)||asksName.test(last));
}

export function dilemmaFollowup(run:Pick<Run,'id'|'created_at'>,s:Scope,text:string,parent?:string|null):Followup|null{
 if(!permitted(s,true))return null;
 const bound=scopeFor(run.id);
 if(!bound||bound.eventId!==s.eventId||bound.messageId!==s.messageId||bound.thread!==s.thread||bound.chat!==s.chat
   ||bound.app!==s.app||bound.tenant!==s.tenant||bound.sender!==s.sender||bound.generation!==s.generation||bound.scene!==s.scene)return null;
 const namesText=namesOnly(text);
 if(!namesText)return null;
 // Without an explicit bot-message ID, ask whether the immediately preceding inbound turn was the prompt.
 // Filtering unsuccessful or unrelated runs before this selection would jump across an intervening topic.
 const condition=parent?`EXISTS(SELECT 1 FROM feishu_replies p WHERE p.run_id=r.id AND p.message_id=? AND p.chat=h.chat AND p.created_at<=cursor.created_at)`:'h.thread=?';
 const prior=one<Prior>(`SELECT r.id,r.status,r.result,cursor.created_at AS incomingAt,i.type,i.content
   FROM runs cursor JOIN runs r ON r.rowid<cursor.rowid AND r.created_at<=cursor.created_at
   JOIN feishu_scopes h ON h.run_id=r.id JOIN feishu_inbox i ON i.run_id=r.id
   WHERE cursor.id=? AND r.mode='feishu_ingest' AND h.app=? AND h.tenant=? AND h.chat=? AND h.sender=? AND h.generation=? AND h.scene='p2p'
   AND ${condition} ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1`,
  run.id,s.app,s.tenant,s.chat,s.sender,s.generation,parent||s.thread);
 if(!prior||prior.status!=='succeeded'||!prior.result)return null;
 const receipt=one<{created_at:string}>(`SELECT p.created_at FROM feishu_replies p JOIN runs cursor
   WHERE p.run_id=? AND p.chat=? AND cursor.id=? AND p.created_at<=cursor.created_at AND (? IS NULL OR p.message_id=?)
   ORDER BY p.created_at DESC LIMIT 1`,prior.id,s.chat,run.id,parent||null,parent||null);
 if(!receipt||(!parent&&Date.parse(prior.incomingAt)-Date.parse(receipt.created_at)>windowMs))return null;
 try{
  const saved=JSON.parse(prior.result)?.feishu;
  if(saved?.judgment!==true||typeof saved.text!=='string'||!asksForSecurity(saved.text)||!Array.isArray(saved.entryIds))return null;
  for(const key of saved.entryIds)if(typeof key!=='string'||!one(`SELECT 1 FROM library_entries e JOIN library_run_sources u
    ON u.entry_id=e.id AND u.version=e.version WHERE u.run_id=? AND e.id=? AND e.owner='local' AND e.status='active'`,prior.id,key))return null;
  const raw=JSON.parse(prior.content);
  const question=prior.type==='text'?raw?.text:prior.type==='post'?readPost(raw).text:null;
  if(typeof question!=='string'||!question.trim()||question.length>2000||!currentDilemma(question))return null;
  return {runId:prior.id,question,namesText};
 }catch{return null;}
}
