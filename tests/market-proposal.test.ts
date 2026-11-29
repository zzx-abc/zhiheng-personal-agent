// Labelled synthetic securities, quotes, public passages, and model. No network or platform messages.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {MarketSummary} from '../server/market-data';
import type {Candidate} from '../server/personal-watch/proposal-sources';
import type {ModelCall} from '../server/model';
import type {ThemeReport,Theme} from '../server/observation/theme-types';
import {fixture} from './fixtures/radar-frame';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(tmpdir(),'zh-market-proposal-'));
process.env.AGENT_TEST_MODE='1';
await import('../server/notifications');
const d=await import('../server/db'),obs=await import('../server/observation/service'),fc=await import('../server/feishu/config');
const auth=await import('../server/feishu/unified-store'),pr=await import('../server/personal-watch/proposal');
const svc=await import('../server/personal-watch/service'),router=await import('../server/feishu/unified-router');
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
const stamp='2026-11-13T15:00:00+08:00';
const stock={symbol:'sz000001',name:'样例甲'},peers=[{symbol:'sz000002',name:'样例乙'},{symbol:'sz000003',name:'样例丙'}];
const universe=[stock,...peers];
const rules={stock,peers,floor:10,zoneTop:10.5,repairLow:10.5,cap:11,stop:9.8,trimLow:11.5,trimHigh:12,target:13,timeLevel:11.4,percent:3,confirmFrom:872,confirmUntil:890};
const choice={pick:{themeId:'demo',main:stock.symbol,peers:peers.map(s=>s.symbol)},gap:''};
const design={params:rules,reasons:['选股与参照','回落与修复','退出与失效','资金与时段'].map((label,i)=>({label,text:'合成案例：以观察区间设计待核对阈值。',sourceIds:i===0?['R','M1','Q1','Q2','Q3']:['Q1']})),gap:''};
const call:ModelCall=async system=>system.includes('你在设计')?choice:design;
const options={clock:()=>new Date('2026-11-14T10:10:00+08:00'),
 quotes:async(stocks:Candidate[])=>stocks.map(st=>({name:st.name,symbol:st.symbol,quote:{asOf:stamp,previousClose:10.4,price:10.55,high:10.7,low:10.1},history:{start:'2026-11-06',end:'2026-11-13',intervals:5,returnPercent:2}} as MarketSummary)),
 material:async(st:Candidate,i:number)=>({id:'M'+i,kind:'material' as const,symbol:st.symbol,title:'合成公开段落',asOf:stamp,text:'合成资料：提供同一主题的产品。',url:'https://example.com/test.pdf#page=2'})};
function run(){const key=d.id();d.exec("INSERT INTO runs(id,mode,status,revision,created_at) VALUES(?,'market_draft','running',0,?)",key,d.now());return key;}
function bindOwner(task:string){
 fc.saveConnection({appId:'cli_test',appSecret:'test-fixture-only',allowedUsers:['ou_1'],allowedChats:[],enabled:true,collectionMode:false});
 const s:import('../server/feishu/unified-store').Scope={app:'cli_test',tenant:'synthetic',sender:'ou_1',chat:'oc_dm',scene:'p2p',generation:fc.connection()!.generation,eventId:'x',messageId:'om_1',thread:''};
 writeFileSync(auth.profilePath,JSON.stringify({environment:'test',enabled:true,appId:s.app,tenantKey:s.tenant,ownerOpenId:s.sender,botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[task]}));
 return s;
}
function setup(){
 const task=obs.createObservation({}),s=bindOwner(task),frame=d.id(),source=d.id();
 d.exec("INSERT INTO runs(id,mode,status,revision,created_at,task_id) VALUES(?,'observation','succeeded',0,?,?)",source,stamp,task);
 d.exec("INSERT INTO observation_frames VALUES(?,?,?)",frame,stamp,JSON.stringify({synthetic:true}));
 const stocks=universe.map(st=>({...st,verifiedMember:true,historyDays:8,relative3:1.3,relative5:2.5,role:'core',segments:['样例'],sources:[{claim:'样例产品',url:'https://example.com/test.pdf'}]}));
 const detail=JSON.stringify({themeReport:{observedAt:stamp,themes:[{id:'demo',name:'合成主题',scope:'三只合成股份',stocks}]}});
 d.exec("INSERT INTO observation_checks(run_id,task_id,config_version,epoch,frame_id,detail,created_at) VALUES(?,?,1,1,?,?,?)",source,task,frame,detail,stamp);
 return {s,source};
}
test('one archival check → three scoped inputs → draft with traceable reasons; duplicates, invalidations and Feishu commands',async()=>{
 const {s,source}=setup(),key=run();
 const a=await pr.generateMarketDraft(s,key,call,options);
 assert.ok(a.watchId,a.text);
 const stored=pr.readMarketProposal(s,a.watchId)!;
 assert.deepEqual(stored.rules,rules);
 assert.equal(stored.sources.filter(x=>x.kind==='quote').length,3);
 assert.equal(stored.sources.find(x=>x.id==='M1')!.text,'合成资料：提供同一主题的产品。');
 assert.equal(d.one<{state:string}>('SELECT state FROM personal_watches WHERE id=?',a.watchId)?.state,'draft');
 assert.equal((await pr.generateMarketDraft(s,key,async()=>{throw Error('重复请求不应再调用模型')},options)).watchId,a.watchId);
 assert.equal(pr.readMarketProposal({...s,chat:'oc_other'},a.watchId),null);
 const msg=run();d.exec('INSERT INTO feishu_scopes VALUES(?,?,?,?,?,?,?,?,?,?)',msg,s.app,s.tenant,s.sender,s.chat,'p2p','',s.generation,msg,msg);
 const routed=await router.routeUnified(d.one<import('../server/db').Run>('SELECT * FROM runs WHERE id=?',msg)!,{type:'text',content:JSON.stringify({text:'草案依据 '+a.watchId})},call);
 assert.equal(routed?.marketProposal,a.watchId);assert.match(routed!.text,/test.pdf#page=2/);
 d.exec('DELETE FROM observation_checks WHERE run_id=?',source);
 assert.equal(pr.readMarketProposal(s,a.watchId),null);
 assert.doesNotMatch(await svc.watchCommand(s,'启用 '+a.watchId+' 至 2026-12-01',call)||'',/观察入场/);
});
test('missing peer, invented ticker, stale snapshot or unknown source cannot become a strategy',async()=>{
 const {s}=setup(),count=()=>Number(d.one<{n:number}>('SELECT COUNT(*) n FROM personal_watches')!.n),before=count();
 const missing={...options,quotes:async(stocks:Candidate[])=>(await options.quotes(stocks)).slice(0,2)};
 assert.match((await pr.generateMarketDraft(s,run(),call,missing)).text,/暂不提案.*样例丙/);
 assert.match((await pr.generateMarketDraft(s,run(),async()=>({...choice,pick:{...choice.pick,main:'sz000099'}}),options)).text,/成员核验/);
 assert.match((await pr.generateMarketDraft(s,run(),call,{...options,clock:()=>new Date('2026-12-18T14:58:00+08:00')})).text,/过期/);
 const bogus:ModelCall=async sys=>sys.includes('你在设计')?choice:{...design,reasons:design.reasons.map(r=>({...r,sourceIds:['invented']}))};
 assert.match((await pr.generateMarketDraft(s,run(),bogus,options)).text,/理由尚未/);
 assert.equal(count(),before);
});

test('an archived radar check can produce a market draft from its original membership evidence',async()=>{
 const {eligibleThemes}=await import('../server/personal-watch/proposal-sources');
 const {referenceCheck}=await import('../server/feishu/radar-checks');
 const frame=fixture();
 const task=obs.createObservation({observationMode:'theme_watch',themes:frame.themeConfigs!.map(({id,version})=>({id,version}))});
 const s=bindOwner(task);
 obs.setObservationStatus(task,'activate',frame.observedAt);
 const rid=obs.requestObservationCheck(task,frame.observedAt);
 d.exec("UPDATE runs SET status='running' WHERE id=?",rid);
 await obs.processObservation(d.one<import('../server/db').Run>('SELECT * FROM runs WHERE id=?',rid)!,async()=>frame,()=>new Date(frame.observedAt));
 const check=referenceCheck(s,rid);
 const detail=JSON.parse(check.detail) as {themeReport:ThemeReport};
 const current=eligibleThemes(check,options.clock()).pools;
 const pool=current.find(theme=>theme.id==='semiconductor-local')!;
 assert.equal(pool.stocks.length,8);
 const stocks=detail.themeReport.themes.flatMap(theme=>theme.stocks);
 assert.ok(stocks.every(stock=>typeof stock.verifiedMember==='boolean'));
 // The old writer archived the full frame but omitted this report field.
 for(const stock of stocks)delete stock.verifiedMember;
 const legacyDetail=JSON.stringify(detail);
 d.exec('UPDATE observation_checks SET detail=? WHERE run_id=?',legacyDetail,rid);
 const legacy={...check,detail:legacyDetail};
 assert.deepEqual(eligibleThemes(legacy,options.clock()).pools,current);
 const [main,...references]=pool.stocks;
 const selected={pick:{themeId:pool.id,main:main.symbol,peers:references.slice(0,2).map(stock=>stock.symbol)},gap:''};
 const result=await pr.generateMarketDraft(s,run(),async system=>system.includes('你在设计')?selected:design,options);
 assert.ok(result.watchId,result.text);
 const draft=pr.readMarketProposal(s,result.watchId)!;
 assert.equal(draft.checkRef,'R-'+check.number);
 assert.equal(draft.rules.stock.symbol,main.symbol);
 assert.equal(d.one<{detail:string}>('SELECT detail FROM observation_checks WHERE run_id=?',rid)?.detail,legacyDetail);

 const symbols=(payload:string,report=legacy.detail)=>eligibleThemes({...legacy,payload,detail:report},options.clock())
  .pools.flatMap(theme=>theme.stocks.map(stock=>stock.symbol));
 const changedFrame=(change:(archived:typeof frame,theme:Theme)=>void)=>{
  const archived=JSON.parse(check.payload) as typeof frame;
  change(archived,archived.themeConfigs!.find(theme=>theme.id===pool.id)!);
  return JSON.stringify(archived);
 };
 assert.deepEqual(symbols(changedFrame(archive=>{delete archive.themeConfigs;})),[]);
 assert.deepEqual(symbols(changedFrame(archive=>{archive.observedAt=stamp;})),[]);
 assert.ok(!symbols(changedFrame((_,theme)=>{theme.version++;})).includes(main.symbol));
 assert.ok(!symbols(changedFrame((_,theme)=>{theme.members.find(member=>member.symbol===main.symbol)!.verified=false;})).includes(main.symbol));
 assert.ok(!symbols(changedFrame((_,theme)=>{theme.members.find(member=>member.symbol===main.symbol)!.sources[0].url='https://example.com/unrelated.pdf';})).includes(main.symbol));
 const target=stocks.find(stock=>stock.symbol===main.symbol)!;
 target.verifiedMember=false;
 assert.ok(!symbols(legacy.payload,JSON.stringify(detail)).includes(main.symbol));
 delete target.verifiedMember;
 target.relative5=null;
 assert.ok(!symbols(legacy.payload,JSON.stringify(detail)).includes(main.symbol));
});

test('a personal hypothesis and an explicit amount can produce a draft without a radar check',async()=>{
 const {s,source}=setup();
 d.exec('DELETE FROM observation_checks WHERE run_id=?',source);
 const input={text:'我想看样例甲的回落修复，资金最多3%'};
 const limit={field:'percent',value:3,quote:'资金最多3%'};
 const personalDesign={...design,reasons:design.reasons.map((r,i)=>({...r,sourceIds:i?['Q1','P1']:['P1','Q1','Q2','Q3','M1']}))};
 const pools=()=>[{id:'demo',name:'合成主题',scope:'三只可比',stocks:universe.map(st=>({...st,relative3:null,relative5:null,role:'core',segments:['合成产品'],sources:[]}))}];
 const userOptions={...options,pools};
 let calls=0;
 const model:ModelCall=async(system,payload)=>{
  calls++;
  if(system.includes('你在依据本人原话')){
   assert.equal(JSON.parse(payload).P1,input.text);
   return {...choice,constraints:[limit]};
  }
  const {sources,constraints}=JSON.parse(payload);
  assert.equal(sources[0].text,input.text);
  assert.deepEqual(constraints,[limit]);assert.ok(sources.some((v:{id:string})=>v.id==='Q3'));
  return personalDesign;
 };
 const runId=run(),answer=await pr.generatePersonalDraft(s,runId,input,model,userOptions);
 assert.ok(answer.watchId,answer.text);
 const saved=pr.readMarketProposal(s,answer.watchId)!;
 assert.equal(saved.origin,'personal');assert.equal(saved.checkRef,'P1');
 assert.deepEqual(saved.constraints,[limit]);assert.deepEqual(saved.rules,rules);
 assert.equal(saved.sources[0].kind,'personal');assert.ok(saved.sources.every(src=>src.kind!=='radar'));
 assert.equal((await pr.generatePersonalDraft(s,runId,input,model,userOptions)).watchId,answer.watchId);
 assert.equal(calls,2);assert.equal(pr.readMarketProposal({...s,chat:'oc_other'},answer.watchId),null);
 const discard:ModelCall=async system=>system.includes('你在依据本人原话')?{...choice,constraints:[limit]}:
  {...personalDesign,params:{...rules,percent:6}};
 assert.match((await pr.generatePersonalDraft(s,run(),input,discard,userOptions)).text,/没有沿用本人原话/);
 const forgotten:ModelCall=async system=>system.includes('你在依据本人原话')?{...choice,constraints:[]}:personalDesign;
 const guarded=await pr.generatePersonalDraft(s,run(),input,forgotten,userOptions);
 assert.deepEqual(pr.readMarketProposal(s,guarded.watchId!)?.constraints,[limit]);
 const history=await pr.generatePersonalDraft(s,run(),{text:'上次首笔仓位最多2%，昨天跌了3%，今天我想看样例甲回落修复。'},forgotten,userOptions);
 assert.deepEqual(pr.readMarketProposal(s,history.watchId!)?.constraints,[]);
 const swapped:ModelCall=async()=>({pick:{...choice.pick,main:peers[0].symbol,peers:[stock.symbol,peers[1].symbol]},constraints:[],gap:''});
 assert.match((await pr.generatePersonalDraft(s,run(),{text:'主股样例甲，参照样例乙、样例丙'},swapped,userOptions)).text,/主股与本人明确指定/);
});

test('record correction and deletion invalidate personal proposals through reads, activation and weekly evidence',async()=>{
 const {s}=setup();
 const store=await import('../server/store'),weekly=await import('../server/personal-watch/weekly');
 const record=store.capture('样例甲回落观察，参照样例乙和样例丙。',null);
 const personalDesign={...design,reasons:design.reasons.map((r,i)=>({...r,sourceIds:i?['Q1','P1']:['P1','Q1','Q2','Q3']}))};
 const opts={...options,pools:()=>[{id:'demo',name:'合成组合',scope:'本人指定',stocks:universe.map(st=>({...st,relative3:null,relative5:null,role:'本人点名',segments:[],sources:[]}))}],material:async()=>null};
 const model:ModelCall=async system=>system.includes('你在依据本人原话')?{...choice,constraints:[]}:personalDesign;
 const sourceInput={recordId:record,text:'尾盘修复再观察。'};
 const a=await pr.generatePersonalDraft(s,run(),sourceInput,model,opts);
 assert.ok(a.watchId,a.text);
 const source=pr.readMarketProposal(s,a.watchId)!.sources[0];assert.equal(source.recordId,record);assert.match(source.text,/尾盘修复/);
 const memory=d.id();d.exec("INSERT INTO memories VALUES(?,NULL,'view','合成原话已撤回','withdrawn',?,?,?,?,NULL)",memory,record,'合成来源',d.now(),d.now());
 assert.equal(pr.readMarketProposal(s,a.watchId),null);
 assert.doesNotMatch(await svc.watchCommand(s,'启用 '+a.watchId+' 至 2026-12-01',model)||'',/观察入场/);
 assert.ok(weekly.weeklyStrategies(s,'2020-01-01','2027-01-01').every(row=>row.id!==a.watchId));
 d.exec('DELETE FROM memories WHERE id=?',memory);
 d.exec('DELETE FROM records WHERE id=?',record);
 const tombstone=JSON.parse(d.one<{body:string}>('SELECT body FROM personal_watch_proposals WHERE watch_id=?',a.watchId)!.body);
 assert.equal(tombstone.withdrawn,1);assert.equal(tombstone.sources,undefined);
});
