// Public company sources only. Real model with an explicit flag and a bounded reservation.
// The private Feishu transport, its profile, and personal strategies never enter the sandbox.
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {Scope} from '../server/feishu/unified-store';
if(!process.argv.includes('--live'))throw Error('此脚本调用真实模型，两次决策共享总预算；需显式传 --live。');
const personal=process.argv.includes('--personal');
const source=path.resolve(process.env.AGENT_DATA_DIR||'data');
const settings=JSON.parse(readFileSync(path.join(source,'credentials.json'),'utf8'));
const profile=personal?null:JSON.parse(readFileSync(path.join(source,'feishu-unified.json'),'utf8'));
if(!personal&&(!profile.enabled||profile.environment!=='production'||!profile.taskIds.length))throw Error('需要已获准的真实主题快照。');
const ledger=new DatabaseSync(path.join(source,'agent.sqlite'));
ledger.exec('PRAGMA busy_timeout=10000');
const row=personal?undefined:ledger.prepare(`SELECT c.detail FROM observation_checks c
 JOIN observation_frames f ON f.id=c.frame_id JOIN runs r ON r.id=c.run_id
 WHERE c.task_id IN (SELECT value FROM json_each(?)) AND r.status IN ('succeeded','partial')
 AND json_extract(f.payload,'$.synthetic')=0 AND json_array_length(c.detail,'$.themeReport.themes')>0
 ORDER BY c.created_at DESC LIMIT 1`).get(JSON.stringify(profile.taskIds));
if(!personal&&!row)throw Error('没有符合条件的真实主题检查。');
const old=row?JSON.parse(String(row.detail)).themeReport:null;
const directory=mkdtempSync(path.join(tmpdir(),'zh-proposal-'));
process.env.AGENT_DATA_DIR=directory;process.env.AGENT_TEST_MODE='1';
await import('../server/notifications');
const d=await import('../server/db');
const clock=d.now(),reservation='proposal-validation:'+randomUUID();
let reserved=false;
try{
 const oc=await import('../server/observation/service'),fc=await import('../server/feishu/config'),
  u=await import('../server/feishu/unified-store'),cfg=await import('../server/config'),pr=await import('../server/personal-watch/proposal'),
  seeds=await import('../server/observation/themes'),runtime=await import('../server/runtime');
 // Read public issuer identities, role and source URLs from the repository catalogue.
 const sample=personal?[]:seeds.themeCatalog().flatMap(t=>{
  const v=old.themes.find((x:{id:string})=>x.id===t.id);
  if(!v)return [];
  return [{id:t.id,name:t.name,scope:t.scope,stocks:t.members.flatMap(m=>{
   const q=v.stocks.find((x:{symbol:string;name:string})=>x.symbol===m.symbol&&x.name===m.name);
   if(!q)return [];
   return [{...m,verifiedMember:m.verified,relative3:q.relative3,relative5:q.relative5,historyDays:q.historyDays}];
  })}];
 });
 const budget=16000;
 ledger.exec('BEGIN IMMEDIATE');
 const used=Number(ledger.prepare('SELECT COALESCE(SUM(tokens),0) n FROM usage WHERE created_at>=?').get(clock.slice(0,7)+'-01')?.n);
 if(!settings.apiKey||!Number.isFinite(settings.monthlyTokens)||used+budget>settings.monthlyTokens){ledger.exec('ROLLBACK');throw Error('现有模型配置或剩余额度不足；未发起模型请求。');}
 ledger.prepare('INSERT INTO usage VALUES(?,?,?,?,?)').run(reservation,null,'unconfirmed:proposal-validation:reservation',budget,clock);
 ledger.exec('COMMIT');reserved=true;
 cfg.saveConfig(settings.apiKey,settings.model,budget,settings.engine);
 fc.saveConnection({appId:'cli_test',appSecret:'synthetic-local-only',allowedUsers:['ou_local'],allowedChats:[],enabled:true,collectionMode:false});
 const task=oc.createObservation({}),run=d.id(),frame=d.id(),sourceRun=d.id();
 const scope:Scope={app:'cli_test',tenant:'synthetic',sender:'ou_local',chat:'oc_local',scene:'p2p',generation:fc.connection()!.generation,thread:'',eventId:'local',messageId:'local'};
 writeFileSync(u.profilePath,JSON.stringify({environment:'test',enabled:true,appId:scope.app,tenantKey:scope.tenant,ownerOpenId:scope.sender,botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[task]}));
 if(!personal){
  d.exec("INSERT INTO runs(id,mode,status,revision,created_at,task_id) VALUES(?,'observation','succeeded',0,?,?)",sourceRun,clock,task);
  d.exec("INSERT INTO observation_frames VALUES(?,?,?)",frame,old.observedAt,JSON.stringify({synthetic:false}));
  d.exec("INSERT INTO observation_checks(run_id,task_id,config_version,epoch,frame_id,detail,created_at) VALUES(?,?,1,1,?,?,?)",sourceRun,task,frame,JSON.stringify({themeReport:{observedAt:old.observedAt,themes:sample}}),clock);
 }
 d.exec("INSERT INTO runs(id,mode,status,revision,created_at) VALUES(?,?,'running',0,?)",run,personal?'personal_draft':'market_draft',clock);
 const call=runtime.agentCall(run,AbortSignal.timeout(150000));
 const result=personal
  ?await pr.generatePersonalDraft(scope,run,{text:'合成验收想法：我想观察江丰电子回落后尾盘能否修复，用同主题公司作参照。首笔资金上限3%，帮我提出可核对的草案。'},call)
  :await pr.generateMarketDraft(scope,run,call);
 const proposal=result.watchId?pr.readMarketProposal(scope,result.watchId):null;
 if(personal&&proposal){
  if(proposal.origin!=='personal'||proposal.rules.stock.symbol!=='sz300666'||proposal.rules.percent!==3||
   !proposal.sources.some(s=>s.kind==='personal')||!proposal.constraints?.some(c=>c.field==='percent'&&c.value===3))
   throw Error('真实验收未能追溯本次主股或资金条件。');
 }
 console.log(JSON.stringify({scenario:'真实市场及模型，隔离身份，无消息投递或策略启用',input:personal?'合成个人想法':'真实主题检查',radarAsOf:old?.observedAt,generated:!!proposal,gap:proposal?null:result.text,
  sources:proposal?.sources.map(s=>({kind:s.kind,asOf:s.asOf})),roles:proposal?.reasons.map(r=>r.label),modelCalls:d.all("SELECT id FROM events WHERE run_id=? AND type='model_call'",run).length,
  accountedTokens:d.one<{n:number}>('SELECT COALESCE(SUM(tokens),0) n FROM usage')!.n},null,2));
}finally{
 if(reserved){
  ledger.exec('BEGIN IMMEDIATE');
  try{
   for(const u of d.all<{id:string;model:string;tokens:number;created_at:string}>('SELECT * FROM usage'))
    ledger.prepare('INSERT OR IGNORE INTO usage VALUES(?,?,?,?,?)').run('proposal-validation:'+u.id,null,u.model.replace(/^(pending:|unconfirmed:|reserved:)?/,'$1proposal-validation:'),u.tokens,u.created_at);
   ledger.prepare('DELETE FROM usage WHERE id=?').run(reservation);ledger.exec('COMMIT');
  }catch(error){ledger.exec('ROLLBACK');throw error;}
 }
 ledger.close();d.db.close();rmSync(directory,{recursive:true,force:true});
}
