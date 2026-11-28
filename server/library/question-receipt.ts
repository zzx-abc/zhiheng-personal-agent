import {createHash} from 'node:crypto';
import {db,exec,one,now} from '../db';
import {permitted,type Scope} from '../feishu/unified-store';
import {matchMaterialQuestion,questionFinding,type QuestionMatch} from './question-match';
import {readQuestionSources} from './question-sources';

// Only keep references to what was shown. Always derive personal words from live sources.
db.exec(`CREATE TABLE IF NOT EXISTS library_question_dismissals(
 entry_id TEXT NOT NULL REFERENCES library_entries(id) ON DELETE CASCADE,
 question_key TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(entry_id,question_key));
 CREATE TABLE IF NOT EXISTS library_question_receipts(
 message_id TEXT PRIMARY KEY REFERENCES feishu_replies(message_id) ON DELETE CASCADE,
 owner_key TEXT NOT NULL,entry_id TEXT NOT NULL REFERENCES library_entries(id) ON DELETE CASCADE,
 question_key TEXT NOT NULL,source_key TEXT NOT NULL);`);

type Connection = QuestionMatch & {key:string;sourceKey:string;finding:string};
const digest=(parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const ownerKey=(s:Scope)=>digest([s.app,s.tenant,s.sender,s.chat,String(s.generation)]);

export function currentQuestionConnection(entryId:string,scope?:Scope):Connection|null{
 const sources=readQuestionSources(entryId,scope);
 if(!sources)return null;
 const match=matchMaterialQuestion(sources.questions,sources.material);
 if(!match)return null;
 const key=digest([match.questionId,match.question]);
 if(one('SELECT 1 FROM library_question_dismissals WHERE entry_id=? AND question_key=?',entryId,key))return null;
 const interpretation=/OCR/i.test(match.locator)?'这一段来自图像转写，先对照原件核实数字和单位。':questionFinding(match);
 const finding=interpretation.startsWith('该期')?'据这份材料，'+interpretation:interpretation;
 return {...match,key,finding,sourceKey:digest([match.chunkId,match.locator,match.quote,match.kind])};
}

function dismiss(entryId:string,key:string){
 exec('INSERT OR IGNORE INTO library_question_dismissals VALUES(?,?,?)',entryId,key,now());
}
export function dismissWebQuestion(entryId:string,key:string){
 if(currentQuestionConnection(entryId)?.key!==key)throw Error('资料或原问题已更新，请查看最新版本。');
 dismiss(entryId,key);
}
export function rememberQuestionReceipt(messageId:string,s:Scope,entryId:string,key:string,sourceKey:string){
 if(!permitted(s,true)||!one('SELECT id FROM library_entries WHERE id=?',entryId))return;
 exec('INSERT OR REPLACE INTO library_question_receipts VALUES(?,?,?,?,?)',messageId,ownerKey(s),entryId,key,sourceKey);
}
export function questionReceiptRef(s:Scope,parent:string|null){
 if(!parent||!permitted(s,true))return null;
 return one<{entry_id:string;question_key:string;source_key:string}>(
  'SELECT entry_id,question_key,source_key FROM library_question_receipts WHERE message_id=? AND owner_key=?',parent,ownerKey(s));
}
export function dismissQuotedQuestion(s:Scope,parent:string|null){
 const ref=questionReceiptRef(s,parent);
 if(!ref)return false;
 dismiss(ref.entry_id,ref.question_key);
 return true;
}

export function quotedQuestionEvidence(s:Scope,parent:string){
 const ref=questionReceiptRef(s,parent);
 if(!ref)return null;
 const match=currentQuestionConnection(ref.entry_id,s);
 if(!match||ref.question_key!==match.key||ref.source_key!==match.sourceKey)return null;
 const chunk=one<{body:string}>('SELECT body FROM library_chunks WHERE id=?',match.chunkId);
 const start=chunk?.body.indexOf(match.quote)??-1;
 if(!chunk||start<0)return null;
 const before=Math.max(0,start-90),after=start+match.quote.length+110;
 const excerpt=(before?'…':'')+chunk.body.slice(before,after)+(after<chunk.body.length?'…':'');
 return {match,excerpt};
}
const date=(value:string)=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date(value));
export function questionReceiptText(match:Connection){
 return [
  '这份材料提到了你在 '+date(match.questionDate)+' 关注的问题',
  '你当时写过：“'+match.question+'”',
  match.finding,
  match.locator+'的原文：“'+match.quote+'”',
  '关联不合适时，回复本条并说“不是这个问题”。'
 ].join('\n');
}
