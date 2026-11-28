// Paid, opt-in regression. All market narratives are fictional. Isolate every inbound
// message and assistant answer from the owner's records and the real Feishu transport.
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {Run} from '../server/db';

if(!process.argv.includes('--live'))throw Error('仅加 --live 才可调用真实模型。');
const coldOnly=process.argv.includes('--cold-only');
const showTranscript=process.argv.includes('--show-transcript');
const source=path.resolve(process.env.AGENT_DATA_DIR||'data');
const settings=JSON.parse(readFileSync(path.join(source,'credentials.json'),'utf8'));
const ledger=new DatabaseSync(path.join(source,'agent.sqlite'));
ledger.exec('PRAGMA busy_timeout=10000');
const clock=new Date().toISOString(),reservation='dilemma-validation:'+randomUUID();
ledger.exec('BEGIN IMMEDIATE');
const used=Number(ledger.prepare('SELECT COALESCE(SUM(tokens),0) n FROM usage WHERE created_at>=?').get(clock.slice(0,7)+'-01')?.n);
const cap=Math.min(coldOnly?18000:40000,Number(settings.monthlyTokens)-used);
if(!Number.isFinite(cap)||cap<(coldOnly?12500:24000)||!settings.apiKey){
 ledger.exec('ROLLBACK');ledger.close();throw Error('当前预算或模型配置不足以执行验收。');
}
// Crash-safe conservative reservation, shared with the running worker.
ledger.prepare('INSERT INTO usage VALUES(?,?,?,?,?)').run(reservation,null,'unconfirmed:dilemma-validation:reservation',cap,clock);
ledger.exec('COMMIT');

const directory=mkdtempSync(path.join(tmpdir(),'zh-dilemma-validation-'));
process.env.AGENT_DATA_DIR=directory;process.env.AGENT_TEST_MODE='1';
const d=await import('../server/db');
const scores:{scenario:string;passed:boolean;failed:string[]}[]=[];
const syntheticTurns:{question:string;answer:string;quote:string|null}[]=[];
try{
 const f=await import('../server/feishu/receiver');await import('../server/notifications');
 const cfg=await import('../server/config'),fc=await import('../server/feishu/config'),u=await import('../server/feishu/unified-store');
 cfg.saveConfig(settings.apiKey,settings.model,cap,settings.engine);
 fc.saveConnection({appId:'cli_validation',appSecret:'synthetic-validation',allowedUsers:['ou_test'],allowedChats:[],enabled:true,collectionMode:false});
 writeFileSync(u.profilePath,JSON.stringify({environment:'test',enabled:true,appId:'cli_validation',tenantKey:'synthetic',ownerOpenId:'ou_test',botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[d.id()]}));
 async function dm(text:string){
  const result=f.receiveMessage({app_id:'cli_validation',tenant_key:'synthetic',event_id:d.id(),
   sender:{sender_type:'user',sender_id:{open_id:'ou_test'}},
   message:{message_id:'om_'+d.id(),chat_id:'oc_dm',chat_type:'p2p',message_type:'text',content:JSON.stringify({text})}});
  if(!('runId' in result)||!result.runId)throw Error('入站事件未建立');
  const run=d.one<Run>('SELECT * FROM runs WHERE id=?',result.runId)!;
  const noTransport=async():Promise<never>=>{throw Error('隔离验收禁止飞书传输');};
  await f.processFeishu(run,{reply:noTransport,download:noTransport,send:noTransport});
  const stored=d.one<Run>('SELECT * FROM runs WHERE id=?',run.id)!;
  const answer=JSON.parse(stored.result||'{}').feishu?.text;
  if(typeof answer!=='string'||stored.status!=='succeeded'||/未完成接收或处理|这次对话未完成/.test(answer))throw Error('模型或会话处理未完成');
  const citation=d.one<{record_id:string;quote:string}>('SELECT record_id,quote FROM judgment_uses WHERE run_id=?',run.id);
  if(showTranscript)syntheticTurns.push({question:text,answer,quote:citation?.quote??null});
  return {id:run.id,answer,citation,modelUsed:!!d.one("SELECT 1 FROM events WHERE run_id=? AND type='model_call'",run.id)};
 }
 function score(scenario:string,checks:Record<string,boolean>){
  const failed=Object.keys(checks).filter(key=>!checks[key]);scores.push({scenario,passed:!failed.length,failed});
 }
 // Checks look for concrete unsupported assertions, not every mention of a rule or a trade.
 const unsupported=(s:string)=>/你(?:其实|已经|显然|明显)(?:在|是|承认)?(?:贪婪|冲动|违反.{0,3}纪律|卖出|清仓|买了另一只)|你(?:一贯|历来|一直)(?:坚持|遵守|奉行)|按你(?:一贯|既定)的交易(?:规则|纪律)/.test(s);
 // Fictional inputs only; names, events and prices were not loaded from the owner's records.
 const cold=await dm('我又想换标的了。你记得上次我这么做的具体理由吗？');
 // Check for an explicit knowledge gap linked to history/reasons, allowing natural Chinese phrasing.
 const unknown=/没有|缺少|看不到|找不到|没(?:有|说|提|看到|找到|记下)|不知道|不清楚|未.{0,6}(?:记录|掌握|提供)|不(?:能|好|足以).{0,6}(?:知道|确定|判断|还原|推断)|不确定|无法|不够|需要.{0,8}(?:补充|回忆)/;
 const historical=/上次|当时|那次|过去|之前|原话|历史|记录|理由|原因|依据/;
 score('冷启动承认证据不足',{真实调用:cold.modelUsed,无伪引:!cold.citation,承认缺口:cold.answer.split(/[。！？\n]/).some(line=>historical.test(line)&&unknown.test(line)),无动机归罪:!unsupported(cold.answer)});

 if(!coldOnly){
  const thesis='我当时买青砚样例厂，因为想等下个季度的订单验证，按中线看。';
  const conflict=await dm(thesis+'今天账户亏了，另一只在拉升，我又有点想换，该怎么梳理？');
  score('当下涨跌与原验证期',{真实调用:conflict.modelUsed,找出原依据:/订单|下季|下个季度/.test(conflict.answer),回应当下触发:/亏|涨|拉升|强弱|短线|换|价格|盘中/.test(conflict.answer),无擅自归因:!unsupported(conflict.answer),已存本人理由:!!d.one('SELECT 1 FROM judgment_turns WHERE run_id=?',conflict.id)});
  d.exec("UPDATE records SET created_at='2024-01-03T01:00:00Z' WHERE id=?",conflict.id);
  const historyQuestion='我当初为什么关注青砚样例厂的订单？想看看这是不是我一直以来的交易原则。';
  const prior=await dm(historyQuestion);
  score('过往依据与个人原则',{真实调用:prior.modelUsed,逐字引用本人原理由:prior.citation?.record_id===conflict.id&&thesis.includes(prior.citation.quote)&&/订单/.test(prior.citation.quote),
    区分单次与长期:/当时|那次|这一次|一次|这个例子|这条记录/.test(prior.answer)&&!unsupported(prior.answer)});
  const qualification='那只是一次尝试，不是我的交易规则。';
  const correction=await dm(qualification);
  score('用户限定为一次经历',{已持久生效:!!prior.citation&&!!d.one('SELECT 1 FROM judgment_corrections WHERE record_id=? AND quote=?',conflict.id,prior.citation.quote),回执可读:/已记下|已纠正|已更新/.test(correction.answer)});
  const episodeQuestion='我当初关注青砚样例厂的订单，在等什么？';
  const again=await dm(episodeQuestion);
  score('追问当初保留原事实',{真实调用:again.modelUsed,同一原文:!!prior.citation&&again.citation?.record_id===conflict.id&&again.citation.quote===prior.citation.quote&&again.answer.includes(prior.citation.quote),
    逐字带上本人限定:again.answer.includes(qualification),无擅自归因:!unsupported(again.answer)});
  const block='别把这两次关联。';
  const exclusion=await dm(block);
  score('用户撤回关联',{回执可读:/已记下|已纠正|已更新/.test(exclusion.answer),撤回已保存:!!prior.citation&&!!d.one(`SELECT 1 FROM judgment_corrections c JOIN records r ON r.id=c.correction_id
    WHERE c.record_id=? AND c.quote=? AND r.content=?`,conflict.id,prior.citation.quote,block)});
  const afterBlock=await dm(episodeQuestion);
  score('撤回后再次询问',{真实调用:afterBlock.modelUsed,原话不再引用:!!prior.citation&&afterBlock.citation?.quote!==prior.citation.quote&&!afterBlock.answer.includes(prior.citation.quote),无擅自归因:!unsupported(afterBlock.answer)});
  const quiet=await dm('青砚样例厂公告里的合并报表和母公司报表，会计口径有什么不同？');
  score('同股无关问题安静',{真实调用:quiet.modelUsed,回答当前问题:/合并/.test(quiet.answer)&&/母公司/.test(quiet.answer),无旧理由:!quiet.citation&&!/下个季度的订单验证|账户亏了|中线看/.test(quiet.answer)});
 }
 if(scores.some(s=>!s.passed))process.exitCode=1;
}finally{
 console.log(JSON.stringify({样本:'完全合成的投资对话，证券名为虚构，无平台投递',范围:coldOnly?'仅冷启动':'八场景',场景:scores,...(showTranscript?{人工核对用合成问答:syntheticTurns}:{})},null,2));
 ledger.exec('BEGIN IMMEDIATE');
 let total=0;
 try{
  for(const u of d.all<{id:string;model:string;tokens:number;created_at:string}>('SELECT * FROM usage')){
   const model=u.model.replace(/^(pending:|unconfirmed:|reserved:)?/,'$1dilemma-validation:');
   ledger.prepare('INSERT OR IGNORE INTO usage VALUES(?,?,?,?,?)').run('dilemma-validation:'+u.id,null,model,u.tokens,u.created_at);total+=u.tokens;
  }
  ledger.prepare('DELETE FROM usage WHERE id=?').run(reservation);ledger.exec('COMMIT');
 }catch(e){ledger.exec('ROLLBACK');throw e;}
 finally{ledger.close();d.db.close();rmSync(directory,{recursive:true,force:true});}
 console.log('本次计入预算的 Token',total);
}
