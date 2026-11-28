import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import type {Scope} from '../server/feishu/unified-store';
import type {Rules} from '../server/personal-watch/rules';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(tmpdir(),'paper-ledger-test-'));
process.env.AGENT_TEST_MODE='1';
const d=await import('../server/db');
await import('../server/notifications');
const fc=await import('../server/feishu/config'),u=await import('../server/feishu/unified-store');
const {draft}=await import('../server/personal-watch/service'),{freezeWatchVersion}=await import('../server/personal-watch/versions');
const {readPaperStatus,runVersionReplay,setPaperTracking,tickPaperTracking}=await import('../server/personal-watch/replay');
const s:Scope={app:'cli_testing',tenant:'sample',sender:'ou_sample',chat:'oc_dm',scene:'p2p',thread:'',generation:1,eventId:'in',messageId:'om_sample'};
fc.saveConnection({appId:s.app,appSecret:'synthetic-only',enabled:true,allowedUsers:[s.sender],allowedChats:[],collectionMode:false});
writeFileSync(u.profilePath,JSON.stringify({environment:'test',enabled:true,appId:s.app,tenantKey:s.tenant,ownerOpenId:s.sender,botOpenId:'ou_bot',radarChatId:'oc_radar',taskIds:[d.id()]}));
const rules:Rules={stock:{name:'样例甲',symbol:'sz000001'},peers:[{name:'样例乙',symbol:'sz000002'},{name:'样例丙',symbol:'sz000003'}],floor:10,zoneTop:10.5,repairLow:10.5,cap:11,stop:9,trimLow:12,trimHigh:13,target:14,timeLevel:11.5,percent:5};
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
const date='2026-11-25',at=(time:string)=>new Date(date+'T'+time+':00+08:00');
function setup(label:string){
 const p=draft(s,'合成留出样例 '+label,rules);
 d.exec("UPDATE personal_watches SET state='active' WHERE id=?",p);
 return freezeWatchVersion(p,rules,'2026-12-05',null,'activated');
}
function payload(request:string|URL|Request,end:number,missing:boolean){
 const url=new URL(String(request)),n=Number(url.searchParams.get('secid')?.split('.')[1]),stock=[rules.stock,...rules.peers][n-1];
 if(n===3&&missing)return new Response(null,{status:503});
 const rows:string[]=[];
 for(let i=0;i<240;i++){
  const minute=i<120?571+i:781+i-120;if(minute>end)break;
  const p=minute<855?10.3:minute<=870?10.55:10.7;
  const time=String(Math.floor(minute/60)).padStart(2,'0')+':'+String(minute%60).padStart(2,'0');
  rows.push([date+' '+time,p,p+.05,p+.1,p-.05,30,p*3000,0,0,(p+.05)-10].join(','));
 }
 return Response.json({data:{name:stock.name,code:stock.symbol.slice(2),klines:rows,preKPrice:10}});
}
test('冻结当日禁用、预留日同一版本持久化去重，已知交易与纸上账本隔离，原始分钟留存',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-24T18:00:00+08:00')});
 const v=setup('A');const calls=t.mock.method(globalThis,'fetch',async (arg:string)=>payload(arg,900,false));
 assert.equal(setPaperTracking(v.id,true).startsOn,date);
 await assert.rejects(runVersionReplay(v.id,'2026-11-24'),/留出日/);assert.equal(calls.mock.callCount(),0);
 t.mock.timers.setTime(+at('15:10'));
 const first=await runVersionReplay(v.id,date),second=await runVersionReplay(v.id,date);
 assert.equal(calls.mock.callCount(),3);assert.deepEqual(first,second);
 // A fresh Node process reopens SQLite after the result is durable. Any accidental
 // upstream request would fail here; the archived session must satisfy the replay.
 const script="globalThis.fetch=()=>{throw Error('unexpected source call')}; const {runVersionReplay}=await import('./server/personal-watch/replay.ts');const result=await runVersionReplay(process.argv[1],process.argv[2]);console.log(JSON.stringify(result.fills))";
 const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script,v.id,date],{encoding:'utf8',timeout:10000});
 assert.equal(child.status,0,child.stderr);assert.deepEqual(JSON.parse(child.stdout),first.fills);
 assert.equal(first.fills.length,1);assert.ok(first.fills[0].fee>=5);
 assert.equal(d.one<{n:number}>('SELECT count(*) n FROM paper_minutes WHERE version=?',v.id)?.n,3);
 assert.equal(d.one<{buy_day:string|null}>('SELECT buy_day FROM personal_watches WHERE id=?',v.watch)?.buy_day,null);
 assert.equal(readPaperStatus(v.id,at('12:00').toISOString()).fills.length,0);
 d.exec("UPDATE personal_watches SET state='paused' WHERE id=?",v.watch);assert.equal(readPaperStatus(v.id).enabled,false);
});
test('缺参照股的盘中观望被保存，事后补发的数据不能回写较早的成交',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-24T18:00:00+08:00')});
 const v=setup('B');let end=890,missing=true;
 t.mock.method(globalThis,'fetch',async(arg:string)=>payload(arg,end,missing));
 t.mock.timers.setTime(+at('14:50'));const first=await runVersionReplay(v.id,date);
 assert.equal(first.days[0].state,'观望');assert.equal(first.fills.length,0);
 missing=false;end=900;t.mock.timers.setTime(+at('15:05'));
 await assert.rejects(runVersionReplay(v.id,date),/改写早前/);
 assert.equal(readPaperStatus(v.id).fills.length,0);
 d.exec('DELETE FROM personal_watches WHERE id=?',v.watch);
 assert.equal(d.one<{n:number}>('SELECT count(*) n FROM paper_checkpoints WHERE version=?',v.id)?.n,0);
});

test('断网后后台按5/15/30分钟退避，每次检查只取三证券一次，收盘仍保留一次机会',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-24T18:00:00+08:00')});
 const v=setup('C');setPaperTracking(v.id,true);
 const calls=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:503}));
 async function atTime(hm:string){t.mock.timers.setTime(+at(hm));await tickPaperTracking();}
 await atTime('14:30');assert.equal(calls.mock.callCount(),3);
 await atTime('14:31');await atTime('14:34');assert.equal(calls.mock.callCount(),3);
 await atTime('14:35');assert.equal(calls.mock.callCount(),6);
 await atTime('14:49');assert.equal(calls.mock.callCount(),6);
 await atTime('14:50');assert.equal(calls.mock.callCount(),9);
 await atTime('15:00');assert.equal(calls.mock.callCount(),9);
 await atTime('15:01');assert.equal(calls.mock.callCount(),12);
 assert.match(readPaperStatus(v.id).error!,/下次最早/);assert.equal(readPaperStatus(v.id).fills.length,0);
 assert.equal(d.one<{n:number}>('SELECT count(*) n FROM paper_checkpoints WHERE version=?',v.id)?.n,0);
});
