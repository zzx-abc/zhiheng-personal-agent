import {all, db, exec, id, now, one, revision, transaction, type Run} from '../db';
import {connection} from '../feishu/config';
import {permitted, profile, requireScope, scopeFor, type Scope} from '../feishu/unified-store';
import {agentCall} from '../runtime';
import {watchCommand} from './service';
import {generateMarketDraft, readMarketProposal} from './proposal';
import {marketProposalValid} from './proposal-store';
import {rulesSchema} from './rules';
import {readPaperStatus, runVersionReplay, setPaperTracking} from './replay';
import {readWatchVersion} from './versions';

db.exec(`CREATE TABLE IF NOT EXISTS market_draft_jobs (
 run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
 source_scope TEXT NOT NULL REFERENCES feishu_scopes(run_id) ON DELETE CASCADE,
 watch TEXT REFERENCES personal_watches(id) ON DELETE CASCADE)`);

export function webStrategyScope(){
 const p=profile(), c=connection();
 if(!p?.enabled||!c?.enabled)return null;
 const row=one<{run_id:string}>(`SELECT h.run_id FROM feishu_scopes h JOIN feishu_inbox i ON i.run_id=h.run_id
  WHERE h.scene='p2p' AND h.app=? AND h.tenant=? AND h.sender=? AND h.generation=? AND h.chat!=?
  ORDER BY h.rowid DESC LIMIT 1`,p.appId,p.tenantKey,p.ownerOpenId,c.generation,p.radarChatId);
 const scope=row&&scopeFor(row.run_id);
 return scope&&permitted(scope,true)?{scope,source:row!.run_id}:null;
}
export function strategyOwner(s:Scope){return JSON.stringify([s.app,s.tenant,s.sender,s.chat,s.generation]);}
type Watch={id:string;original:string;rules:string;state:string;created_at:string;last_result:string|null;until_day:string|null};
export function privateWatch(s:Scope,key:string){
 requireScope(s,true);
 const plan=one<Watch>('SELECT id,original,rules,state,created_at,last_result,until_day FROM personal_watches WHERE id=? AND owner=?',key,strategyOwner(s));
 if(!plan||!marketProposalValid(s,key))throw Error('没有找到当前私聊的策略。');
 return plan;
}
export function queueMarketDraft(){
 const binding=webStrategyScope();
 if(!binding)throw Error('请先连接飞书本人私聊，并向知衡发一条消息，以便把草案和提醒交到同一处。');
 return transaction(()=>{
  const existing=one<{id:string}>(`SELECT r.id FROM market_draft_jobs j JOIN runs r ON r.id=j.run_id
   JOIN feishu_scopes h ON h.run_id=j.source_scope WHERE h.app=? AND h.tenant=? AND h.sender=? AND h.chat=? AND h.generation=?
   AND r.status IN ('queued','running') LIMIT 1`,binding.scope.app,binding.scope.tenant,binding.scope.sender,binding.scope.chat,binding.scope.generation);
  if(existing)return existing.id;
  const key=id();
  exec("INSERT INTO runs(id,mode,status,revision,created_at) VALUES(?,'market_draft','queued',?,?)",key,revision(),now());
  exec('INSERT INTO market_draft_jobs(run_id,source_scope) VALUES(?,?)',key,binding.source);
  return key;
 });
}
export async function processMarketDraft(run:Run,generate=generateMarketDraft){
 const job=one<{source_scope:string}>('SELECT source_scope FROM market_draft_jobs WHERE run_id=?',run.id);
 const s=job&&scopeFor(job.source_scope);
 if(!s||!permitted(s,true))throw Error('原私聊授权已失效。');
 try{
  const result=await generate(s,run.id,agentCall(run.id,AbortSignal.timeout(150000)));
  requireScope(s,true);
  transaction(()=>{
   exec('UPDATE market_draft_jobs SET watch=? WHERE run_id=?',result.watchId,run.id);
   exec('UPDATE runs SET status=?,phase=?,finished_at=?,result=? WHERE id=?',result.watchId?'succeeded':'partial','done',now(),
    JSON.stringify({summary:result.watchId?'草案已生成，等待核对。':result.text}),run.id);
  });
 }catch(error){
  exec("UPDATE runs SET status='failed',phase='done',finished_at=?,error=? WHERE id=?",now(),
   permitted(s,true)?'本次生成未完成，可检查模型连接、用量及雷达来源后重试。':'原私聊授权已失效。',run.id);
 }
}
export function strategyWorkspace(){
 const binding=webStrategyScope();
 if(!binding)return {ready:false,plans:[],job:null};
 const s=binding.scope;
 const plans=all<Watch>('SELECT id,rules,state,created_at,last_result,until_day FROM personal_watches WHERE owner=? ORDER BY created_at DESC',strategyOwner(s)).filter(p=>marketProposalValid(s,p.id)).map(p=>({
  id:p.id,name:rulesSchema.parse(JSON.parse(p.rules)).stock.name,state:p.state,createdAt:p.created_at,
  origin:one<{origin:string}>("SELECT COALESCE(json_extract(body,'$.origin'),'market') origin FROM personal_watch_proposals WHERE watch_id=?",p.id)?.origin??'manual'}));
 const job=one<{status:string;summary:string|null;error:string|null;watch:string|null}>(`SELECT r.status,json_extract(r.result,'$.summary') AS summary,r.error,j.watch FROM market_draft_jobs j
 JOIN runs r ON r.id=j.run_id JOIN feishu_scopes h ON j.source_scope=h.run_id
 WHERE h.app=? AND h.tenant=? AND h.sender=? AND h.chat=? AND h.generation=? ORDER BY r.rowid DESC LIMIT 1`,s.app,s.tenant,s.sender,s.chat,s.generation);
 return {ready:true,plans,job:job??null};
}
const noModel=async()=>{throw Error('此操作无需生成规则');};
export function authorizeVersion(s:Scope,versionId:string){
 requireScope(s,true);
 const version=readWatchVersion(versionId);
 if(!version)throw Error('策略版本不存在。');
 privateWatch(s,version.watch);
 return version;
}
export async function runStrategyAction(s:Scope,a:{action:'activate'|'pause'|'replay'|'paper';id:string;date?:string;capital?:number;enabled?:boolean}){
 if(a.action==='replay'||a.action==='paper'){
  authorizeVersion(s,a.id);
  const result=a.action==='replay'?await runVersionReplay(a.id,a.date!):setPaperTracking(a.id,!!a.enabled);
  requireScope(s,true);
  return result;
 }
 privateWatch(s,a.id);
 return {message:await watchCommand(s,a.action==='activate'?'启用 '+a.id+' 至 '+a.date+(a.capital!==undefined?' 账户资金 '+a.capital:''):'暂停 '+a.id,noModel)};
}
export async function strategyDetail(s:Scope,key:string){
 const p=privateWatch(s,key);
 const versions=all<{id:string;created_at:string;until_day:string}>('SELECT id,created_at,until_day FROM personal_watch_versions WHERE watch=? ORDER BY rowid DESC',p.id);
 const card=await watchCommand(s,'策略状态 '+p.id,noModel);
 const proposal=readMarketProposal(s,p.id);
 const signals=all<{id:string;version:string;at:string;valid_until:string;reason:string;kind:string;snapshot:string}>('SELECT id,version,at,valid_until,reason,kind,snapshot FROM personal_watch_signals WHERE watch=? ORDER BY at DESC LIMIT 30',p.id).map(({snapshot,...row})=>({...row,order:JSON.parse(snapshot).order??null}));
 return {id:p.id,state:p.state,card,proposal,versions,signals,stock:rulesSchema.parse(JSON.parse(p.rules)).stock,paper:versions[0]?readPaperStatus(versions[0].id):null};
}

export function signalEvidence(s:Scope,watch:string,id:string){
 privateWatch(s,watch);
 const row=one<{version:string;at:string;reason:string;snapshot:string;valid_until:string}>('SELECT version,at,reason,snapshot,valid_until FROM personal_watch_signals WHERE watch=? AND id=?',watch,id);
 if(!row)throw Error('信号已不存在。');
 const version=authorizeVersion(s,row.version);
 const raw=JSON.parse(row.snapshot);
 type Quote={name?:string;symbol:string;at:string;price:number;dayLow:number;previousClose?:number};
 const quotes:Quote[]=[raw.stock,...(raw.peers||[])].filter(x=>x&&typeof x.symbol==='string');
 return {id,version:version.id,frozenAt:version.createdAt,rules:version.rules,engine:version.evaluator,source:String(raw.source||'未记录'),quotes,reason:row.reason,at:row.at,validUntil:row.valid_until};
}
