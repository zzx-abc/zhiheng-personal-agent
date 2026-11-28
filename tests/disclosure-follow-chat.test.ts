// Synthetic Feishu identities, inbox, and transport. No network or model is called.
import test,{after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type {Run} from '../server/db';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(os.tmpdir(),'zh-follow-inbox-'));
process.env.AGENT_TEST_MODE='1';
const d=await import('../server/db');
await import('../server/notifications');
const cfg=await import('../server/feishu/config');
const u=await import('../server/feishu/unified-store');
const f=await import('../server/feishu/receiver');
const service=await import('../server/disclosure-follow/service');
const profile={environment:'test',enabled:true,appId:'cli_test',tenantKey:'fixture',ownerOpenId:'ou_owner',botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[d.id()]};
cfg.saveConnection({appId:profile.appId,appSecret:'synthetic-only',allowedUsers:['ou_owner'],allowedChats:[],enabled:true,collectionMode:false});
writeFileSync(u.profilePath,JSON.stringify(profile));
const transport={reply:async()=>({code:0,messageId:'om_reply_'+d.id()}),download:async()=>{throw Error('unexpected network');}};
async function input(text:string,parent?:string,chat='oc_dm'){
 const group=chat===profile.radarChatId;
 const ev={app_id:profile.appId,tenant_key:'fixture',event_id:d.id(),sender:{sender_type:'user',sender_id:{open_id:'ou_owner'}},
  message:{message_type:'text',message_id:'om_'+d.id(),chat_id:chat,chat_type:group?'group':'p2p',content:JSON.stringify({text}),parent_id:parent,
   ...(group?{mentions:[{id:{open_id:'ou_bot'}}]}:{})}};
 const x=f.receiveMessage(ev);
 if(!('runId'in x)||!x.runId)throw Error('missing fake receipt');
 const run=d.one<Run>('SELECT * FROM runs WHERE id=?',x.runId)!;
 await f.processFeishu(run,transport,async()=>({answer:'合成回答',index:null,connection:''}));
 return {run,scope:u.scopeFor(run.id)!,value:f.feishuResult(run)};
}
async function delivered(run:Run){
 const r=await f.sendFeishu(run,d.id(),transport);
 assert.equal(r.status,'sent');assert.ok(r.messageId);return r.messageId;
}
beforeEach(()=>{d.exec('DELETE FROM disclosure_follows');d.exec('DELETE FROM runs WHERE mode=?','feishu_ingest');});
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
const waiting='我想跟踪北方华创2026年前三季度营业收入同比有没有增长？';
const delegate='以后有相关公告帮我接着看，有证据时提醒我';
test('a separate delegation on an actually delivered personal question creates one inspectable task; correction invalidates outgoing text',async()=>{
 const q=await input(waiting);
 assert.match(q.value.text,/已记下/);
 const sent=await delivered(q.run);
 const r=await input(delegate,sent);
 assert.match(r.value.text,/北方华创 · F-[a-f\d]{8} · 跟进中/);
 const [task]=service.listFollows(r.scope);
 assert.equal(task.question,waiting);assert.equal(task.stock.symbol,'sz002371');
 const progress=await input('跟进到哪了',await delivered(r.run));
 assert.match(progress.value.text,/首次检查尚未完成/);
 const other=await input('暂停 '+task.id,undefined,'oc_other_dm');
 assert.match(other.value.text,/无法访问/);
 assert.equal(service.getFollow(r.scope,task.id)?.state,'active');
 const pause=await input('暂停',await delivered(progress.run));
 assert.match(pause.value.text,/已暂停/);
 await input('恢复 '+task.id);assert.equal(service.getFollow(r.scope,task.id)?.state,'active');
 const pending=await input('进度 '+task.id);
 const correction=d.id();
 d.exec("INSERT INTO records VALUES(?,NULL,'user','correction',?,?,NULL)",correction,'合成纠正：原来指的是另一项指标。',d.now());
 d.exec('INSERT INTO record_context VALUES(?,?,?)',correction,q.run.id,q.run.id);
 assert.equal(f.feishuResult(pending.run),null);
 assert.match((await input('删除 '+task.id+' 确认',undefined,'oc_other_dm')).value.text,/没有这项/);
 assert.ok(d.one('SELECT 1 FROM disclosure_follows WHERE id=?',task.id));
 assert.match((await input('删除 '+task.id+' 确认')).value.text,/已删除/);
 assert.equal(d.one('SELECT 1 FROM disclosure_follows WHERE id=?',task.id),undefined);
});
test('clarification continues only a delivered request and preserves its original scope and question',async()=>{
 const offer=await input('以后帮我看江丰电子的公告，有变化提醒我。');
 assert.match(offer.value.text,/哪项经营变化/);
 const done=await input('在手订单有没有增加？',await delivered(offer.run));
 assert.match(done.value.text,/江丰电子 · F-/);
 assert.equal(service.listFollows(done.scope)[0].question,'在手订单有没有增加？');
 d.exec('DELETE FROM records WHERE id=?',offer.run.id);
 assert.equal(service.listFollows(done.scope).length,0);
 const b=await input('以后有公告帮我跟踪在手订单变化。');
 assert.match(b.value.text,/哪一家/);
 const named=await input('江丰电子',await delivered(b.run));
 assert.match(named.value.text,/江丰电子 · F-/);
});
test('one-step delegation, actual pause, manual check and stop use targeted owner jobs',async()=>{
 const created=await input('我想跟踪江丰电子的在手订单有没有增加？后续有相关公告帮我看一下。');
 const [v]=service.listFollows(created.scope);
 assert.equal(v.question,'我想跟踪江丰电子的在手订单有没有增加？');
 const pr=await input('现在检查一次 '+v.id);assert.match(pr.value.text,/已安排/);
 assert.match((await input('看依据 '+v.id)).value.text,/没有能引用的公告正文/);
 await input('停止 '+v.id);assert.equal(service.getFollow(created.scope,v.id)?.state,'stopped');
 assert.match((await input('我的公告跟进')).value.text,/已停止/);
});
test('a one-off question, price strategy, quotation or unrelated message cannot authorize a follow',async()=>{
 for(const text of [waiting,'帮我查一下江丰电子这次公告的在手订单。','以后江丰电子股价跌破40元请提醒我。','朋友说以后有江丰电子订单公告帮我盯一下。',
  '举例：今后帮我跟进江丰电子营业收入公告。','不要跟踪江丰电子的在手订单，以后有公告也不用提醒我。','以后帮我跟踪江丰电子的公告，只有在手订单同比增长超过10%才提醒我。','每周帮我跟踪江丰电子的订单公告。']){
  const r=await input(text);
  assert.equal(service.listFollows(r.scope).length,0,text);
 }
 const saved=await input(waiting);
 await input(delegate,'om_missing');assert.equal(service.listFollows(saved.scope).length,0);
 await input(delegate,await delivered(saved.run),'oc_other_dm');assert.equal(service.listFollows(saved.scope).length,0);
 await input('以后有江丰电子订单公告帮我看。',undefined,'oc_group');
 assert.equal(d.one<{n:number}>('SELECT count(*) n FROM disclosure_follows')?.n,0);
});

test('asking for the original context and asking what it means produce different replies bound to the same delivered filing',async()=>{
 const made=await input('以后有江丰电子订单公告帮我看。');const [v]=service.listFollows(made.scope);
 const ids=['om_first_fixture','om_later_fixture'];
 const add=(i:number)=>{
  const quote='合成订单原句'+i;
  const proof=JSON.stringify({status:'matched',quote,excerpt:'前文背景'+i+'。'+quote+'。后文会计口径'+i+'。',finding:'合成核对结果'+i+'，仍缺交付证据。',locator:'第'+(i+1)+'页'});
  d.exec(`INSERT INTO disclosure_documents(follow,document,title,day,url,state,priority,proof,receipt,delivery,message_id)
    VALUES(?,?,?,?,?,'matched',1,?,?,'sent',?)`,v.id,'doc'+i,'公告'+i,'2026-10-'+(20+i),'https://example.com/synthetic/'+i,proof,d.id(),ids[i]);
 };
 add(0);add(1);
 const evidence=await input('看依据',ids[0]);assert.match(evidence.value.text,/前文背景0.*合成订单原句0.*后文会计口径0/);assert.doesNotMatch(evidence.value.text,/合成核对结果|前文背景1/);
 const answer=await input('这回答了我原来的问题吗',await delivered(evidence.run));assert.match(answer.value.text,/你要核对的是/);assert.match(answer.value.text,/合成核对结果0/);assert.doesNotMatch(answer.value.text,/合成核对结果1|前文背景|后文会计口径/);
 const latest=await input('看依据 '+v.id);assert.match(latest.value.text,/前文背景1/);
});
test('after several days an explicit read of delegated work resolves by issuer or metric within the current private chat',async()=>{
 const first=await input('以后有江丰电子在手订单公告帮我看。');await delivered(first.run);
 const second=await input('以后有北方华创营业收入公告帮我看。');await delivered(second.run);
 const daysAgo=new Date(Date.now()-4*86400_000).toISOString();
 for(const run of [first.run,second.run]){
  d.exec('UPDATE runs SET created_at=? WHERE id=?',daysAgo,run.id);
  d.exec('UPDATE feishu_replies SET created_at=? WHERE run_id=?',daysAgo,run.id);
 }
 const explicit=await input('我上次让你盯的北方华创公告，有进展吗？');
 assert.match(explicit.value.text,/北方华创/);assert.doesNotMatch(explicit.value.text,/江丰电子/);
 const afterComma=await input('我之前让你跟的公告，北方华创有进展吗？');assert.match(afterComma.value.text,/北方华创 · F-/);assert.doesNotMatch(afterComma.value.text,/江丰电子/);
 const ask='我之前让你跟的公告现在怎样了？';
 const foreign=await input(ask,undefined,'oc_other_dm');assert.match(foreign.value.text,/没有找到/);assert.doesNotMatch(foreign.value.text,/江丰|北方|F-[\da-f]{8}/);
 const choices=await input(ask);assert.match(choices.value.text,/你指哪一项/);assert.match(choices.value.text,/江丰电子/);assert.match(choices.value.text,/北方华创/);
 const receipt=await delivered(choices.run);
 const selected=await input('在手订单',receipt);assert.match(selected.value.text,/江丰电子.*跟进中/);
 const byName=await input('北方华创',receipt);assert.match(byName.value.text,/北方华创.*跟进中/);
 const foreignReply=await input('北方华创',receipt,'oc_other_dm');assert.doesNotMatch(foreignReply.value.text,/F-[\da-f]{8}/);
 const unrelated=await input('我之前让你盯的贵州茅台公告有进展吗？');assert.doesNotMatch(unrelated.value.text,/F-[\da-f]{8}/);
 const oneOff=await input('帮我查一下北方华创的最新公告');assert.doesNotMatch(oneOff.value.text,/F-[\da-f]{8}/);
 assert.ok(service.listFollows(first.scope).every(v=>v.state==='active'));
 const active=service.listFollows(first.scope).find(v=>v.stock.name==='北方华创')!;
 service.deleteFollow(first.scope,active.id);
 const only=await input(ask);assert.match(only.value.text,/江丰电子 · F-/);
 const other=await input('我之前让你跟的公告，贵州茅台有进展吗？');assert.doesNotMatch(other.value.text,/江丰电子|F-[\da-f]{8}/);
});
