import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {Scope} from '../server/feishu/unified-store';
import {entryVerdict,rulesSchema,stableSignalId,type Frame,type Rules} from '../server/personal-watch/rules';

process.env.AGENT_DATA_DIR=mkdtempSync(path.join(tmpdir(),'zh-watch-signals-test-'));
process.env.AGENT_TEST_MODE='1';
const d=await import('../server/db');
await import('../server/notifications');
const fc=await import('../server/feishu/config'),u=await import('../server/feishu/unified-store');
const service=await import('../server/personal-watch/service'),versions=await import('../server/personal-watch/versions');
const s:Scope={app:'cli_sample',tenant:'sample',sender:'ou_synthetic',chat:'oc_private',scene:'p2p',thread:'',generation:1,eventId:'ev',messageId:'om_test'};
fc.saveConnection({appId:s.app,appSecret:'synthetic-only',enabled:true,allowedUsers:[s.sender],allowedChats:[],collectionMode:false});
writeFileSync(u.profilePath,JSON.stringify({environment:'test',enabled:true,appId:s.app,tenantKey:s.tenant,ownerOpenId:s.sender,botOpenId:'ou_bot',radarChatId:'oc_radar',taskIds:[d.id()]}));
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});

const rules:Rules={stock:{name:'合成甲',symbol:'sz000001'},peers:[{name:'合成乙',symbol:'sz000002'},{name:'合成丙',symbol:'sz000003'}],
 floor:10,zoneTop:10.4,repairLow:10.5,cap:11,stop:9,trimLow:12,trimHigh:13,target:14,timeLevel:11.5,percent:5,confirmFrom:875,confirmUntil:896};
function syntheticFrame(minute:number,at:string):Frame{
 const times=Array.from({length:minute-780+120},(_,i)=>i<120?571+i:781+i-120);
 const bars=times.map(end=>{
  const open=end<856?10.2:end<=870?10.5:10.7;
  return {end,open,close:open+0.05,low:open-0.04,high:open+0.1,lots:20,amount:open*2000};
 });
 return {bars,price:10.75,prev:10.5,low:10.16,at};
}

test('a confirmed version produces one evidenced, expiring signal across a process restart and never assumes a fill',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-13T06:45:15Z')});
 const watch=service.draft(s,'合成策略，只验证分钟账本。',rules);
 const noModel=async()=>assert.fail('commands only');
 await service.watchCommand(s,'启用 '+watch+' 至 2026-11-16 账户资金 100000',noModel);
 const v=versions.currentWatchVersion(watch)!;
 assert.deepEqual(v.rules,rules);
 let missing=true,touches=0;
 const inputs={
  clock:()=>new Date(),close:async()=>assert.fail(),
  frame:async(stock:Rules['stock'],_date:string,minute:number)=>{
   if(missing&&stock.symbol===rules.peers[1].symbol)throw Error('synthetic missing peer');
   return syntheticFrame(minute,new Date().toISOString());
  }
 };
 const send=async(_chat:string,text:string)=>{touches++;assert.match(text,/信号 S-/);assert.match(text,/14:46/);assert.ok(text.includes(v.id));return {code:0,messageId:'synthetic'};};
 await service.tickPersonalWatches(send,inputs);
 const gap=d.one<{state:string;reason:string}>('SELECT * FROM personal_watch_checks WHERE watch=?',watch)!;
 assert.equal(gap.state,'unknown');assert.match(gap.reason,/合成丙/);assert.equal(touches,0);
 missing=false;t.mock.timers.tick(25000);await service.tickPersonalWatches(send,inputs);
 const row=d.one<{id:string;version:string;valid_until:string;snapshot:string}>('SELECT * FROM personal_watch_signals WHERE watch=?',watch)!;
 assert.equal(row.version,v.id);assert.equal(row.id,stableSignalId(v.id,'2026-11-13','entry'));
 assert.equal(row.valid_until,'2026-11-13T06:46:00.000Z');assert.equal(touches,1);
 const snapshot=JSON.parse(row.snapshot);
 assert.deepEqual(snapshot.order,{side:'buy',limit:11,shares:400});
 assert.deepEqual(entryVerdict(v.rules,snapshot.frames.stock,snapshot.frames.peers,885).state,'entry');
 assert.equal(d.one<{buy_day:string|null}>('SELECT buy_day FROM personal_watches WHERE id=?',watch)!.buy_day,null);
 // Reopen the same SQLite file in a fresh process. Repeat a complete entry with the same plan.
 const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',`
  import {tickPersonalWatches} from './server/personal-watch/service.ts';
  const time=new Date('2026-11-13T06:46:10Z');
  const saved=JSON.parse(process.env.SYNTHETIC_FRAMES);
  let sends=0;await tickPersonalWatches(async()=>{sends++;return {code:0,messageId:'synthetic'};},
   {clock:()=>time,close:async()=>0,frame:async()=>({...saved,at:time.toISOString()})});
  if(sends!==0)throw Error('duplicate outbound call after restart');
 `],{env:{...process.env,SYNTHETIC_FRAMES:JSON.stringify(syntheticFrame(886,'2026-11-13T06:46:10Z'))},encoding:'utf8',timeout:15000});
 assert.equal(child.status,0,child.stderr);
 assert.equal(d.one<{n:number}>('SELECT COUNT(*) n FROM personal_watch_signals WHERE watch=?',watch)!.n,1);
 assert.equal(d.one<{n:number}>('SELECT COUNT(*) n FROM personal_watch_checks WHERE watch=?',watch)!.n,3);
 await service.watchCommand(s,'暂停 '+watch,noModel);
 await service.watchCommand(s,'启用 '+watch+' 至 2026-11-17',noModel);
 assert.notEqual(versions.currentWatchVersion(watch)!.id,v.id);
 assert.equal(versions.readWatchVersion(v.id)!.untilDay,'2026-11-16');
 await service.watchCommand(s,'删除策略 '+watch+' 确认',noModel);
 assert.equal(versions.readWatchVersion(v.id),null);
 assert.equal(d.one('SELECT id FROM personal_watch_signals WHERE watch=?',watch),undefined);
});

test('close call auction and rule-specific confirmation windows cannot generate entries',()=>{
 const f=syntheticFrame(885,'2026-11-13T14:45:00+08:00');
 assert.equal(entryVerdict({...rules,confirmFrom:886},f,[f,f],885).state,'waiting');
 assert.equal(entryVerdict({...rules,confirmUntil:884},f,[f,f],885).state,'waiting');
 assert.match(entryVerdict(rules,f,[f,f],897).reason,/非连续竞价/);
 assert.equal(rulesSchema.safeParse({...rules,confirmUntil:898}).success,false);
 assert.equal(rulesSchema.safeParse({...rules,confirmFrom:896,confirmUntil:875}).success,false);
});
