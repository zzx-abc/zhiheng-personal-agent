// Synthetic quotations, issuer directory, scope and delivery. Never contacts a market provider or Feishu.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openingDecision,type OpeningRules} from '../server/personal-watch/opening-rules';
import type {Frame} from '../server/personal-watch/rules';
import type {Scope} from '../server/feishu/unified-store';
process.env.AGENT_TEST_MODE='1';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(tmpdir(),'zh-opening-observation-'));
await import('../server/notifications');
const {db,exec,one,id}=await import('../server/db'),fc=await import('../server/feishu/config');
const auth=await import('../server/feishu/unified-store');
const service=await import('../server/personal-watch/opening-observation');
after(()=>{db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});

const stocks=[{name:'合成甲',symbol:'sz000001'},{name:'合成乙',symbol:'sz000002'},{name:'合成丙',symbol:'sz000003'}];
const rules:OpeningRules={anchors:[stocks[0],stocks[1]],follower:stocks[2],anchorMode:'any',anchorPct:2,followerPct:1,endMinute:573};
const day='2026-11-30';
function makeFrame(closes:number[]):Frame{
 const minute=30+closes.length;
 return {at:day+'T09:'+minute+':08+08:00',low:10,price:closes.at(-1)!,prev:10,bars:closes.map((close,i)=>({end:571+i,open:10,low:10,high:close,close,lots:20,amount:20000}))};
}
test('opening evaluator measures first eligible minute, the strict order and both same-minute anchors',()=>{
 const a=makeFrame([10.2,10,10.3]),b=makeFrame([10,10.2,10.3]),follow=makeFrame([10,10.1,10.1]);
 const result=(fs:Frame[],r=rules)=>openingDecision(r,fs,day,573);
 assert.deepEqual([result([a,b,follow]).anchorMinute,result([a,b,follow]).followerMinute],[571,572]);
 assert.equal(result([a,b,follow]).state,'linked');
 assert.equal(result([a,b,follow],{...rules,anchorMode:'all'}).state,'out_of_order');
 assert.equal(result([a,b,makeFrame([10.1,10,10.2])]).state,'out_of_order');
 assert.equal(result([a,b,makeFrame([10,10,10])]).state,'no_follow');
 assert.equal(result([b,b,makeFrame([10,10,10])],{...rules,anchorPct:5}).state,'no_anchor');
 assert.equal(result([a,follow]).state,'unknown');
 assert.equal(result([a,b,makeFrame([10])]).state,'unknown');
 const missingTrade=makeFrame([10,10.2,10.1]);missingTrade.bars[1].lots=0;
 assert.equal(result([a,b,missingTrade]).state,'unknown');
});
test('confirmed opening observation requires matching objects; checks while closed UI and delivers once after reconnection',async()=>{
 fc.saveConnection({appId:'cli_test',appSecret:'synthetic-test-only',allowedUsers:['ou_1'],allowedChats:[],enabled:true,collectionMode:false});
 const s:Scope={app:'cli_test',tenant:'synthetic',sender:'ou_1',chat:'oc_dm',scene:'p2p',generation:fc.connection()!.generation,eventId:'x',messageId:'om_1',thread:''};
 writeFileSync(auth.profilePath,JSON.stringify({environment:'test',enabled:true,appId:s.app,tenantKey:s.tenant,ownerOpenId:s.sender,botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[id()]}));
 const draft=id();
 exec("INSERT INTO runs(id,mode,status,revision,created_at) VALUES(?,'material_strategy','succeeded',0,?)",draft,day);
 let time=new Date('2026-11-29T10:20:05+08:00'),source=true;
 const io={source:()=>source,lookup:async(symbol:string)=>stocks.find(x=>x.symbol===symbol)??null,clock:()=>time,
  frame:async(stock:typeof stocks[number],date:string,end:number)=>({...makeFrame((stock.symbol===stocks[0].symbol?[10.2,10.3,10.3]:stock.symbol===stocks[1].symbol?[10,10,10]:[10,10.1,10.2]).slice(0,end-570)),at:time.toISOString()})};
 await assert.rejects(()=>service.startOpeningObservation(s,draft,rules,day,false,io));
 await assert.rejects(()=>service.startOpeningObservation(s,draft,{...rules,follower:{...rules.follower,name:'合成丁'}},day,true,io));
 source=false;await assert.rejects(()=>service.startOpeningObservation(s,draft,rules,day,true,io));source=true;
 const watch=await service.startOpeningObservation(s,draft,rules,day,true,io);
 assert.equal(await service.startOpeningObservation(s,draft,rules,day,true,io),watch);
 let sent=0;const send=async(chat:string,text:string)=>{
  assert.equal(chat,'oc_dm');assert.match(text,/09:31.*09:32/);sent++;return {code:0,messageId:'synthetic'};
 };
 const status=()=>one<{state:string;delivery:string|null;evidence:string}>('SELECT state,delivery,evidence FROM opening_sessions WHERE watch=?',watch);
 time=new Date(day+'T09:32:10+08:00');await service.tickOpeningObservations(send,io);
 assert.equal(status()?.state,'waiting');
 time=new Date(day+'T09:33:10+08:00');await service.tickOpeningObservations(null,io);
 assert.equal(status()?.state,'linked');assert.equal(sent,0);
 assert.equal(JSON.parse(status()!.evidence).securities.length,3);
 await service.tickOpeningObservations(send,io);await service.tickOpeningObservations(send,io);
 assert.equal(sent,1);assert.equal(status()?.delivery,'已送达平台');
 service.pauseOpeningObservation(s,draft);
 assert.equal(one<{state:string}>('SELECT state FROM opening_observations WHERE id=?',watch)?.state,'paused');
});
test('Tencent opening snapshots bind the security and date and exclude the unfinished minute and the opening accumulation',async()=>{
 const {parseOpeningFrame}=await import('../server/personal-watch/opening-feed');
 const stock=stocks[0],fields=Array<string>(40).fill('');fields[1]=stock.name;fields[2]=stock.symbol.slice(2);fields[3]='10.1';fields[4]='10';fields[30]='20261130093305';fields[32]='1.0';
 const s={date:'20261130',data:['0930 10 100 100000','0931 10.2 150 150000','0932 10.1 160 160000','0933 11 170 170000']};
 const raw={code:0,data:{[stock.symbol]:{data:s,qt:{[stock.symbol]:fields}}}};
 const time=new Date(day+'T09:33:09+08:00');
 assert.deepEqual(parseOpeningFrame(raw,stock,day,572,time).bars,[{end:571,close:10.2,lots:50},{end:572,close:10.1,lots:10}]);
 assert.throws(()=>parseOpeningFrame(raw,stock,day,573,time));
 assert.throws(()=>parseOpeningFrame(raw,{...stock,name:'合成丁'},day,572,time));
 assert.throws(()=>parseOpeningFrame(raw,stock,'2026-11-27',572,time));
 s.data.splice(1,1);assert.throws(()=>parseOpeningFrame(raw,stock,day,572,time));
});
