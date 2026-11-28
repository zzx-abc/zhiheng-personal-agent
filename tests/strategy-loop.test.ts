// Cross-module acceptance. People, securities, model replies, market feed and broker rows are synthetic.
// Real HTTP handlers, Feishu ingress, queue claim, strategy evaluator, storage and weekly read paths.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {NextRequest} from 'next/server';
import type {ModelCall} from '../server/model';
import type {MarketSummary} from '../server/market-data';
import type {Minute,Rules} from '../server/personal-watch/rules';

process.env.AGENT_DATA_DIR=mkdtempSync(path.join(tmpdir(),'zh-strategy-loop-'));
process.env.AGENT_TEST_MODE='1';
const db=await import('../server/db');
await import('../server/notifications');
const receiver=await import('../server/feishu/receiver'),auth=await import('../server/feishu/unified-store'),fc=await import('../server/feishu/config');
const obs=await import('../server/observation/service'),worker=await import('../server/engine'),ws=await import('../server/personal-watch/workspace');
const api=await import('../app/api/personal-strategy/route'),proposal=await import('../server/personal-watch/proposal'),watch=await import('../server/personal-watch/service');
after(()=>{db.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});

const url='http://127.0.0.1:3210/api/personal-strategy';
async function get(query=''){
 const res=await api.GET(new NextRequest(url+query,{headers:{host:'127.0.0.1:3210'}}));
 assert.equal(res.status,200);return res.json();
}
async function post(body:Record<string,unknown>){
 const res=await api.POST(new NextRequest(url,{method:'POST',headers:{host:'127.0.0.1:3210','content-type':'application/json'},body:JSON.stringify(body)}));
 const result=await res.json();assert.ok(res.ok,result.error);return result;
}
function week(start:string,end:string){
 const key=db.id();db.exec("INSERT INTO weekly_reviews(id,period_start,period_end,trigger,created_at) VALUES(?,?,?,'manual',?)",key,start,end,db.now());return '?week='+key;
}
const stocks=['甲','乙','丙'].map((suffix,i)=>({name:'合成'+suffix,symbol:'sz00000'+(i+1)}));
const reference='2026-11-13T15:00:00+08:00',sourceText='合成公开原句：产品用于同一产业环节。';
const labels=['选股与参照','回落与修复','退出与失效','资金与时段'];
const params={floor:10,zoneTop:10.4,repairLow:10.5,cap:11,stop:9.7,trimLow:12,trimHigh:13,target:14,timeLevel:11.4,percent:5,confirmFrom:885,confirmUntil:896};
const fixtureModel:ModelCall=async(system)=>system.includes('你在设计')?{gap:'',pick:{themeId:'fixture',main:stocks[0].symbol,peers:stocks.slice(1).map(s=>s.symbol)}}:
 {gap:'',params,reasons:labels.map((label,i)=>({label,text:'合成待验证设计：先对照同题材参与情况，再检验主股的回落与修复。',sourceIds:i===0?['R','Q1','Q2','Q3','M1']:['Q1']}))};
function bars(end:number):Minute[]{
 return Array.from({length:120+end-780},(_,i)=>{
  const minute=i<120?571+i:781+i-120,open=minute<=855?10.2:minute<=870?10.5:10.7;
  return {end:minute,open,close:open+.05,high:open+.1,low:open-.04,lots:20,amount:open*2000};
 });
}
test('one market draft flows through the normal Web, private minute worker, paper book and time-bounded weekly evidence',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-14T02:10:00Z')});
 const task=obs.createObservation({});
 const profile={environment:'test',enabled:true,appId:'cli_loop',tenantKey:'synthetic',ownerOpenId:'ou_owner',botOpenId:'ou_bot',radarChatId:'oc_radar',taskIds:[task]};
 fc.saveConnection({appId:profile.appId,appSecret:'fixture-only',allowedUsers:[profile.ownerOpenId],allowedChats:[],enabled:true,collectionMode:false});
 writeFileSync(auth.profilePath,JSON.stringify(profile));
 receiver.receiveMessage({app_id:profile.appId,tenant_key:profile.tenantKey,event_id:db.id(),sender:{sender_type:'user',sender_id:{open_id:profile.ownerOpenId}},
  message:{message_id:'om_synthetic',chat_id:'oc_dm',chat_type:'p2p',message_type:'text',content:JSON.stringify({text:'我的策略'})}});
 assert.equal((await get()).ready,true);
 // The historical provider returns a session, including rows after the check time.
 // The application must enforce its own visible-minute cutoff.
 t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0])=>{
  const url=new URL(String(input));
  assert.equal(url.hostname,'push2his.eastmoney.com');
  const stock=stocks.find(x=>url.searchParams.get('secid')==='0.'+x.symbol.slice(2))!;
  const date=url.searchParams.get('end')==='20261116'?'2026-11-16':'2026-11-17';
  assert.equal(url.searchParams.get('end'),date.replaceAll('-',''));
  const offset=date==='2026-11-16'?0:2;
  const prev=10.5+offset;
  const timestamp=(end:number)=>date+' '+String(Math.floor(end/60)).padStart(2,'0')+':'+String(end%60).padStart(2,'0');
  const klines=bars(900).map(b=>[timestamp(b.end),b.open+offset,b.close+offset,b.high+offset,b.low+offset,b.lots,b.amount+offset*b.lots*100,0,0,b.close+offset-prev].join(','));
  return Response.json({data:{code:stock.symbol.slice(2),name:stock.name,preKPrice:prev,klines}});
 });
 let modelCalls=0;
 const generate:typeof proposal.generateMarketDraft=(s,key)=>proposal.generateMarketDraft(s,key,async(...args)=>{modelCalls++;return fixtureModel(...args);},{
  quotes:async candidates=>candidates.map(c=>({...c,quote:{asOf:reference,previousClose:10.3,price:10.55,high:10.7,low:10.1},
   history:{start:'2026-11-06',end:'2026-11-13',intervals:5,returnPercent:2}} as unknown as MarketSummary)),
  material:async(c,i)=>({kind:'material',symbol:c.symbol,title:'合成研报第 2 页',text:sourceText,asOf:reference,id:'M'+i,url:'https://example.com/fixture.pdf#page=2'})
 });
 async function submit(){
  const first=await post({action:'generate'}),repeat=await post({action:'generate'});
  assert.equal(first.runId,repeat.runId);
  const run=worker.claim(['market_draft'])!;assert.equal(run.id,first.runId);
  await ws.processMarketDraft(run,generate);
  return (await get()).job;
 }
 const abstained=await submit();
 assert.equal(abstained.status,'partial');assert.match(abstained.summary,/暂不提案/);assert.equal(modelCalls,0);
 const source=db.id(),frame=db.id();
 db.exec("INSERT INTO runs(id,mode,status,revision,created_at,task_id) VALUES(?,'observation','succeeded',0,?,?)",source,reference,task);
 db.exec('INSERT INTO observation_frames VALUES(?,?,?)',frame,reference,JSON.stringify({synthetic:true}));
 const members=stocks.map(s=>({...s,verifiedMember:true,historyDays:8,relative3:1.2,relative5:2.0,role:'core',segments:['合成产业'],sources:[{claim:'合成产品',url:'https://example.com/fixture.pdf'}]}));
 db.exec('INSERT INTO observation_checks(run_id,task_id,config_version,epoch,frame_id,detail,created_at) VALUES(?,?,1,1,?,?,?)',
  source,task,frame,JSON.stringify({themeReport:{observedAt:reference,themes:[{id:'fixture',name:'合成主题',scope:'三个合成标的',stocks:members}]}}),reference);
 const created=await submit();assert.equal(created.status,'succeeded',created.summary);assert.equal(modelCalls,2);
 const detail=()=>get('?watch='+created.watch);
 const draft=await detail();assert.equal(draft.state,'draft');assert.equal(draft.versions.length,0);assert.equal(draft.proposal.sources.find((x:{id:string})=>x.id==='M1').text,sourceText);
 await post({action:'activate',id:created.watch,date:'2026-11-20'});
 const active=await detail(),version=active.versions[0].id;assert.equal(active.state,'active');
 await post({action:'paper',id:version,enabled:true});
 const start='2026-11-15T16:00:00.000Z',end='2026-11-22T16:00:00.000Z';
 const priorWeek=week('2026-11-08T16:00:00.000Z',start),currentWeek=week(start,end);
 const advance=(at:string)=>t.mock.timers.tick(Date.parse(at)-Date.now());
 advance('2026-11-16T06:45:05Z');
 let missingPeer=true,sends=0;
 const send=async(chat:string,text:string)=>{assert.equal(chat,'oc_dm');assert.ok(text.includes(version));sends++;return {code:0,messageId:'om_sample_signal'};};
 const inputs={clock:()=>new Date(),close:async()=>0,frame:async(stock:Rules['stock'],_day:string,minute:number)=>{
  if(missingPeer&&stock.name==='合成丙')throw Error('合成参照股缺失');
  return {at:db.now(),price:10.75,low:10.16,prev:10.5,bars:bars(minute)};
 }};
 await watch.tickPersonalWatches(send,inputs);
 const gap=(await get(currentWeek)).items[0];assert.match(gap.latest,/合成丙/);assert.equal(gap.signals.length,0);assert.equal(sends,0);
 missingPeer=false;advance('2026-11-16T06:45:40Z');
 await watch.tickPersonalWatches(send,inputs);await watch.tickPersonalWatches(send,inputs);
 advance('2026-11-16T06:46:05Z');await watch.tickPersonalWatches(send,inputs);
 const signal=(await detail()).signals[0];assert.equal(signal.version,version);assert.equal(sends,1);
 const sim=await post({action:'replay',id:version,date:'2026-11-16'});
 assert.equal(sim.fills[0]?.signalId,signal.id);assert.ok(sim.fills[0].fee>0);
 const table='证券代码\t成交类别\t成交日期\t成交时间\t成交均价\t成交数量\t成交编号\n000001\t买入\t20261116\t14:45:45\t10.76\t100\tSYNTHETIC_DEAL';
 const receipt={action:'sim_receipt',id:created.watch,signal:signal.id,simulationConfirmed:true,table};
 await post(receipt);assert.match((await post(receipt)).message,/无需重复/);
 const latest=(await get(currentWeek)).items[0];
 assert.equal(latest.signals.length,1);assert.equal(latest.simulated.length,1);assert.equal(latest.broker.length,1);
 assert.equal(latest.registered.length,0);assert.equal((await detail()).state,'active');
 const origin=(await get('?watch='+latest.id)).proposal;
 assert.equal(origin.sources.find((x:{id:string})=>x.id==='M1').text,sourceText);
 assert.equal(latest.sources.find((x:{id:string})=>x.id==='M1').url,origin.sources.find((x:{id:string})=>x.id==='M1').url);
 const then=(await get(priorWeek)).items[0];assert.equal(then.signals.length,0);assert.equal(then.simulated.length,0);assert.equal(then.broker.length,0);
 // A Tuesday simulated sale can be learned only when its replay is actually executed.
 // Import a second broker receipt for last Monday on the following Monday as well.
 advance('2026-11-23T02:15:00Z');
 await post({action:'replay',id:version,date:'2026-11-16'}); // complete the previously partial session
 const lateReplay=await post({action:'replay',id:version,date:'2026-11-17'});
 assert.ok(lateReplay.fills.some((f:{side:string})=>f.side==='sell'));
 await post({...receipt,table:table.replace('SYNTHETIC_DEAL','SYNTHETIC_LATE')});
 const frozen=(await get(currentWeek)).items[0];
 assert.equal(frozen.broker.length,1);assert.equal(frozen.simulated.length,1);
 const following=(await get(week(end,'2026-11-29T16:00:00.000Z'))).items[0];
 assert.equal(following.broker.length,1);assert.equal(following.broker[0].filled_at.slice(0,10),'2026-11-16');
 assert.deepEqual(following.simulated.map((f:{side:string})=>f.side),['sell']);
 assert.equal(following.simulated[0].at.slice(0,10),'2026-11-17');
 assert.equal(following.signals.length,0);assert.equal(following.registered.length,0);

});
