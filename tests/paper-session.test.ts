import test from 'node:test';
import assert from 'node:assert/strict';
import {entryVerdict,stableSignalId,type Rules} from '../server/personal-watch/rules';
import type {MinuteSession} from '../server/personal-watch/feed';
import {emptyBook,replaySession,timeAt} from '../server/personal-watch/replay-engine';

// Synthetic, unrelated to any personal strategy or live quote.
const date='2026-11-25';
const r:Rules={stock:{name:'样例甲',symbol:'sh600000'},peers:[{name:'样例乙',symbol:'sz000001'},{name:'样例丙',symbol:'sz000002'}],floor:10,zoneTop:10.5,repairLow:10.5,cap:11,stop:9,trimLow:12,trimHigh:13,target:14,timeLevel:11.5,percent:5};
const v={id:'V-test',rules:r,untilDay:'2026-12-10'};
function bars(symbol:string,end=900):MinuteSession{
 const bars=Array.from({length:240},(_,i)=>{
  const minute=i<120?571+i:781+i-120,price=minute<855?10.3:minute<=870?10.55:10.7;
  return {end:minute,open:price,close:price+.05,high:price+.1,low:price-.05,lots:30,amount:price*3000};
 }).filter(b=>b.end<=end);
 return {symbol,date,bars,prev:10,source:'synthetic'};
}
const sessions=(end=900)=>[r.stock,...r.peers].map(s=>bars(s.symbol,end));
test('同版本以分钟可见前缀判断、编号一致、次分钟含成本的模拟成交独立记账',()=>{
 const series=sessions(),d=replaySession(v,date,series);
 assert.deepEqual(replaySession(v,date,sessions()),d);
 assert.equal(d.signals.length,1);assert.equal(d.fills.length,1);
 const sig=d.signals[0],fill=d.fills[0],min=Number(sig.at.slice(11,13))*60+Number(sig.at.slice(14,16));
 assert.equal(sig.id,stableSignalId(v.id,date,'entry'));
 const f=sessions(min).map(s=>({bars:s.bars,at:timeAt(date,min),prev:s.prev,low:Math.min(...s.bars.map(b=>b.low)),price:s.bars.at(-1)!.close}));
 assert.equal(entryVerdict(r,f[0],f.slice(1),min).state,'entry');
 assert.deepEqual(replaySession(v,date,sessions(min-1)).signals,[]);
 assert.equal(replaySession(v,date,sessions(min)).fills.length,0);
 assert.equal(fill.at,timeAt(date,min+1));
 assert.ok(fill.fee>=5&&fill.price<=r.cap&&fill.price>series[0].bars.find(b=>b.end===min+1)!.open);
 assert.equal(d.book.cash,Number((100000-fill.price*fill.shares-fill.fee).toFixed(2)));assert.equal(d.book.shares,fill.shares);
});
test('缺参照股保持观望，信号在集合竞价前过期，下一分钟超限不成交',()=>{
 const missing=replaySession(v,date,sessions().slice(0,2));
 assert.equal(missing.signals.length,0);assert.equal(missing.state,'观望');
 const cut=replaySession({...v,rules:{...r,confirmFrom:896}},date,sessions());
 assert.equal(cut.signals.length,1);assert.equal(cut.fills.length,0);assert.match(cut.reason,/连续竞价/);
 const inputs=sessions(),first=replaySession(v,date,inputs).signals[0],n=Number(first.at.slice(11,13))*60+Number(first.at.slice(14,16));
 const next=inputs[0].bars.find(b=>b.end===n+1)!;Object.assign(next,{open:12,high:12.1,low:11.9,close:12});
 assert.equal(replaySession(v,date,inputs).fills.length,0);
});
test('当日持仓不能卖、次日仅按新分钟触发与模拟减仓，真实持仓没有参与',()=>{
 const book={...emptyBook(),shares:400,buyDay:date,basis:10,cash:90000},rows=sessions();
 for(const b of rows[0].bars)Object.assign(b,{open:12.2,close:12.21,high:12.4,low:12});
 assert.equal(replaySession(v,date,rows,book).fills.length,0);
 const next='2026-11-26';const d=replaySession(v,next,rows.map(s=>({...s,date:next})),book);
 assert.equal(d.fills.length,1);assert.equal(d.fills[0].shares,200);assert.equal(d.fills[0].side,'sell');assert.equal(d.book.shares,200);
});
