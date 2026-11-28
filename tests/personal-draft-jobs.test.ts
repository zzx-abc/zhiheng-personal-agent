import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {NextRequest} from 'next/server';

process.env.AGENT_DATA_DIR=mkdtempSync(path.join(tmpdir(),'zh-personal-draft-routes-'));
process.env.AGENT_TEST_MODE='1';
const db=await import('../server/db');
const {capture}=await import('../server/store');
const {profilePath}=await import('../server/feishu/unified-store');
const {saveConnection}=await import('../server/feishu/config');
const {receiveMessage,processFeishu,feishuResult}=await import('../server/feishu/receiver');
const {processPersonalDraft}=await import('../server/personal-draft-jobs');
const {claim}=await import('../server/engine');
const handlers=await import('../app/api/personal-strategy/route');
after(()=>{db.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
const url='http://127.0.0.1:3210/api/personal-strategy';
const profile={environment:'test',enabled:true,appId:'cli_testpersonal',tenantKey:'synthetic',ownerOpenId:'ou_owner',
 botOpenId:'ou_testbot',radarChatId:'oc_radar',taskIds:[db.id()]};
function receive(text:string,scene='p2p',parent?:string){
 const message_id='om_'+db.id();
 const response=receiveMessage({app_id:profile.appId,tenant_key:profile.tenantKey,event_id:db.id(),
  sender:{sender_type:'user',sender_id:{open_id:profile.ownerOpenId}},
  message:{message_id,chat_id:scene==='p2p'?'oc_private':profile.radarChatId,chat_type:scene,message_type:'text',
   mentions:[{id:{open_id:profile.botOpenId}}],content:JSON.stringify({text}),parent_id:parent}});
 assert.ok('runId' in response&&response.runId);
 return {runId:response.runId,message_id};
}
async function post(body:Record<string,unknown>){
 const res=await handlers.POST(new NextRequest(url,{method:'POST',headers:{host:'127.0.0.1:3210','content-type':'application/json'},body:JSON.stringify(body)}));
 return {status:res.status,...await res.json()};
}
async function get(query=''){const res=await handlers.GET(new NextRequest(url+query,{headers:{host:'127.0.0.1:3210'}}));assert.equal(res.status,200);return res.json();}
before(()=>{
 saveConnection({appId:profile.appId,appSecret:'synthetic-only',allowedUsers:[profile.ownerOpenId],allowedChats:[],enabled:true,collectionMode:false});
 writeFileSync(profilePath,JSON.stringify(profile));
});
test('Web keeps personal and market jobs distinct; validates selected sources on submit, before work, and when read after a correction',async()=>{
 assert.equal((await post({action:'generate_personal',text:'合成输入'})).status,400);
 receive('我的策略');
 const recordId=capture('合成原话，想比较三家示例公司的相对强弱。',null);
 assert.ok((await get('?ideas=1')).ideas.some((x:{id:string})=>x.id===recordId));
 assert.equal((await post({action:'generate_personal'})).status,400);
 assert.equal((await post({action:'generate_personal',recordId:db.id()})).status,400);
 const input={action:'generate_personal',recordId,text:'合成补充，请只在尾盘检查。'};
 const first=await post(input);
 assert.equal(first.status,202);
 assert.equal((await post(input)).runId,first.runId);
 assert.equal((await post({...input,text:'另一份样例'})).status,400);
 const market=await post({action:'generate'});assert.equal(market.status,202);assert.notEqual(market.runId,first.runId);
 assert.equal((await get()).personalJob.status,'queued');
 const run=claim(['personal_draft'])!;assert.equal(run.id,first.runId);
 await processPersonalDraft(run,async(_scope,_key,source)=>{
  assert.deepEqual(source,{recordId,text:input.text});return {watchId:null,text:'暂不提案。缺少两只参照股。',checks:[]};
 });
 const summary=await get();assert.equal(summary.job.status,'queued');
 assert.equal(summary.personalJob.status,'partial');assert.match(summary.personalJob.summary,/参照股/);
 assert.deepEqual(summary.personalJob.input,{text:input.text,recordId});
 const next=await post(input);assert.equal(next.status,202);assert.notEqual(next.runId,first.runId);
 capture('合成纠正，之前的想法已撤回。',recordId,'correction');
 assert.equal((await get()).personalJob.input,null);assert.equal((await get()).personalJob.status,'stale');
 await processPersonalDraft(claim(['personal_draft'])!,async()=>assert.fail('withdrawn source should not call the model'));
 assert.equal((await post(input)).status,400);
 assert.ok(!(await get('?ideas=1')).ideas.some((x:{id:string})=>x.id===recordId));
 db.exec('DELETE FROM records WHERE id=?',recordId);
 assert.equal((await get()).personalJob,null);
 assert.equal(db.one<{result:string|null}>('SELECT result FROM runs WHERE id=?',first.runId)?.result,null);
});
test('private chat routes the personal command explicitly and groups cannot generate a personal plan',async()=>{
 const transport={download:async()=>assert.fail('unexpected download'),reply:async()=>assert.fail('unexpected delivery')};
 const cases=[{scene:'p2p',command:'根据我的想法生成草案',expected:/接上你的想法/},
  {scene:'p2p',command:'根据我的想法生成草案',parent:'om_unknown_source',expected:/无法对应/},
  {scene:'group',command:'根据我的想法生成草案：合成测试',expected:/事件编号|私聊|雷达/}];
 for(const c of cases){
  const {runId}=receive(c.command,c.scene,c.parent);
  const run=db.one<import('../server/db').Run>('SELECT * FROM runs WHERE id=?',runId)!;
  await processFeishu(run,transport,async()=>assert.fail('no model for help, invalid quote or group'));
  const result=db.one<{result:string}>('SELECT result FROM runs WHERE id=?',run.id)!.result;
  assert.match(JSON.parse(result).feishu.text,c.expected);
 }
 const noModel=async()=>assert.fail('source with no resolvable ticker should ask for the missing information');
 const original=receive('合成原话，先观察样例行业。');
 db.exec("INSERT INTO records VALUES(?,NULL,'user','message',?,?,?)",original.runId,'合成原话，先观察样例行业。',db.now(),original.runId);
 db.exec('INSERT INTO judgment_turns VALUES(?,?)',original.runId,original.runId);
 db.exec("UPDATE runs SET status='succeeded' WHERE id=?",original.runId);
 const request=receive('根据我的想法生成草案：只在尾盘验证','p2p',original.message_id);
 const run=db.one<import('../server/db').Run>('SELECT * FROM runs WHERE id=?',request.runId)!;
 await processFeishu(run,transport,noModel);
 const proposed=feishuResult(run);
 assert.equal(proposed?.personalDraftSource?.recordId,original.runId);
 assert.match(proposed?.text||'',/暂不提案/);
 db.exec("UPDATE records SET content='已更正的测试原文' WHERE id=?",original.runId);
 assert.equal(feishuResult(run),null);
 const direct=receive('根据我的想法生成策略：先观察合成方向');
 const directRun=db.one<import('../server/db').Run>('SELECT * FROM runs WHERE id=?',direct.runId)!;
 await processFeishu(directRun,transport,noModel);
 assert.match(feishuResult(directRun)?.text||'',/暂不提案/);
});
