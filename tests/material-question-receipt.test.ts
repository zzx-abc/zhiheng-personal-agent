// Fictional source and recipient. The fake Feishu transport never leaves this process.
import assert from 'node:assert/strict';
import test,{after} from 'node:test';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type {Run} from '../server/db';

process.env.AGENT_DATA_DIR=mkdtempSync(path.join(os.tmpdir(),'zh-question-receipt-'));
process.env.AGENT_TEST_MODE='1';
const d=await import('../server/db');
await import('../server/notifications');
const cfg=await import('../server/feishu/config');
const u=await import('../server/feishu/unified-store');
const f=await import('../server/feishu/receiver');
const lib=await import('../server/library/service');
const {processLibrary}=await import('../server/library/processor');
const {currentQuestionConnection,dismissWebQuestion}=await import('../server/library/question-receipt');
const {capture}=await import('../server/store');
cfg.saveConnection({appId:'cli_fixture',appSecret:'synthetic-local',allowedUsers:['ou_owner'],allowedChats:[],enabled:true,collectionMode:false});
writeFileSync(u.profilePath,JSON.stringify({environment:'test',enabled:true,appId:'cli_fixture',tenantKey:'tenant',ownerOpenId:'ou_owner',botOpenId:'ou_bot',radarChatId:'oc_radar',taskIds:[d.id()]}));
const fakeTransport={download:async()=>{throw Error('unexpected download')},reply:async()=>({code:0,messageId:'om_bot_'+d.id()})};
async function receive(text:string,parent?:string){
 const ev={app_id:'cli_fixture',tenant_key:'tenant',event_id:d.id(),sender:{sender_type:'user',sender_id:{open_id:'ou_owner'}},
  message:{message_type:'text',message_id:'om_'+d.id(),chat_id:'oc_private',chat_type:'p2p',content:JSON.stringify({text}),parent_id:parent}};
 const result=f.receiveMessage(ev);
 if(!('runId' in result)||!result.runId)throw Error('expected inbound');
 const run=d.one<Run>('SELECT * FROM runs WHERE id=?',result.runId)!;
 await f.processFeishu(run,fakeTransport,async()=>({answer:'合成回答',index:null,connection:''}));
 return d.one<Run>('SELECT * FROM runs WHERE id=?',run.id)!;
}
async function finish(entryId:string){
 const job=d.one<{run_id:string}>('SELECT run_id FROM library_jobs WHERE entry_id=? ORDER BY version DESC LIMIT 1',entryId)!;
 d.exec("UPDATE runs SET status='running' WHERE id=?",job.run_id);
 await processLibrary(d.one<Run>('SELECT * FROM runs WHERE id=?',job.run_id)!,async()=>({items:[]}));
 return d.one<Run>('SELECT * FROM runs WHERE id=?',job.run_id)!;
}
test('a private material receipt answers the earlier question, revalidates it before sending and dismisses exactly the delivered pair',async()=>{
 const q='我想跟踪江丰电子的在手订单有没有增加？';
 const old=await receive(q);
 const current=await receive('帮我收一下。\n测试用材料。江丰电子2025年在手订单金额下降8%。');
 const entryId=JSON.parse(current.result!).feishu.entryIds[0];
 assert.ok(entryId);
 const job=await finish(entryId);
 const value=f.feishuResult(job);
 assert.ok(value?.questionKey);
 assert.ok(value.text.includes(q));
 assert.match(value.text,/在手订单金额下降8%/);
 assert.ok(!value.text.includes('买入'));
 const scope=u.scopeFor(old.id)!;
 assert.equal(currentQuestionConnection(entryId),null);
 assert.equal(currentQuestionConnection(entryId,scope)?.key,value.questionKey);
 const sent=await f.sendFeishu(job,d.id(),fakeTransport);
 assert.equal(sent.status,'sent');
 const evidence=await receive('看依据',sent.messageId);
 assert.match(JSON.parse(evidence.result!).feishu.text,/测试用材料。江丰电子2025年在手订单金额下降8%/);
 assert.ok(f.feishuResult(evidence));
 const dismissed=await receive('不是这个问题',sent.messageId);
 assert.equal(f.feishuResult(evidence),null);
 const changed=await receive('看依据',sent.messageId);
 assert.match(JSON.parse(changed.result!).feishu.text,/更新或撤回/);
 assert.match(JSON.parse(dismissed.result!).feishu.text,/已移除/);
 assert.equal(currentQuestionConnection(entryId,scope),null);
 assert.equal(lib.entry(entryId).status,'active');
 assert.equal(d.one<{content:string}>('SELECT content FROM records WHERE id=?',old.id)?.content,q);
 assert.equal(d.one<{n:number}>('SELECT COUNT(*) AS n FROM library_question_receipts')?.n,1);
 const again=await receive('收藏这份。测试用材料。江丰电子2025年在手订单金额增长2%。');
 const other=JSON.parse(again.result!).feishu.entryIds[0];
 const next=await finish(other);
 assert.ok(f.feishuResult(next)?.questionKey);
 d.exec('DELETE FROM records WHERE id=?',old.id);
 assert.ok(!f.feishuResult(next)?.questionKey);
 let body='';
 await f.sendFeishu(next,d.id(),{...fakeTransport,reply:async(_id,text)=>{body=text;return {code:0,messageId:'om_bot_'+d.id()};}});
 assert.ok(body);assert.ok(!body.includes(q));
});
test('web refresh checks the original question and dismisses one association without removing the material',async()=>{
 const raw='我想核实北方华创2025年的营业收入是否增长？';
 const questionId=capture(raw,null);d.exec("UPDATE records SET created_at='2025-03-01T00:00:00Z' WHERE id=?",questionId);
 const id=lib.ingest({text:'测试用材料。北方华创2025年营业收入增长10%。',intent:'collect',eventKey:d.id()}).entryIds[0];
 await finish(id);
 const match=currentQuestionConnection(id);assert.ok(match);assert.equal(match.question,raw);
 assert.throws(()=>dismissWebQuestion(id,'invalid'),/已更新/);
 dismissWebQuestion(id,match.key);assert.equal(currentQuestionConnection(id),null);
 assert.ok(lib.entry(id).asset_id);
});
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
