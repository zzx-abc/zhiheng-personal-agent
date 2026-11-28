// Synthetic test identity, inbox, and bot receipts. No network or model.
import test,{after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {Scope} from '../server/feishu/unified-store';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(os.tmpdir(),'zhiheng-dilemma-followup-'));
process.env.AGENT_TEST_MODE='1';
const d=await import('../server/db');
await import('../server/notifications');
const cfg=await import('../server/feishu/config');
const {profilePath,scopeFor}=await import('../server/feishu/unified-store');
const {dilemmaFollowup}=await import('../server/feishu/dilemma-followup');
const p={appId:'cli_test',tenantKey:'synthetic',ownerOpenId:'ou_fixture',botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[d.id()],environment:'test',enabled:true};
const first='我原来持有是等订单，今天别的方向在涨，我有点想换，能核实吗？';
const ask='价格变化只能核对盘面。你想换到哪只股票？';
let base:Scope,counter=0;
beforeEach(()=>{
 cfg.saveConnection({appId:p.appId,appSecret:'synthetic-fixture-only',allowedUsers:[p.ownerOpenId],allowedChats:[],enabled:true,collectionMode:false});
 writeFileSync(profilePath,JSON.stringify(p));
 base={app:p.appId,tenant:p.tenantKey,sender:p.ownerOpenId,chat:'oc_test',scene:'p2p',thread:'thread-a',generation:cfg.connection()!.generation,eventId:'',messageId:''};
 counter=0;
});
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
function turn(content:string,{answer,thread=base.thread,minute=counter++,deliver=true,judgment=true,scope=base}:{answer?:string;thread?:string;minute?:number;deliver?:boolean;judgment?:boolean;scope?:Scope}={}){
 const id=d.id(),at=new Date(Date.UTC(2026,10,24,2,minute)).toISOString();
 const bot='om_bot_'+id,s={...scope,thread,messageId:'om_user_'+id,eventId:'ev_'+id};
 const result=answer?JSON.stringify({feishu:{text:answer,judgment,entryIds:[]}}):null;
 d.exec("INSERT INTO runs(id,mode,status,revision,created_at,result) VALUES(?,'feishu_ingest',?,0,?,?)",id,answer?'succeeded':'queued',at,result);
 d.exec('INSERT INTO feishu_scopes VALUES(?,?,?,?,?,?,?,?,?,?)',id,s.app,s.tenant,s.sender,s.chat,s.scene,s.thread,s.generation,s.eventId,s.messageId);
 d.exec('INSERT INTO feishu_inbox VALUES(?,?,?,?,?,?,?,?,?,?)',d.id(),s.messageId,s.sender,s.chat,null,'text',JSON.stringify({text:content}),id,s.generation,at);
 if(answer&&deliver)d.exec('INSERT INTO feishu_replies VALUES(?,?,?,?,?)',bot,s.chat,'[]',id,at);
 return {id,created_at:at,s:scopeFor(id)!,bot};
}
test('two bare verified names or codes answer the delivered clarification and preserve the owner’s exact question',()=>{
 const old=turn(first,{answer:ask+'\n\n核对来源：合成材料'}),n=turn('江丰电子、300054');
 for(const text of ['江丰电子、300054','sz300666 和 鼎龙股份'])
  assert.deepEqual(dilemmaFollowup(n,n.s,text),{runId:old.id,question:first,namesText:'江丰电子、鼎龙股份'});
 for(const text of ['想了解江丰电子的 PE','江丰电子和未知企业','江丰电子、鼎龙股份、华大九天','江丰电子、江丰电子','300054是什么','换个话题，江丰电子','是什么标的？'])
  assert.equal(dilemmaFollowup(n,n.s,text),null,text);
});
test('natural requests for the security identity are recognized without treating descriptive remarks as questions',()=>{
 for(const answer of ['你说的是什么标的？','请告诉我两只股票的名称或代码。','能把两家公司的名称发给我吗？','你指的是哪只？']){
  const old=turn(first,{answer}),next=turn('鼎龙股份');
  assert.equal(dilemmaFollowup(next,next.s,'鼎龙股份',old.bot)?.runId,old.id,answer);
 }
 for(const answer of ['还缺一项信息，我不清楚你想换的是哪只股票，只能先记下。','你更关心哪只股票上涨带来的收益？']){
  const old=turn(first,{answer}),next=turn('鼎龙股份');
  assert.equal(dilemmaFollowup(next,next.s,'鼎龙股份',old.bot),null,answer);
 }
});
test('only the immediately preceding turn in the same thread is used implicitly; explicit references must target a delivered bot reply',()=>{
 const old=turn(first,{answer:ask});
 const separate=turn('江丰电子',{thread:'other'});
 assert.equal(dilemmaFollowup(separate,separate.s,'江丰电子'),null);
 assert.deepEqual(dilemmaFollowup(separate,separate.s,'江丰电子',old.bot),{runId:old.id,question:first,namesText:'江丰电子'});
 turn('什么是市净率？',{answer:'合成解释',judgment:false});
 const newer=turn('江丰电子');
 assert.equal(dilemmaFollowup(newer,newer.s,'江丰电子'),null);
 assert.equal(dilemmaFollowup(newer,newer.s,'江丰电子',old.s.messageId),null);
 assert.equal(dilemmaFollowup(newer,newer.s,'江丰电子','om_unknown'),null);
});
test('implicit clarification expires after 30 minutes, pending intervening input cannot be skipped, undelivered answers cannot bind',()=>{
 const old=turn(first,{answer:ask,minute:0});
 const n=turn('江丰电子',{minute:31});assert.equal(dilemmaFollowup(n,n.s,'江丰电子'),null);
 assert.equal(dilemmaFollowup(n,n.s,'江丰电子',old.bot)?.runId,old.id);
 const u=turn(first,{answer:ask,deliver:false,minute:32}),v=turn('江丰电子',{minute:33});
 assert.equal(dilemmaFollowup(v,v.s,'江丰电子'),null);assert.equal(dilemmaFollowup(v,v.s,'江丰电子',u.bot),null);
 turn(first,{answer:ask,minute:34});turn('另一件事',{minute:35});
 const end=turn('江丰电子',{minute:36});assert.equal(dilemmaFollowup(end,end.s,'江丰电子'),null);
});
test('permission, provenance, source withdrawal, stale results and generic questions stop continuation',()=>{
 const old=turn(first,{answer:ask}),n=turn('江丰电子');
 assert.equal(dilemmaFollowup(n,{...n.s,chat:'oc_other'},'江丰电子',old.bot),null);
 assert.equal(dilemmaFollowup(n,{...n.s,scene:'group'},'江丰电子',old.bot),null);
 const foreign=turn(first,{answer:ask,scope:{...base,sender:'ou_other'}}),own=turn('江丰电子');
 assert.equal(dilemmaFollowup(own,own.s,'江丰电子',foreign.bot),null);
 d.exec("UPDATE runs SET status='stale' WHERE id=?",old.id);
 assert.equal(dilemmaFollowup(n,n.s,'江丰电子',old.bot),null);
 const missing=turn(first,{answer:ask}),newest=turn('江丰电子');
 d.exec("UPDATE feishu_inbox SET content='{}' WHERE run_id=?",missing.id);
 assert.equal(dilemmaFollowup(newest,newest.s,'江丰电子',missing.bot),null);
 for(const [question,answer] of [[first,'你觉得哪个更合适？'],[first,'你想换到哪只股票？你更看重什么？'],[first,'看看证据。\n\n核对来源：哪只股票？'],['股票代码是什么意思？',ask]]){
  const prior=turn(question,{answer}),now=turn('江丰电子');
  assert.equal(dilemmaFollowup(now,now.s,'江丰电子',prior.bot),null,answer);
 }
 const prior=turn(first,{answer:ask}),now=turn('江丰电子');
 writeFileSync(profilePath,JSON.stringify({...p,enabled:false}));
 assert.equal(dilemmaFollowup(now,now.s,'江丰电子',prior.bot),null);
});
