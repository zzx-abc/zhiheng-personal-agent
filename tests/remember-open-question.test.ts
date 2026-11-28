// Synthetic inbox and model. No Feishu transmission, scheduling or market lookups.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {Run} from '../server/db';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(tmpdir(),'zh-open-question-'));
process.env.AGENT_TEST_MODE='1';
const d=await import('../server/db');
await import('../server/notifications');
const {saveConnection}=await import('../server/feishu/config');
const {profilePath}=await import('../server/feishu/unified-store');
const {receiveMessage,processFeishu}=await import('../server/feishu/receiver');
const {openInvestmentQuestion}=await import('../server/judgment-passages');
const profile={environment:'test',enabled:true,appId:'cli_test',tenantKey:'fixture',ownerOpenId:'ou_owner',botOpenId:'ou_bot',radarChatId:'oc_radar',taskIds:[d.id()]};
saveConnection({appId:profile.appId,appSecret:'fixture-not-real-secret',allowedUsers:['ou_owner'],allowedChats:[],enabled:true,collectionMode:false});
writeFileSync(profilePath,JSON.stringify(profile));
const text='我想跟踪江丰电子的在手订单有没有增加？';
const blocked=async():Promise<never>=>{throw Error('隔离测试禁止飞书传输');};
const transport={reply:blocked,send:blocked,download:blocked};
function inbound(text:string,group=false,sender='ou_owner'){
 return {app_id:profile.appId,tenant_key:profile.tenantKey,event_id:d.id(),sender:{sender_type:'user',sender_id:{open_id:sender}},
  message:{message_id:'om_'+d.id(),chat_id:group?'oc_radar':'oc_dm',chat_type:group?'group':'p2p',message_type:'text',content:JSON.stringify({text}),...(group?{mentions:[{id:{open_id:profile.botOpenId}}]}:{})}};
}
const reply=async()=>({answer:'可以看连续报告期末未履约订单余额，并核对合同范围是否一致。',index:null,connection:''});
async function processInput(ev:ReturnType<typeof inbound>){
 const receipt=receiveMessage(ev);
 assert.ok('runId' in receipt&&receipt.runId);
 const run=d.one<Run>('SELECT * FROM runs WHERE id=?',receipt.runId)!;
 await processFeishu(run,transport,reply);
 const saved=d.one<Run>('SELECT * FROM runs WHERE id=?',run.id)!;
 return {run,answer:(JSON.parse(saved.result||'{}').feishu||{}).text};
}
test('ordinary owner DM preserves the exact outstanding question once on repeated delivery, with a scoped source',async()=>{
 const ev=inbound(text);const {run,answer}=await processInput(ev);
 assert.match(answer,/已记下这条待核实的问题/);
 assert.equal((receiveMessage(ev) as {duplicate?:boolean}).duplicate,true);
 await processFeishu(run,transport,reply);
 const rows=d.all<{content:string;scene:string}>(`SELECT r.content,s.scene FROM judgment_turns j JOIN records r ON r.id=j.record_id
  JOIN feishu_scopes s ON s.run_id=j.run_id WHERE r.kind='message' AND r.role='user' AND s.sender='ou_owner' AND s.chat='oc_dm' AND j.run_id=?`,run.id);
 assert.deepEqual(rows.map(x=>[x.content,x.scene]),[[text,'p2p']]);
 assert.equal(openInvestmentQuestion(rows[0].content),text);
 assert.equal(d.one<{n:number}>('SELECT count(*) n FROM tasks')!.n,0);
});
test('an owner can name the evidence they are waiting for in everyday language',async()=>{
 const waiting='我在等江丰电子的在手订单兑现。';
 const {answer,run}=await processInput(inbound(waiting));
 assert.match(answer,/已记下这条待核实的问题/);
 assert.equal(d.one<{content:string}>('SELECT content FROM records WHERE id=?',run.id)?.content,waiting);
 assert.equal(openInvestmentQuestion('我想核实江丰电子的在手订单有没有增加？'),'我想核实江丰电子的在手订单有没有增加？');
});
test('a model promising monitoring cannot issue that promise from a saved question',async()=>{
 const receipt=receiveMessage(inbound(text));
 assert.ok('runId' in receipt&&receipt.runId);
 const run=d.one<Run>('SELECT * FROM runs WHERE id=?',receipt.runId)!;
 await processFeishu(run,transport,async()=>({answer:'已开启自动监控，我会每天提醒你。',index:null,connection:''}));
 const answer=JSON.parse(d.one<Run>('SELECT * FROM runs WHERE id=?',run.id)!.result!).feishu.text;
 assert.match(answer,/只保存原话/);assert.doesNotMatch(answer,/已开启|每天提醒/);
 assert.equal(d.one<{n:number}>('SELECT COUNT(*) n FROM tasks')!.n,0);
});
test('the owner still receives a truthful saved-original receipt when a model is unavailable',async()=>{
 const receipt=receiveMessage(inbound(text));
 assert.ok('runId' in receipt&&receipt.runId);
 const run=d.one<Run>('SELECT * FROM runs WHERE id=?',receipt.runId)!;
 await processFeishu(run,transport,async()=>{throw Error('fixture unavailable');});
 const answer=JSON.parse(d.one<Run>('SELECT * FROM runs WHERE id=?',run.id)!.result!).feishu.text;
 assert.match(answer,/已记下.*模型未完成分析/);assert.ok(d.one('SELECT 1 FROM judgment_turns WHERE run_id=?',run.id));
});
test('questions about terms, spot prices, hypotheses or someone else’s thesis do not create personal questions',async()=>{
 for(const value of ['订单是什么意思？','我想跟踪在手订单是什么意思？','我想关注江丰电子现在的报价是多少？','转发：我想跟踪江丰电子下季订单。','同事问：我想跟踪江丰电子的在手订单有没有增加？','朋友问：\n我想跟踪江丰电子的在手订单有没有增加？','我想关注江丰电子现在的报价，听说有新订单？','假设我想跟踪江丰电子的订单，应该怎么看？']){
  assert.equal(openInvestmentQuestion(value),null,value);
  const {run}=await processInput(inbound(value));assert.equal(d.one('SELECT 1 FROM judgment_turns WHERE run_id=?',run.id),undefined,value);
 }
});
test('the normal collection route retains priority, and radar groups or an unknown sender cannot create a private question',async()=>{
 const {run,answer}=await processInput(inbound('收藏。'+text));
 assert.equal(d.one('SELECT 1 FROM judgment_turns WHERE run_id=?',run.id),undefined);
 assert.ok(d.one("SELECT 1 FROM library_ingestions WHERE channel='feishu'"),answer);
 const group=await processInput(inbound(text,true));assert.equal(d.one('SELECT 1 FROM judgment_turns WHERE run_id=?',group.run.id),undefined);
 assert.deepEqual(receiveMessage(inbound(text,false,'ou_else')),{ignored:true});
});
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
