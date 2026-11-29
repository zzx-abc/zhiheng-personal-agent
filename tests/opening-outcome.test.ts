// Synthetic observation, quote and private receipt. The transport never contacts Feishu.
import assert from 'node:assert/strict';
import test,{after} from 'node:test';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {OpeningRules} from '../server/personal-watch/opening-rules';
import type {Scope} from '../server/feishu/unified-store';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(tmpdir(),'zh-opening-outcome-'));
process.env.AGENT_TEST_MODE='1';
await import('../server/notifications');
const d=await import('../server/db'),fc=await import('../server/feishu/config'),auth=await import('../server/feishu/unified-store');
const {startOpeningObservation,tickOpeningObservations,pauseOpeningObservation}=await import('../server/personal-watch/opening-observation');
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
const day='2026-11-30';
const stocks=[{name:'合成甲',symbol:'sz000001'},{name:'合成乙',symbol:'sz000002'},{name:'合成丙',symbol:'sz000003'}];
const rules:OpeningRules={anchors:[stocks[0],stocks[1]],follower:stocks[2],anchorMode:'any',anchorPct:5,followerPct:2,endMinute:573,notifyOutcome:true};
function scenario(prices:number[][],opts={...rules}){
 fc.saveConnection({appId:'cli_test',appSecret:'synthetic-test-only',allowedUsers:['ou_1'],allowedChats:[],enabled:true,collectionMode:false});
 const s:Scope={app:'cli_test',tenant:'synthetic',sender:'ou_1',chat:'oc_dm',scene:'p2p',generation:fc.connection()!.generation,eventId:'x',messageId:'om_1',thread:''};
 writeFileSync(auth.profilePath,JSON.stringify({environment:'test',enabled:true,appId:s.app,tenantKey:s.tenant,ownerOpenId:s.sender,botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[d.id()]}));
 const draft=d.id(),sent:{uuid:string;text:string}[]=[];
 d.exec("INSERT INTO runs(id,mode,status,revision,created_at) VALUES(?,'material_strategy','succeeded',0,?)",draft,day);
 let time=new Date(day+'T09:00:00+08:00'),allowed=true;
 const io={clock:()=>time,source:()=>allowed,lookup:async (symbol:string)=>stocks.find(x=>x.symbol===symbol)??null,
  frame:async(stock:typeof stocks[number],date:string,end:number)=>{
   const values=prices[stocks.findIndex(x=>x.symbol===stock.symbol)];
   if(!values)throw Error('合成提供方缺一只股票的分时');
   return {at:time.toISOString(),prev:10,bars:values.slice(0,end-570).map((close,i)=>({end:571+i,close,lots:5}))};
  }};
 const simulate=async(iso:string,connected=true)=>{
  time=new Date(iso+'+08:00');await tickOpeningObservations(connected?async(chat,text,uuid)=>{
   assert.equal(chat,'oc_dm');sent.push({uuid,text});return {code:0,messageId:'synthetic'};
  }:null,io);
 };
 return {sent,simulate,start:()=>startOpeningObservation(s,draft,opts,day,true,io),stop:()=>pauseOpeningObservation(s,draft),
  revoke:()=>{allowed=false;},record:()=>d.one<{state:string;day:string;delivery:string;receipt:string}>(
   'SELECT state,day,delivery,receipt FROM opening_sessions WHERE watch IN (SELECT id FROM opening_observations WHERE draft=?)',draft)};
}
test('each explicitly requested terminal state sends one private report, unknown waits for completion',async()=>{
 const normal=[10,10,10];
 for(const [state,prices] of [
  ['no_anchor',[normal,normal,normal]],['no_follow',[[11,11,11],normal,normal]],
  ['out_of_order',[normal,normal,[11,11,11]]],['unknown',[]],['linked',[[11,11,11],normal,[10,11,11]]]
 ] as [string,number[][]][]){
  const sim=scenario(prices);await sim.start();
  await sim.simulate(day+'T09:34:10');
  if(state==='unknown'){assert.equal(sim.sent.length,0);await sim.simulate(day+'T09:35:10');}
  await sim.simulate(day+'T09:35:12');
  assert.equal(sim.record()?.state,state);assert.equal(sim.record()?.delivery,'已送达平台');
  assert.equal(sim.sent.length,1);assert.equal(sim.sent[0].uuid,sim.record()?.receipt);
  assert.ok(sim.sent[0].text.includes(day));assert.match(sim.sent[0].text,/观察至 09:33/);assert.match(sim.sent[0].text,/跟随股 合成丙/);
  assert.doesNotMatch(sim.sent[0].text,/买入|卖出|清仓/);sim.stop();
 }
});
test('known-unsent result survives expiry and is a dated retrospective; missing entire session yields unknown',async()=>{
 const sim=scenario([[10,10,10],[10,10,10],[10,10,10]]);await sim.start();
 await sim.simulate(day+'T09:34:10',false);
 const uuid=sim.record()?.receipt;assert.ok(uuid);assert.equal(sim.sent.length,0);
 await sim.simulate('2026-12-01T12:30:00',false);
 await sim.simulate('2026-12-01T12:31:00');
 await sim.simulate('2026-12-01T12:32:00');
 assert.equal(sim.sent.length,1);assert.equal(sim.sent[0].uuid,uuid);assert.match(sim.sent[0].text,/补发/);
 const missed=scenario([]);await missed.start();await missed.simulate('2026-12-01T10:00:00');
 assert.equal(missed.record()?.day,day);assert.equal(missed.record()?.state,'unknown');
 assert.equal(missed.sent.length,1);assert.match(missed.sent[0].text,/未留存足够/);
});
test('prior linked-only plans stay quiet on a negative result and revoked private sources block queued outcomes',async()=>{
 const values=[[10,10,10],[10,10,10],[10,10,10]];
 const old=scenario(values,{...rules,notifyOutcome:undefined});await old.start();await old.simulate(day+'T09:34:08');
 assert.equal(old.sent.length,0);old.stop();
 const revoked=scenario(values);await revoked.start();await revoked.simulate(day+'T09:34:08',false);
 revoked.revoke();await revoked.simulate('2026-12-01T10:00:00');assert.equal(revoked.sent.length,0);
});
