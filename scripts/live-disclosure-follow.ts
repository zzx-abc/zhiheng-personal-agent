// Read-only public filing replay. The question, clock, recipient and hub below are fixtures.
// Only official public disclosure requests leave this process.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {mock} from 'node:test';
import type {Run} from '../server/db';

if(!process.argv.includes('--public-replay'))throw Error('使用 --public-replay 从公开公告源回放此历史样本。');
const orders=process.argv.includes('--orders');
const dir=mkdtempSync(path.join(tmpdir(),'zh-disclosure-replay-'));
process.env.AGENT_DATA_DIR=dir;
process.env.AGENT_TEST_MODE='1';
delete process.env.MOONSHOT_API_KEY;
mock.timers.enable({apis:['Date'],now:new Date('2026-10-28T10:10:00+08:00')});
const db=await import('../server/db');
try{
 await import('../server/notifications');
 const {saveConnection}=await import('../server/feishu/config');
 const {profilePath}=await import('../server/feishu/unified-store');
 const {receiveMessage,processFeishu,sendFeishu,feishuResult}=await import('../server/feishu/receiver');
 const {tickDisclosureFollows}=await import('../server/disclosure-follow/service');
 const {deliverDisclosureNotice}=await import('../server/disclosure-follow/delivery');
 const chat='oc_fixture_replay',sender='ou_fixture_replay',app='cli_replay',tenant='replay';
 saveConnection({appId:app,appSecret:'synthetic-offline',allowedUsers:[sender],allowedChats:[chat],enabled:true,collectionMode:false});
 writeFileSync(profilePath,JSON.stringify({appId:app,tenantKey:tenant,ownerOpenId:sender,botOpenId:'ou_fixture_bot',radarChatId:'oc_fixture_group',taskIds:[db.id()],environment:'test',enabled:true}));
 const transport={download:async():Promise<Buffer>=>{throw Error('no attachment in replay')},
  reply:async()=>({code:0,messageId:'om_replay_'+db.id()})};
 async function receive(text:string,parent?:string){
  const event={app_id:app,tenant_key:tenant,event_id:db.id(),sender:{sender_type:'user',sender_id:{open_id:sender}},
   message:{message_type:'text',message_id:'om_fixture_'+db.id(),chat_id:chat,chat_type:'p2p',content:JSON.stringify({text}),parent_id:parent}};
  const received=receiveMessage(event);
  if(!('runId' in received)||!received.runId)throw Error('隔离入站未成功');
  const run=db.one<Run>('SELECT * FROM runs WHERE id=?',received.runId)!;
  await processFeishu(run,transport,async()=>{throw Error('此回放不调用模型');});
  const answer=feishuResult(run);
  assert.ok(answer?.text,'没有有效回复');
  const sent=await sendFeishu(run,db.id(),transport);
  assert.equal(sent.status,'sent','本机回复未通过出站核查');
  return {text:answer.text as string,messageId:sent.messageId};
 }
 const question=orders?'我在等北方华创的在手订单兑现。':'我想跟踪北方华创2026年前三季度营业收入同比有没有增长？';
 const topicEvidence=orders?/交付.*压力/:/15\.26/;
 const original=await receive(question);
 const delegated=await receive('以后有相关公告帮我接着看，有证据时提醒我',original.messageId);
 console.log('合成私聊 · 委托回执',delegated.text);
 const notices:{messageId:string;text:string}[]=[];
 const capture=async(destination:string,text:string)=>{
  assert.equal(destination,chat);
  const messageId='om_local_receipt_'+db.id();
  notices.push({messageId,text});
  return {code:0,messageId};
 };
 await tickDisclosureFollows();
 await deliverDisclosureNotice(capture);
 assert.equal(notices.length,0,'首次检查不应推送历史公告');
 for(const iso of ['2026-10-30T20:30:00+08:00','2026-10-30T21:15:00+08:00','2026-10-31T20:30:00+08:00']){
  mock.timers.setTime(Date.parse(iso));
  await tickDisclosureFollows();
  await deliverDisclosureNotice(capture);
  if(notices.some(n=>topicEvidence.test(n.text)))break;
 }
 const report=notices.find(n=>topicEvidence.test(n.text));
 assert.ok(report,'公开样本的目标段落未通过收件和投递校验');
 console.log('投递替身收到公开披露结果',report.text);
 const proof=await receive('看依据',report.messageId);
 assert.match(proof.text,topicEvidence);
 assert.match(proof.text,/1225641389/);
 assert.match(proof.text,/第\s*2\s*页|PDF.{0,12}2/);
 console.log('回复投递回执 · 依据',proof.text);
 const reading=await receive('这回答了我原来的问题吗？',report.messageId);
 assert.match(reading.text,topicEvidence);
 assert.ok(reading.text!==proof.text&&!reading.text.includes('https://'),'判断与查阅原文应该分别回应两种问题');
 console.log('回复投递回执 · 对原问题的判断',reading.text);
 mock.timers.setTime(Date.parse('2026-11-03T10:00:00+08:00'));
 const progress=await receive('我上次让你盯的北方华创公告，有进展吗？');
 assert.match(progress.text,/北方华创/);
 assert.match(progress.text,/最近检查|核对.*公告/);
 assert.match(progress.text,/仍待执行/,'回放时钟已过计划时刻，应如实显示尚未执行');
 console.log('跨日直接找回 · 进度',progress.text);
 const paused=await receive('暂停',report.messageId);
 assert.match(paused.text,/已暂停/);
 console.log('回复投递回执 · 状态',paused.text);
 console.log('公开历史回放完成。飞书接收者与平台回执为本地替身。未向真实对话发送消息。');
}finally{mock.timers.reset();db.db.close();rmSync(dir,{recursive:true,force:true});}
