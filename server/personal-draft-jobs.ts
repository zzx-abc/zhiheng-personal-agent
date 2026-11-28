import {db,exec,id,now,one,revision,transaction,type Run} from './db';
import {requireScope,scopeFor,type Scope} from './feishu/unified-store';
import {generatePersonalDraft} from './personal-watch/proposal';
import {readMarketProposal} from './personal-watch/proposal-store';
import {personalInputValid,resolvePersonalInput} from './personal-watch/personal-input';
import {strategyOwner,webStrategyScope} from './personal-watch/workspace';
import {agentCall} from './runtime';

type Input={text?:string;recordId?:string};
type Job={run_id:string;source_scope:string;input_text:string|null;record_id:string|null;record_hash:string|null;watch:string|null};
type Status=Job & {status:string;summary:string|null;error:string|null};
db.exec(`CREATE TABLE IF NOT EXISTS personal_draft_jobs(
 run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
 owner TEXT NOT NULL,source_scope TEXT NOT NULL REFERENCES feishu_scopes(run_id) ON DELETE CASCADE,
 input_text TEXT,record_id TEXT REFERENCES records(id) ON DELETE CASCADE,record_hash TEXT,
 watch TEXT REFERENCES personal_watches(id) ON DELETE CASCADE);
 CREATE INDEX IF NOT EXISTS personal_draft_jobs_owner ON personal_draft_jobs(owner);
 CREATE TRIGGER IF NOT EXISTS finish_personal_draft_on_save AFTER INSERT ON personal_watch_proposals
 WHEN EXISTS(SELECT 1 FROM personal_draft_jobs WHERE run_id=NEW.run_id) BEGIN
  UPDATE personal_draft_jobs SET watch=NEW.watch_id,input_text=NULL WHERE run_id=NEW.run_id;
  UPDATE runs SET status='succeeded',phase='done',finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
   result=json_object('summary','个人想法草案已生成，等待核对。'),error=NULL
   WHERE id=NEW.run_id AND status IN ('queued','running');
 END;
 CREATE TRIGGER IF NOT EXISTS remove_personal_draft_job AFTER DELETE ON personal_draft_jobs BEGIN
  UPDATE runs SET result=NULL,status='stale',error='草案或来源已删除。' WHERE id=OLD.run_id;
 END;`);

const sourceChanged='选定的原话或授权已变化，请重新选择。';
function inputOf(job:Job):Input{
 return {...(job.record_id?{recordId:job.record_id}:{}),...(job.input_text?{text:job.input_text}:{})};
}
function current(s:Scope,job:Job){
 return personalInputValid(s,{kind:'personal',recordId:job.record_id??undefined,recordHash:job.record_hash??undefined});
}

export function queuePersonalDraft(input:Input){
 const binding=webStrategyScope();
 if(!binding)throw Error('请先在已授权的飞书私聊向知衡发一条消息。');
 const {scope,source}=binding;
 const text=input.text?.trim()||null,recordId=input.recordId||null;
 return transaction(()=>{
  const owner=strategyOwner(scope);
  const busy=one<Job>(`SELECT j.* FROM personal_draft_jobs j JOIN runs r ON r.id=j.run_id
   WHERE owner=? AND r.status IN ('queued','running')`,owner);
  if(busy){
   if(busy.input_text===text&&busy.record_id===recordId&&current(scope,busy))return busy.run_id;
   throw Error('上一份个人想法草案正在生成，请在完成后提交这条想法。');
  }
  const key=id();
  exec("INSERT INTO runs(id,mode,status,revision,created_at) VALUES(?,'personal_draft','queued',?,?)",key,revision(),now());
  const resolved=resolvePersonalInput(scope,input,key);
  exec('INSERT INTO personal_draft_jobs(run_id,owner,source_scope,input_text,record_id,record_hash) VALUES(?,?,?,?,?,?)',
   key,owner,source,text,recordId,resolved.recordHash??null);
  return key;
 });
}

export function personalDraftStatus(s:Scope){
 requireScope(s,true);
 const job=one<Status>(`SELECT j.*,r.status,json_extract(r.result,'$.summary') AS summary,r.error
  FROM personal_draft_jobs j JOIN runs r ON j.run_id=r.id WHERE j.owner=? ORDER BY r.rowid DESC LIMIT 1`,strategyOwner(s));
 if(!job)return null;
 if(!current(s,job)||(job.watch&&!readMarketProposal(s,job.watch)))return {status:'stale',summary:null,error:sourceChanged,watch:null,input:null};
 const {status,summary,error,watch}=job;
 return {status,summary,error,watch,input:['partial','failed'].includes(status)?inputOf(job):null};
}

export async function processPersonalDraft(run:Run,generate=generatePersonalDraft){
 const job=one<Job>('SELECT * FROM personal_draft_jobs WHERE run_id=?',run.id);
 const scope=job&&scopeFor(job.source_scope);
 const finish=(status:string,summary:string|null,error:string|null)=>{
  exec(`UPDATE runs SET status=?,phase='done',finished_at=?,result=?,error=?
   WHERE id=? AND status IN ('queued','running')`,status,now(),summary?JSON.stringify({summary}):null,error,run.id);
 };
 if(!job||!scope||!current(scope,job)){finish('stale',null,sourceChanged);return;}
 try{
  const call=agentCall(run.id,AbortSignal.timeout(150000));
  const result=await generate(scope,run.id,inputOf(job),call);
  if(!current(scope,job)){finish('stale',null,sourceChanged);return;}
  // The proposal insert also completes the job atomically, before rendering the reply.
  if(!result.watchId)finish('partial',result.text,null);
 }catch{
  finish('failed',null,current(scope,job)?'个人想法草案未完成，请检查模型连接、用量和行情后重试。':sourceChanged);
 }
}
