// Labelled, isolated fixtures. The Web worker receives no real price or model data here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {RecordRow,Run} from '../server/db';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(tmpdir(),'zh-web-dilemma-'));
process.env.AGENT_TEST_MODE='1';
const db=await import('../server/db');
const {saveConfig}=await import('../server/config');
const {capture,enqueue}=await import('../server/store');
const {saveTags}=await import('../server/memory-learning');
const {processRun,claim}=await import('../server/engine');
const {resolveIntakeRoute,intakeSchema}=await import('../server/intake');
const {investmentDilemmaGuidance}=await import('../server/decision-guidance');
saveConfig('TEST-FIXTURE-NOT-A-REAL-KEY','kimi-k3',100000);
const answer={judgment:'隔离测试回执',reasons:[],uncertainties:[],next_step:'',evidence_sufficient:true};
const base=intakeSchema.parse({route:'chat',data_need:'none',review_required:false,understanding:'测试',first_help:'',focus:null,followup:null,pause_focus:false,reply:answer});
const priorText='测试：我关注 ALPHA 是为了验证订单兑现。';
const compare='要不要把 ALPHA 换成 BETA？帮我核对两只的涨跌。';
const instruments=[{name:'ALPHA',symbol:'sh600123',role:'subject'},{name:'BETA',symbol:'sz300123',role:'subject'}];
const plan={tool:'market_data',market:{instruments,observation:'quote',sessions:5},scope:'测试：两只标的同一次报价'};
function quote(symbol:string,name:string){
 const f=Array(50).fill('');Object.assign(f,{0:'51',1:name,2:symbol.slice(2),3:'10',4:'10',5:'10',6:'100',30:'20200103150000',33:'11',34:'9'});
 return 'v_'+symbol+'="'+f.join('~')+'";';
}
test('Web auto route actually checks an explicit comparison, retrieves the original reason and presents both to reviewers',async(t)=>{
 const prior=capture(priorText,null,'note');
 const row=db.one<RecordRow>('SELECT * FROM records WHERE id=?',prior)!;
 saveTags(row,[{kind:'entity',label:'ALPHA',quote:'ALPHA'}]);
 const runId=enqueue(capture(compare,null),'auto');
 const net=t.mock.method(globalThis,'fetch',async(url:unknown)=>{
  assert.equal(url,'https://qt.gtimg.cn/q=sh600123,sz300123');
  return new Response(instruments.map(i=>quote(i.symbol,i.name)).join('\n'));
 });
 let readHistory=false,reviewers=0;
 await processRun(claim()!,async(system,prompt)=>{
  if(system.includes('你先理解用户要完成的任务')){
   const context=JSON.parse(prompt.split('\n可接续')[0]);
   if(!context.contextBoundary.historyRequested)return base;
   assert.ok(context.history.some((r:RecordRow)=>r.id===prior));readHistory=true;
   return {...base,history_links:[{source_id:prior,relation:'basis',reason:'对照订单假设',current_quote:'ALPHA',target_quote:'验证订单兑现',task:1,entity:1,question:1,validity:1}]};
  }
  if(system.includes('你规划一项有边界'))return plan;
  assert.ok(system.includes(investmentDilemmaGuidance));
  if(!system.includes('唯一面对的 Leader')){
   assert.ok(prompt.includes('2020-01-03T15:00:00+08:00'));assert.ok(prompt.includes(prior));
   reviewers++;
  }
  return answer;
 });
 assert.equal(readHistory,true);assert.equal(reviewers,2);assert.equal(net.mock.callCount(),1);
 const result=db.one<Run>('SELECT * FROM runs WHERE id=?',runId)!;
 assert.ok(['succeeded','partial'].includes(result.status),result.error||'');assert.equal(result.mode,'check');
 assert.ok(db.one("SELECT id FROM evidence WHERE run_id=? AND level='market'",runId));
});
test('A current dilemma without named securities cannot dispatch a model-picked proxy',async(t)=>{
 const runId=enqueue(capture('测试：我想换仓，帮我查查两只的行情。',null),'auto');
 const net=t.mock.method(globalThis,'fetch',async()=>{throw Error('禁止实际调用')});
 await processRun(claim()!,async(system)=>system.includes('你先理解用户要完成的任务')?base:system.includes('你规划一项有边界')?plan:answer);
 assert.equal(net.mock.callCount(),0);
 const outcome=db.one<{detail:string}>("SELECT detail FROM events WHERE run_id=? AND type='research_finished'",runId);
 assert.equal(JSON.parse(outcome!.detail).status,'blocked');
 assert.equal(db.one('SELECT id FROM evidence WHERE run_id=?',runId),undefined);
});
test('a historical, dated or conditional dilemma cannot substitute a latest quote even if a planner tries',async(t)=>{
 const net=t.mock.method(globalThis,'fetch',async()=>{throw Error('禁止实际调用')});
 for(const text of [
  '上周我想换仓，帮我查一下当时 ALPHA 和 BETA 的涨跌。',
  '11月5日我想换仓，帮我核对 ALPHA 和 BETA 的涨跌。',
  '如果 ALPHA 跌我就想换成 BETA，帮我对比这两只的行情。',
  '上周我想换仓，帮我核对两只当时的涨跌。现在我还没作决定。',
 ]){
  assert.equal(resolveIntakeRoute(base,text).route,'chat',text);
  const id=enqueue(capture(text,null),'auto');
  await processRun(claim()!,async(system)=>system.includes('你先理解用户要完成的任务')?{...base,data_need:'market_data'}:system.includes('你规划一项有边界')?plan:answer);
  const row=db.one<{detail:string}>("SELECT detail FROM events WHERE run_id=? AND type='research_finished'",id);
  assert.equal(JSON.parse(row!.detail).status,'blocked',text);
  assert.equal(db.one('SELECT id FROM evidence WHERE run_id=?',id),undefined);
 }
 assert.equal(net.mock.callCount(),0);
 assert.equal(resolveIntakeRoute(base,'上周 ALPHA 是个例子。我现在想换到 BETA，帮我核对今天的行情。').route,'check');
});
test('Explicit no-price request takes precedence and independent questions keep their ordinary route',()=>{
 assert.equal(resolveIntakeRoute({...base,data_need:'market_data'},'我想换仓，只讨论逻辑，不用查行情。').route,'review');
 assert.equal(resolveIntakeRoute(base,'我想换仓，不用查公告，帮我核对两只的涨跌。').data_need,'market_data');
 assert.equal(resolveIntakeRoute(base,'帮我解释涨跌幅是什么意思。').route,'chat');
});
test.after(()=>{db.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
