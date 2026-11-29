// Synthetic private chat, observations and transport. This suite never contacts a provider.
import assert from 'node:assert/strict';
import test,{after,beforeEach} from 'node:test';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import type {RotationRules} from '../server/personal-watch/rotation-rules';
import type {OpeningStock} from '../server/personal-watch/opening-rules';

process.env.AGENT_DATA_DIR=mkdtempSync(path.join(tmpdir(),'zh-rotation-watch-'));
process.env.AGENT_TEST_MODE='1';
await import('../server/notifications');
const db=await import('../server/db'),config=await import('../server/feishu/config'),auth=await import('../server/feishu/unified-store');
const library=await import('../server/library/service'),materials=await import('../server/personal-watch/material-drafts');
const {configureRotationWatch,listRotationWatches,pauseRotationWatch,tickRotationWatches}=await import('../server/personal-watch/rotation-watch');
after(()=>{db.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
beforeEach(()=>{db.exec('DELETE FROM rotation_watches');});

const day='2026-11-30';
const stocks=['合成甲','合成乙','合成丙','合成丁'].map((name,i)=>({symbol:'sz00000'+(i+1),name}));
const rules:RotationRules={day,
 primary:{name:'合成方向甲',benchmark:{symbol:'sh000001',name:'上证指数'},stocks:[stocks[0],stocks[1]]},
 secondary:{name:'合成方向乙',benchmark:{symbol:'sz399001',name:'深证成指'},stocks:[stocks[2],stocks[3]]}
};
config.saveConnection({appId:'cli_test',appSecret:'synthetic-only',allowedUsers:['ou_owner'],enabled:true,allowedChats:[],collectionMode:false});
writeFileSync(auth.profilePath,JSON.stringify({appId:'cli_test',environment:'test',enabled:true,tenantKey:'test',ownerOpenId:'ou_owner',botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[db.id()]}));
const binding=db.id(),msg=db.id(),generation=config.connection()!.generation;
db.exec("INSERT INTO runs(id,mode,status,revision,created_at) VALUES(?,'feishu_ingest','succeeded',0,?)",binding,day);
db.exec("INSERT INTO feishu_scopes VALUES(?,?,?,?,'oc_private','p2p','',?,?,?)",binding,'cli_test','test','ou_owner',generation,db.id(),msg);
db.exec("INSERT INTO feishu_inbox VALUES(?,?,?,'oc_private',NULL,'text',?,?,?,?)",db.id(),msg,'ou_owner','{}',binding,generation,day);
const scope=auth.scopeFor(binding)!;

function fixture(){
 const source=library.ingest({intent:'collect',text:'已标记的合成观察 '+db.id(),eventKey:db.id()}).entryIds[0];
 const draft=materials.queueMaterialDraft([source]);
 db.exec("UPDATE runs SET status='succeeded' WHERE id=?",draft);
 db.exec("UPDATE material_strategy_drafts SET body=? WHERE run_id=?",JSON.stringify({title:'合成材料草案'}),draft);
 let time=new Date(day+'T09:00:00+08:00'),unavailable=false,reads=0;
 const sent:{uuid:string;text:string}[]=[];
 const io={clock:()=>time,source:()=>!!materials.readMaterialDraft(scope,draft)?.body,verify:async()=>{},
  frame:async(stock:OpeningStock,_day:string,end:number)=>{
   reads++;
   if(unavailable)throw Error('合成行情缺失');
   return {at:time.toISOString(),prev:10,open:10,bars:Array.from({length:end-570},(_,i)=>{
    // First direction holds its open for two minutes, all four later alternate.
    const slot=571+i,idx=stocks.findIndex(x=>x.symbol===stock.symbol);
    const holds=idx<2?slot<=572||slot>=577:slot>=573;
    return {end:slot,close:idx>=0&&holds?10.4:9.8,lots:2};
   })};
  }};
 const send=async(chat:string,text:string,uuid:string)=>{
  assert.equal(chat,scope.chat);sent.push({uuid,text});return {code:0,messageId:'synthetic'};
 };
 return {draft,source,io,sent,send,reads:()=>reads,unavailable:(value=true)=>{unavailable=value;},
  setTime:(t:string)=>{time=new Date(t+'+08:00');},
  start:()=>configureRotationWatch(scope,draft,rules,true,io),view:()=>listRotationWatches(scope,draft)[0],
  tick:async(t:string,connected=true)=>{time=new Date(t+'+08:00');await tickRotationWatches(connected?send:null,io);}
 };
}

test('authorization, verified identities and a future known session gate idempotent activation',async()=>{
 const f=fixture();
 await assert.rejects(configureRotationWatch({...scope,scene:'group',chat:'oc_group'},f.draft,rules,true,f.io));
 await assert.rejects(configureRotationWatch(scope,f.draft,rules,false,f.io));
 await assert.rejects(configureRotationWatch(scope,f.draft,rules,true,{...f.io,verify:async()=>{throw Error('合成身份不符');}}));
 await assert.rejects(configureRotationWatch(scope,f.draft,{...rules,day:'2026-11-29'},true,f.io));
 assert.equal(listRotationWatches(scope).length,0);
 const id=await f.start();assert.equal(await f.start(),id);
 assert.equal(listRotationWatches(scope)[0].draft,f.draft);
 f.setTime(day+'T09:32:10');
 assert.equal(await f.start(),id);
 pauseRotationWatch(scope,f.draft,id);
 await assert.rejects(f.start(),/尚未开盘/);
 await f.tick(day+'T10:05:10');assert.equal(f.sent.length,0);
});

test('direction changes and returns are bounded and durable; summary recalls earlier checks',async()=>{
 const f=fixture();await f.start();
 await Promise.all([f.tick(day+'T09:33:12'),f.tick(day+'T09:33:12')]);
 assert.equal(f.reads(),6);assert.equal(f.sent.length,1);assert.match(f.sent[0].text,/相对承接 · 合成方向甲/);
 await f.tick(day+'T09:35:10');await f.tick(day+'T09:36:10');await f.tick(day+'T09:39:10');
 await f.tick(day+'T10:01:10');await f.tick('2026-12-01T10:03:00');
 assert.equal(f.sent.length,3);assert.equal(new Set(f.sent.map(i=>i.uuid)).size,3);
 assert.match(f.sent[1].text,/相对承接 · 合成方向乙/);assert.match(f.sent[2].text,/10:00 方向观察小结/);
 assert.match(f.sent[2].text,/09:32 合成方向甲，09:34 合成方向乙/);
 assert.equal(f.view().state,'finished');assert.deepEqual(f.view().recent.map(x=>x.kind),['summary','secondary','primary']);
 assert.ok(f.view().recent.every(x=>x.delivery==='已送达平台'));
 assert.equal(db.one<{count:number}>('SELECT count(*) AS count FROM rotation_reports WHERE json_valid(evidence) AND json_extract(evidence,\'$.frames.sh000001.open\')=10')?.count,3);
});

test('disconnected live trigger expires, offline summary survives restart and is explicitly retrospective',async()=>{
 const f=fixture();await f.start();await f.tick(day+'T09:33:10',false);
 await f.tick(day+'T09:34:10');assert.equal(f.sent.length,0);
 assert.equal(f.view().recent[0].delivery,'已过提醒时点');
 await f.tick(day+'T10:01:10',false);
 await f.tick('2026-12-01T09:55:00');await f.tick('2026-12-01T09:56:00');
 assert.equal(f.sent.length,1);assert.match(f.sent[0].text,/小结（补发）/);
 assert.match(f.sent[0].text,/2026-11-30/);
});

test('no quotes or missed window yields one dated unknown summary without later market reads',async()=>{
 const f=fixture();await f.start();f.unavailable();
 await f.tick(day+'T09:35:10');assert.equal(f.sent.length,0);
 await f.tick(day+'T10:01:11');assert.equal(f.view().recent.length,0);
 await f.tick(day+'T10:01:31');assert.equal(f.view().recent[0].state,'unknown');assert.equal(f.sent.length,1);
 const missed=fixture();await missed.start();
 await missed.tick('2026-12-01T09:39:10');await missed.tick('2026-12-01T09:40:10');
 assert.equal(missed.reads(),0);assert.equal(missed.sent.length,1);
 assert.match(missed.sent[0].text,/没有留存/);
});

test('deleted or corrected sources remove private derived evidence and block pending delivery',async()=>{
 const f=fixture();await f.start();await f.tick(day+'T10:01:10',false);
 assert.equal(f.view().recent.length,1);
 db.exec('UPDATE library_entries SET version=version+1 WHERE id=?',f.source);
 assert.equal(f.view(),undefined);
 assert.equal(db.one<{n:number}>('SELECT count(*) AS n FROM rotation_reports')?.n,0);
 await f.tick(day+'T10:02:10');assert.equal(f.sent.length,0);
});

test('ambiguous Feishu attempt remains visible and is never repeated',async()=>{
 const f=fixture();await f.start();f.setTime(day+'T10:01:10');let sends=0;
 await tickRotationWatches(async()=>{sends++;throw Error('synthetic disconnect');},f.io);
 await tickRotationWatches(f.send,f.io);
 assert.equal(sends,1);assert.equal(f.sent.length,0);assert.equal(f.view().recent[0].delivery,'送达未知');
});

test('temporary feed lag permits one fresh same-minute retry, including the terminal minute',async()=>{
 const f=fixture();await f.start();f.unavailable();await f.tick(day+'T10:01:08');
 assert.equal(f.reads(),6);assert.equal(f.view().state,'active');assert.equal(f.sent.length,0);
 f.unavailable(false);await f.tick(day+'T10:01:22');assert.equal(f.reads(),6);
 await Promise.all([f.tick(day+'T10:01:36'),f.tick(day+'T10:01:36')]);
 await f.tick(day+'T10:01:48');
 assert.equal(f.reads(),12);assert.equal(f.view().state,'finished');assert.equal(f.sent.length,1);
 assert.equal(f.view().recent[0].state,'primary');assert.match(f.sent[0].text,/09:31–10:00/);
});
