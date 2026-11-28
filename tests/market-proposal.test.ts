// Labelled synthetic securities, quotes, public passages, and model. No network or platform messages.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {MarketSummary} from '../server/market-data';
import type {Candidate} from '../server/personal-watch/proposal-sources';
import type {ModelCall} from '../server/model';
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
function setup(){
 const task=obs.createObservation({}),frame=d.id(),source=d.id();
 fc.saveConnection({appId:'cli_test',appSecret:'test-fixture-only',allowedUsers:['ou_1'],allowedChats:[],enabled:true,collectionMode:false});
 const s:import('../server/feishu/unified-store').Scope={app:'cli_test',tenant:'synthetic',sender:'ou_1',chat:'oc_dm',scene:'p2p',generation:fc.connection()!.generation,eventId:'x',messageId:'om_1',thread:''};
 writeFileSync(auth.profilePath,JSON.stringify({environment:'test',enabled:true,appId:s.app,tenantKey:s.tenant,ownerOpenId:s.sender,botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[task]}));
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
