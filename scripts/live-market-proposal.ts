// Copy the authorized market archive into a disposable database. The Feishu identity is synthetic.
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {Scope} from '../server/feishu/unified-store';

const live=process.argv.includes('--live'),archiveOnly=process.argv.includes('--check-archive');
const personal=process.argv.includes('--personal');
if(live===archiveOnly||archiveOnly&&personal)throw Error('市场归档检查用 --check-archive，调用真实模型用 --live。个人草案可加 --personal。');
const source=path.resolve(process.env.AGENT_DATA_DIR||'data');
const ledger=new DatabaseSync(path.join(source,'agent.sqlite'),{readOnly:archiveOnly});
ledger.exec('PRAGMA busy_timeout=10000');
function readAuthorizedArchive(){
 const profile=JSON.parse(readFileSync(path.join(source,'feishu-unified.json'),'utf8'));
 if(!profile.enabled||profile.environment!=='production'||!profile.taskIds?.length)throw Error('需要已获准的真实主题快照。');
 const row=ledger.prepare(`SELECT c.detail,c.config_version,c.epoch,c.frame_id,c.outcome,c.created_at,
   r.status,r.created_at AS run_at,f.observed_at,f.payload,cfg.config,cfg.created_at AS configured_at
  FROM observation_checks c JOIN observation_frames f ON f.id=c.frame_id JOIN runs r ON r.id=c.run_id
  LEFT JOIN observation_configs cfg ON cfg.task_id=c.task_id AND cfg.version=c.config_version
  WHERE c.task_id IN (SELECT value FROM json_each(?)) AND r.status IN ('succeeded','partial')
  AND json_type(f.payload,'$.synthetic')='false' AND json_array_length(c.detail,'$.themeReport.themes')>0
  ORDER BY c.created_at DESC LIMIT 1`).get(JSON.stringify(profile.taskIds));
 if(!row)throw Error('没有符合条件的真实主题检查。');
 return z.object({
  detail:z.string(),config_version:z.number().int(),epoch:z.number().int(),frame_id:z.string(),outcome:z.string(),created_at:z.string(),
  status:z.enum(['succeeded','partial']),run_at:z.string(),observed_at:z.string(),payload:z.string(),config:z.string().nullable(),configured_at:z.string().nullable()
 }).parse(row);
}
const archive=personal?null:readAuthorizedArchive();
const directory=mkdtempSync(path.join(tmpdir(),'zh-proposal-'));
process.env.AGENT_DATA_DIR=directory;process.env.AGENT_TEST_MODE='1';
await import('../server/notifications');
const d=await import('../server/db');
const clock=d.now(),reservation='proposal-validation:'+randomUUID();
let reserved=false;
try{
 const fc=await import('../server/feishu/config'),u=await import('../server/feishu/unified-store');
 const scope:Scope={app:'cli_test',tenant:'synthetic',sender:'ou_local',chat:'oc_local',scene:'p2p',generation:0,thread:'',eventId:'local',messageId:'local'};
 fc.saveConnection({appId:scope.app,appSecret:'synthetic-local-only',allowedUsers:[scope.sender],allowedChats:[],enabled:true,collectionMode:false});
 scope.generation=fc.connection()!.generation;
 const task=d.id();
 writeFileSync(u.profilePath,JSON.stringify({environment:'test',enabled:true,appId:scope.app,tenantKey:scope.tenant,ownerOpenId:scope.sender,botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[task]}));
 if(archive){
  // detail keeps the archived stock fields, payload keeps the original frame and its frozen themeConfigs.
  // Only the account, task and run IDs are local to the validation environment.
  const sourceRun=d.id();
  d.transaction(()=>{
   d.exec("INSERT INTO tasks(id,title,question,status,trigger,created_at,updated_at) VALUES(?,'隔离验证','归档检查','draft','observation',?,?)",task,clock,clock);
   d.exec('INSERT INTO observation_tasks(task_id,config_version,epoch) VALUES(?,?,?)',task,archive.config_version,archive.epoch);
   if(archive.config)d.exec('INSERT INTO observation_configs VALUES(?,?,?,NULL,?)',task,archive.config_version,archive.config,archive.configured_at);
   d.exec("INSERT INTO runs(id,mode,status,revision,created_at,task_id) VALUES(?,'observation',?,0,?,?)",sourceRun,archive.status,archive.run_at,task);
   d.exec('INSERT INTO observation_frames VALUES(?,?,?)',archive.frame_id,archive.observed_at,archive.payload);
   d.exec('INSERT INTO observation_checks(run_id,task_id,config_version,epoch,frame_id,outcome,detail,created_at) VALUES(?,?,?,?,?,?,?,?)',
    sourceRun,task,archive.config_version,archive.epoch,archive.frame_id,archive.outcome,archive.detail,archive.created_at);
  });
  const {latestCheck}=await import('../server/feishu/radar-checks');
  const check=latestCheck(scope);
  if(check.run_id!==sourceRun||check.detail!==archive.detail||check.payload!==archive.payload)throw Error('隔离验收取得的检查与源归档不一致。');
  if(archiveOnly){
   const {eligibleThemes}=await import('../server/personal-watch/proposal-sources');
   const {at,pools,gap}=eligibleThemes(check,new Date(clock));
   console.log(JSON.stringify({archiveVerified:true,radarAsOf:at,eligibleThemes:pools.length,eligibleStocks:pools.map(p=>p.stocks.length),gap:gap||null,modelCalls:0}));
   if(!pools.length)process.exitCode=2;
  }
 }
 if(live){
  const settings=JSON.parse(readFileSync(path.join(source,'credentials.json'),'utf8'));
  const budget=16000;
  ledger.exec('BEGIN IMMEDIATE');
  const used=Number(ledger.prepare('SELECT COALESCE(SUM(tokens),0) n FROM usage WHERE created_at>=?').get(clock.slice(0,7)+'-01')?.n);
  if(!settings.apiKey||!Number.isFinite(settings.monthlyTokens)||used+budget>settings.monthlyTokens){ledger.exec('ROLLBACK');throw Error('现有模型配置或剩余额度不足；未发起模型请求。');}
  ledger.prepare('INSERT INTO usage VALUES(?,?,?,?,?)').run(reservation,null,'unconfirmed:proposal-validation:reservation',budget,clock);
  ledger.exec('COMMIT');reserved=true;
  const cfg=await import('../server/config'),runtime=await import('../server/runtime'),pr=await import('../server/personal-watch/proposal');
  cfg.saveConfig(settings.apiKey,settings.model,budget,settings.engine);
  const run=d.id();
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
  console.log(JSON.stringify({scenario:'真实市场及模型，隔离身份，无消息投递或策略启用',input:personal?'合成个人想法':'真实主题检查',
   radarAsOf:archive?.observed_at,generated:!!proposal,gap:proposal?null:result.text,
   sources:proposal?.sources.map(s=>({kind:s.kind,asOf:s.asOf})),roles:proposal?.reasons.map(r=>r.label),modelCalls:d.all("SELECT id FROM events WHERE run_id=? AND type='model_call'",run).length,
   accountedTokens:d.one<{n:number}>('SELECT COALESCE(SUM(tokens),0) n FROM usage')!.n},null,2));
  if(!proposal)process.exitCode=2;
 }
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
