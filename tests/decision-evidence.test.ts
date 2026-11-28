// Synthetic on-device materials and quotes; no Feishu, market or model network traffic.
import test,{after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {Scope} from '../server/feishu/unified-store';
import type {MarketRequest} from '../server/market-data';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(os.tmpdir(),'zhiheng-decision-evidence-'));
process.env.AGENT_TEST_MODE='1';
const d=await import('../server/db');
await import('../server/notifications');
const config=await import('../server/feishu/config');
const {profilePath}=await import('../server/feishu/unified-store');
const {decisionEvidence}=await import('../server/feishu/decision-evidence');
const profile={appId:'cli_test',tenantKey:'fixture',ownerOpenId:'ou_owner',botOpenId:'ou_bot',radarChatId:'oc_radar',taskIds:[d.id()],environment:'test',enabled:true};
let scope:Scope;
beforeEach(()=>{
 config.saveConnection({appId:profile.appId,appSecret:'synthetic-fixture-only',allowedUsers:['ou_owner'],allowedChats:[],enabled:true,collectionMode:false});
 writeFileSync(profilePath,JSON.stringify(profile));
 scope={app:profile.appId,tenant:'fixture',sender:'ou_owner',chat:'oc_dm',scene:'p2p',thread:'t',generation:config.connection()!.generation,eventId:'ev',messageId:'m'};
});
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
const clock=()=>new Date('2026-11-13T14:45:50+08:00');
type Instruments=MarketRequest['instruments'];
const quotes=async(stocks:Instruments)=>stocks.map((s,i)=>({...s,price:10+i,changePercent:i===0?-1:2,asOf:'2026-11-13T14:45:35+08:00'}));
const compare='我现在想换仓，从江丰电子换到鼎龙股份，因为它涨得更快。';
test('cold-start obtains only the named ticker identifiers, quotes are timed and comparable',async()=>{
 let requested:Instruments=[];
 const result=await decisionEvidence(compare,scope,{clock,quotes:async input=>{requested=input;return quotes(input);}});
 assert.deepEqual(requested.map(i=>i.name).sort(),['江丰电子','鼎龙股份'].sort());
 assert.ok(requested.every(i=>JSON.stringify(Object.keys(i).sort())===JSON.stringify(['name','role','symbol'])));
 assert.match(result.facts.join('\n'),/近同时点/);
 assert.match(result.sourceLine,/腾讯行情.*14:45:35/);
 assert.deepEqual(result.entries,[]);
});
test('no provider call for unrelated, historical, hypothetical, unspecific and opt-out input',async()=>{
 for(const text of ['江丰电子今天的合同是什么意思','我昨天想换到江丰电子，复盘一下','我昨天想换到江丰电子，今天复盘','我明天要不要换到江丰电子','如果江丰电子涨我就想换','我要不要换？','我现在想换到江丰电子，不用查行情']){
  const out=await decisionEvidence(text,scope,{quotes:async()=>{assert.fail('unexpected lookup')}});
  assert.deepEqual(out,{facts:[],entries:[],sourceLine:''});
 }
});
test('a current comparison can span clauses after past experience, future plans, or a hypothetical example',async()=>{
 const current='今天江丰电子没怎么动，鼎龙股份却在拉，我有点想换，能核实吗？';
 for(const prefix of ['我原来买江丰电子是等订单。','我上次在华大九天亏过，','如果华大九天明天涨，我会重新考虑。','明天再研究华大九天的财报。','朋友说“我想换到华大九天”。']){
  let calls=0;
  const out=await decisionEvidence(prefix+current,scope,{clock,quotes:async items=>{
   calls++;
   assert.deepEqual(items.map(x=>x.name).sort(),['江丰电子','鼎龙股份'].sort());
   return quotes(items);
  }});
  assert.equal(calls,1,prefix);assert.match(out.facts.join(''),/近同时点/);
 }
});
test('conditional, retrospective, quoted and explicitly offline versions of the same dilemma do not request quotes',async()=>{
 const scenarios=[
  '如果今天江丰电子没怎么动，鼎龙股份却在拉，我有点想换，能核实吗？',
  '假设明天江丰电子没动，鼎龙股份却在拉，我要不要换？',
  '我上次亏过，昨天江丰电子没怎么动，鼎龙股份却在拉，我有点想换，今天复盘。',
  '今天江丰电子没怎么动，鼎龙股份却在拉，我有点想换。我只想复盘。',
  '我原来买江丰电子是等订单。今天江丰电子没动，鼎龙股份在拉，我有点想换，但不想联网。',
  '记录朋友这句话：“今天江丰电子没动，鼎龙股份在拉，我有点想换”。',
  '今天江丰电子没动，鼎龙股份在拉，我并不想换。'
 ];
 let calls=0;
 for(const text of scenarios){
  const out=await decisionEvidence(text,scope,{quotes:async items=>{calls++;return quotes(items);}});
  assert.deepEqual(out,{facts:[],entries:[],sourceLine:''},text);
 }
 assert.equal(calls,0);
});
test('quotes only the owner’s choice, excluding other people’s holdings and expressly excluded tickers',async()=>{
 for(const text of [
  '我想换到鼎龙股份。江丰电子是我朋友的持仓，别算它。',
  '我现在想换仓，对比鼎龙股份的行情，别比较江丰电子。',
  '我现在想换仓，江丰电子是同事持有的，鼎龙股份是我想比较的。',
  '我想换仓，江丰电子和鼎龙股份都提到了，这次只看鼎龙股份。'
 ]){
  let requests=0;const out=await decisionEvidence(text,scope,{clock,quotes:async items=>{
   requests++;assert.deepEqual(items.map(i=>i.name),['鼎龙股份'],text);return quotes(items);
  }});
  assert.equal(requests,1,text);assert.match(out.sourceLine,/鼎龙股份/,text);assert.doesNotMatch(out.sourceLine,/江丰电子/,text);
 }
});
test('stale, mismatched and out-of-session quotes cannot support a current comparison',async()=>{
 const stale=await decisionEvidence(compare,scope,{clock,quotes:async items=>(await quotes(items)).map((q,i)=>i?{...q,asOf:'2026-11-12T14:45:35+08:00'}:q)});
 assert.match(stale.facts.join(''),/历史快照/);assert.match(stale.facts.join(''),/不能据此比较/);
 const skew=await decisionEvidence(compare,scope,{clock,quotes:async items=>(await quotes(items)).map((q,i)=>i?{...q,asOf:'2026-11-13T14:44:23+08:00'}:q)});
 assert.match(skew.facts.join(''),/不能据此比较/);
 const closed=await decisionEvidence(compare,scope,{clock:()=>new Date('2026-11-14T14:45:50+08:00'),quotes});
 assert.ok(!closed.facts.some(f=>f.startsWith('盘中快照')));assert.match(closed.facts.join(''),/不能据此比较/);
 const missing=await decisionEvidence(compare,scope,{clock,quotes:async items=>(await quotes(items)).map(q=>({...q,name:'另一家公司'}))});
 assert.match(missing.sourceLine,/未取得有效报价/);
});
test('only source text tying the named issuer to the relevant metric is cited; corrections invalidate it',async()=>{
 const asset=d.id(),id=d.id(),at=d.now();
 d.exec("INSERT INTO library_assets(id,hash,mime,bytes,path,created_at) VALUES(?,?,'application/pdf',12,'synthetic',?)",asset,asset,at);
 d.exec("INSERT INTO library_entries(id,title,kind,retention,version,asset_id,created_at,updated_at) VALUES(?,'合成行业材料','report','library',2,?,?,?)",id,asset,at,at);
 const submission=d.id();
 d.exec("INSERT INTO library_ingestions(id,channel,event_key,sender,conversation,instruction,created_at) VALUES(?,'web',?,'local','local','隔离测试',?)",submission,submission,at);
 d.exec('INSERT INTO library_submissions VALUES(?,?)',submission,id);
 d.exec('INSERT INTO library_chunks VALUES(?,?,?,?,?)',d.id(),asset,1,'合成第2页','江丰电子正开拓渠道，鼎龙股份订单增长八成。江丰电子的客户乙方订单增加三成。江丰电子订单增长50%？江丰电子订单暂无数字，另一家公司营收增加20%。江丰电子预计今年订单增长12%。');
 const text='我现在想换掉江丰电子，最近订单变了吗？';
 const res=await decisionEvidence(text,scope,{clock,quotes});
 assert.deepEqual(res.entries,[{id,version:2}]);
 assert.match(res.facts.join(''),/材料作者的预测.*江丰电子预计今年订单增长12%/);
 assert.match(res.sourceLine,/合成行业材料.*第2页/);assert.doesNotMatch(res.facts.join(''),/八成|三成/);
 const wrong=await decisionEvidence('我现在想换掉江丰电子，最近营收变了吗？',scope,{clock,quotes});
 assert.deepEqual(wrong.entries,[]);
 d.exec("INSERT INTO library_annotations(id,entry_id,version,kind,body,created_at) VALUES(?,?,2,'correction','合成纠正',?)",d.id(),id,at);
 const corrected=await decisionEvidence(text,scope,{clock,quotes});
 assert.deepEqual(corrected.entries,[]);assert.match(corrected.facts.join(''),/待核实/);
});
test('group, changed owner and in-flight revocation cannot disclose private material',async()=>{
 await assert.rejects(decisionEvidence(compare,{...scope,scene:'group',chat:'oc_radar'},{quotes}),/权限/);
 await assert.rejects(decisionEvidence(compare,{...scope,sender:'ou_other'},{quotes}),/权限/);
 await assert.rejects(decisionEvidence(compare,scope,{quotes:async stocks=>{writeFileSync(profilePath,JSON.stringify({...profile,enabled:false}));return quotes(stocks);}}),/权限/);
});
