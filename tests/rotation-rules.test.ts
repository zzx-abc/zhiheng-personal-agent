// Synthetic groups, stocks and minute prices. Nothing is sent or fetched.
import test from 'node:test';
import assert from 'node:assert/strict';
import {rotationDecision,rotationRules,type RotationRules} from '../server/personal-watch/rotation-rules';
import type {OpeningFrame} from '../server/personal-watch/opening-feed';

const day='2026-11-16';
const rules:RotationRules={
 day,
 primary:{name:'示例甲组',benchmark:{name:'上证指数',symbol:'sh000001'},
  stocks:[{name:'示例甲一',symbol:'sh600001'},{name:'示例甲二',symbol:'sh600002'}]},
 secondary:{name:'示例乙组',benchmark:{name:'深证成指',symbol:'sz399001'},
  stocks:[{name:'示例乙一',symbol:'sz000001'},{name:'示例乙二',symbol:'sz000002'}]}
};
const instruments=[rules.primary.benchmark,...rules.primary.stocks,rules.secondary.benchmark,...rules.secondary.stocks];
const [index,leader,peer,otherIndex,otherLeader,otherPeer]=instruments.map(s=>s.symbol);
const local=(minute:number)=>new Date(Date.parse(day+'T00:00:00+08:00')+minute*60000+10000);
function frames(end=574){
 return Object.fromEntries(instruments.map(s=>[s.symbol,{
  open:10,prev:9.8,at:local(end+1).toISOString(),bars:Array.from({length:end-570},(_,i)=>({end:571+i,lots:2,close:10}))
 }])) as Record<string,OpeningFrame>;
}
function set(f:Record<string,OpeningFrame>,s:string,...prices:number[]){
 const bars=f[s].bars.slice(-prices.length);
 for(let i=0;i<prices.length;i++)bars[i].close=prices[i];
}
const decide=(f:Record<string,OpeningFrame>,end=574)=>rotationDecision(rules,f,end,local(end+1));

test('schema checks session calendar, benchmark identity, distinct stocks and themes',()=>{
 assert.equal(rotationRules.safeParse(rules).success,true);
 for(const day of ['2026-11-15','2026-10-01','2026-11-31','9999-01-01']){
  assert.equal(rotationRules.safeParse({...rules,day}).success,false);
 }
 assert.equal(rotationRules.safeParse({...rules,secondary:{...rules.secondary,benchmark:rules.primary.benchmark}}).success,true);
 const badName={...rules.primary.benchmark,name:'错误指数'};
 assert.equal(rotationRules.safeParse({...rules,primary:{...rules.primary,benchmark:badName}}).success,false);
 assert.equal(rotationRules.safeParse({...rules,secondary:rules.primary}).success,false);
 assert.equal(rotationRules.safeParse({...rules,secondary:{...rules.secondary,stocks:[rules.primary.stocks[0],rules.secondary.stocks[1]]}}).success,false);
});

test('only simultaneous divergence confirms; prefer primary if both qualify; unrelated missing data cannot undo primary',()=>{
 const f=frames();
 set(f,index,9.9,9.8);set(f,otherIndex,9.9,9.8);set(f,leader,9.7,10,10.1);
 const verdict=decide(f);
 assert.equal(verdict.state,'primary');
 assert.match(verdict.reason,/09:33、09:34/);
 delete f[otherPeer];
 assert.deepEqual(decide(f),verdict);
 set(f,peer,9.8,10.01);
 assert.equal(decide(f).state,'waiting');
 set(f,peer,10,10);set(f,index,10,9.8);
 assert.equal(decide(f).state,'waiting');
 set(f,index,10.5,10.6);
 assert.equal(decide(f).state,'waiting');
});

test('switch requires primary weakness and evidenced benchmark retreat; secondary needs its own overlapping two minutes',()=>{
 const f=frames();
 set(f,leader,9.8,9.7);set(f,peer,9.9,9.7);set(f,otherIndex,9.8,9.9);
 assert.equal(decide(f).state,'waiting');
 set(f,index,9.8,9.7,10,10.01);
 assert.equal(decide(f).state,'secondary');
 f[index].bars[1].lots=0;
 assert.equal(decide(f).state,'waiting');
 f[index].bars[1].lots=15;
 set(f,otherLeader,9.9,10.2);
 assert.equal(decide(f).state,'waiting');
 set(f,otherLeader,10,10.2);delete f[otherIndex];
 assert.equal(decide(f).state,'unknown');
});

test('mixed dates, unfinished bars, stale or future observations, missing trades and gaps do not confirm',()=>{
 for(const change of [
  (f:OpeningFrame)=>{f.at=day+'T09:34:59+08:00';},
  (f:OpeningFrame)=>{f.at=day+'T09:35:59+08:00';},
  (f:OpeningFrame)=>{f.at='2026-11-13T09:35:00+08:00';},
  (f:OpeningFrame)=>{f.at='invalid';},
  (f:OpeningFrame)=>{f.open=null;},
  (f:OpeningFrame)=>{f.bars[2].lots=0;},
  (f:OpeningFrame)=>{f.bars[2].end=574;},
  (f:OpeningFrame)=>{f.bars.pop();},
  (f:OpeningFrame)=>{f.bars[0].close=NaN;}
 ]){
  const f=frames();set(f,index,9.7,9.8);change(f[leader]);
  assert.equal(decide(f).state,'unknown');
 }
 const f=frames();set(f,index,9.7,9.8);
 assert.equal(rotationDecision(rules,f,574,local(576)).state,'unknown');
 assert.equal(rotationDecision({...rules,day:'2026-11-17'},f,574,local(575)).state,'unknown');
 assert.equal(decide(frames(571),571).state,'waiting');
 assert.equal(decide(frames(600),600).state,'waiting');
 assert.equal(decide(frames(601),601).state,'unknown');
});

test('minute-end return to quoted upper limit is optional and requires a traded sequence and latest close',()=>{
 const f=frames();set(f,index,9.7,9.8);f[leader].upperLimit=11;
 set(f,leader,11,10.9,10.95,11);
 assert.match(decide(f).reason,/09:34 的分钟末价回到涨停价/);
 f[leader].bars[0].lots=0;
 assert.doesNotMatch(decide(f).reason,/涨停价/);
 f[leader].bars[0].lots=2;set(f,leader,11,10.9,11,10.95);
 assert.doesNotMatch(decide(f).reason,/涨停价/);
 f[leader].upperLimit=null;
 assert.equal(decide(f).state,'primary');
});
