// Seed / execute only inside functional-smoke's disposable database. No live services.
import path from 'node:path';
import {realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import type {MarketSummary} from '../server/market-data';
const target=realpathSync(process.env.AGENT_DATA_DIR||'.');
if(process.env.AGENT_TEST_MODE!=='1'||path.dirname(target)!==realpathSync(tmpdir())||!/^zhiheng-ui-test-/.test(path.basename(target)))
 throw Error('此样例只用于浏览器验收临时目录');
globalThis.fetch=async()=>{throw Error('合成策略不使用网络。');};
const db=await import('../server/db'),obs=await import('../server/observation/service');
await import('../server/notifications');
const fc=await import('../server/feishu/config'),auth=await import('../server/feishu/unified-store');
const receiver=await import('../server/feishu/receiver'),engine=await import('../server/engine');
const workspace=await import('../server/personal-watch/workspace'),proposal=await import('../server/personal-watch/proposal');
const {localParts,tradingDay,previousSessions}=await import('../server/observation/calendar');
const date=localParts(new Date()).date,session=previousSessions(date,1)[0];
if(!session)throw Error('当前交易日历未覆盖浏览器验收日期。');
const stamp=session+'T15:00:00+08:00',clock=()=>new Date(session+'T15:05:00+08:00');
const stocks=['甲','乙','丙'].map((n,i)=>({symbol:'sz00000'+(i+1),name:'合成样例'+n}));
const app='cli_strategyui',owner='ou_strategy_ui',tenant='synthetic_ui';
const syntheticIdea='合成测试记录：我想观察合成样例甲回落后的尾盘修复，以合成样例乙和合成样例丙作参照。';
const levels={floor:10,zoneTop:10.4,repairLow:10.5,cap:11,stop:9.7,trimLow:12,trimHigh:13,target:14,timeLevel:11.4,percent:5,confirmFrom:885,confirmUntil:896};
const pick={themeId:'fixture',main:stocks[0].symbol,peers:stocks.slice(1).map(x=>x.symbol)};
function design(personal:boolean){
 return {gap:'',params:levels,reasons:['选股与参照','回落与修复','退出与失效','资金与时段'].map((label,i)=>({
  label,text:'合成设计：用同主题参照核对主股回落后的修复。',sourceIds:i?(personal?['Q1','P1']:['Q1']):[personal?'P1':'R','M1','Q1','Q2','Q3']
 }))};
}
const sources:NonNullable<Parameters<typeof proposal.generateMarketDraft>[3]>={
  clock,quotes:async candidates=>candidates.map(c=>({...c,quote:{asOf:stamp,previousClose:10.3,price:10.55,high:10.7,low:10.1},
   history:{start:previousSessions(session,5)[0],end:session,intervals:5,returnPercent:2}} as unknown as MarketSummary)),
  material:async(c,i)=>({id:'M'+i,kind:'material',symbol:c.symbol,title:c.name+'合成说明 · PDF 第 2 页',asOf:stamp,text:'合成资料原句：样例部件用于同一条产线。',url:'https://example.com/synthetic.pdf#page=2'})
};
if(process.argv.includes('--prepare')){
 const task=obs.createObservation({}),frame=db.id(),source=db.id();
 fc.saveConnection({appId:app,appSecret:'synthetic-test-only',allowedUsers:[owner],allowedChats:[],enabled:true,collectionMode:false});
 writeFileSync(auth.profilePath,JSON.stringify({environment:'test',enabled:true,appId:app,tenantKey:tenant,ownerOpenId:owner,botOpenId:'ou_sample_bot',radarChatId:'oc_sample_group',taskIds:[task]}));
 receiver.receiveMessage({app_id:app,tenant_key:tenant,event_id:db.id(),sender:{sender_type:'user',sender_id:{open_id:owner}},
  message:{message_id:'om_'+db.id(),chat_id:'oc_sample_dm',chat_type:'p2p',message_type:'text',content:JSON.stringify({text:'我的策略'})}});
 const {capture}=await import('../server/store');capture(syntheticIdea,null);
 const members=stocks.map(s=>({...s,verifiedMember:true,historyDays:10,role:'core',segments:['合成部件'],relative3:1,relative5:2,sources:[{claim:'合成部件公开说明',url:'https://example.com/synthetic.pdf'}]}));
 db.exec("INSERT INTO runs(id,mode,status,revision,created_at,task_id) VALUES(?,'observation','succeeded',0,?,?)",source,stamp,task);
 db.exec('INSERT INTO observation_frames VALUES(?,?,?)',frame,stamp,JSON.stringify({synthetic:true}));
 db.exec('INSERT INTO observation_checks(run_id,task_id,config_version,epoch,frame_id,detail,created_at) VALUES(?,?,1,1,?,?,?)',source,task,frame,JSON.stringify({themeReport:{observedAt:stamp,themes:[{id:'fixture',name:'合成主题',scope:'浏览器验收',stocks:members}]}}),stamp);
}else if(process.argv.includes('--process')){
 const run=engine.claim(['market_draft']);
 if(!run)throw Error('界面没有创建市场草案任务');
 await workspace.processMarketDraft(run,(s,id)=>proposal.generateMarketDraft(s,id,async system=>system.includes('你在设计')?{gap:'',pick}:design(false),sources));
 const done=workspace.strategyWorkspace().job;
 if(done?.status!=='succeeded'||!done.watch)throw Error(done?.summary||'未生成合成草案。');
 let until=date;
 for(let i=0;tradingDay(until)!==true&&i<20;i++)until=new Date(Date.parse(until+'T00:00:00Z')+86400000).toISOString().slice(0,10);
 if(tradingDay(until)!==true)throw Error('当前交易日历不能提供有效入场截止日。');
 console.log(JSON.stringify({watch:done.watch,until}));
}else if(process.argv.includes('--idea-gap')||process.argv.includes('--idea-process')){
 const {processPersonalDraft,personalDraftStatus}=await import('../server/personal-draft-jobs');
 const run=engine.claim(['personal_draft']);
 if(!run)throw Error('个人想法未排入独立的生成任务。');
 await processPersonalDraft(run,(scope,id,input)=>proposal.generatePersonalDraft(scope,id,input,async system=>{
  if(process.argv.includes('--idea-gap'))return {pick:null,constraints:[],gap:'请补充要观察的具体证券。'};
  return system.startsWith('你在依据本人原话设计')?{gap:'',pick,constraints:[]}:design(true);
 },{...sources,pools:()=>[{id:'fixture',name:'合成主题',scope:'浏览器验收',stocks:stocks.map(st=>({...st,
  role:'core',segments:['合成部件'],relative3:1,relative5:2,sources:[{type:'company',checkedAt:session,publishedAt:null,title:'样例业务',claim:'合成部件公开说明',url:'https://example.com/synthetic.pdf'}]}))}]}));
 const done=personalDraftStatus(workspace.webStrategyScope()!.scope);
 if(process.argv.includes('--idea-gap')?!done||done.watch||done.status!=='partial':!done?.watch)throw Error(done?.error||done?.summary||'个人草案验收失败。');
 console.log(JSON.stringify({watch:done?.watch}));
}else throw Error('请指定合成验收步骤。');
db.db.close();
