// Synthetic names, symbols and quote-layout samples. No market calls or messages.
import test from 'node:test';
import assert from 'node:assert/strict';
import {openingDecision,openingRules,type OpeningRules} from '../server/personal-watch/opening-rules';
import {parseOpeningFrame,type OpeningFrame} from '../server/personal-watch/opening-feed';

const stocks=[{name:'样例甲',symbol:'sh600001'},{name:'样例乙',symbol:'sz000002'},{name:'样例丙',symbol:'sz300003'}];
const rules:OpeningRules={anchors:[stocks[0],stocks[1]],follower:stocks[2],anchorMode:'any',anchorTrigger:'high_open_limit',followerPct:1,endMinute:573};
const day='2026-11-30',at=day+'T09:34:05+08:00';
function frame(close:number[],open=10.02,upperLimit:number|null=10.52):OpeningFrame{
 return {at,prev:10,open,upperLimit,bars:close.map((price,i)=>({end:571+i,close:price,lots:12}))};
}
function decide(anchor:OpeningFrame,other=frame([10.02,10.04,10.05]),follow=frame([10.02,10.12,10.22])){
 return openingDecision(rules,[anchor,other,follow],day,573);
}
test('upper-limit mode uses the actual opening gap and a completed traded minute at exactly the quoted upper limit',()=>{
 assert.equal(openingRules.safeParse(rules).success,true);
 assert.equal(openingRules.safeParse({...rules,anchorPct:10}).success,false);
 assert.equal(openingRules.safeParse({...rules,anchorTrigger:undefined}).success,false);
 assert.equal(openingRules.safeParse({...rules,anchorTrigger:undefined,anchorPct:3}).success,true);
 const linked=decide(frame([10.52,10.48,10.51]));
 assert.equal(linked.state,'linked');assert.equal(linked.anchorMinute,571);assert.equal(linked.followerMinute,572);
 const quiet=frame([10,10,10]);
 for(const open of [10,9.99]){
  assert.equal(decide(frame([10.52,10.52,10.52],open),quiet,quiet).state,'no_anchor');
 }
 assert.equal(decide(frame([10.51,10.51,10.51]),quiet,quiet).state,'no_anchor');
 assert.equal(decide(frame([10.02,10.52,10.52])).state,'out_of_order');
 assert.equal(decide(frame([10.02,10.52,10.52],10.02,null)).state,'unknown');
 const noOpen=frame([10.52,10.52,10.52]);delete noOpen.open;
 assert.equal(decide(noOpen).state,'unknown');
});
test('Tencent same-response fields produce the two prices; missing/invalid limits never fall back to a computed daily band',()=>{
 const stock=stocks[0],fields=Array<string>(60).fill('');
 const table:Record<number,string>={1:stock.name,2:stock.symbol.slice(2),3:'10.52',4:'10.00',5:'10.02',
  30:'20261130093405',32:'5.2',33:'10.52',34:'10.01',47:'10.52',48:'9.52'};
 for(const [i,value] of Object.entries(table))fields[Number(i)]=value;
 const raw={code:0,data:{[stock.symbol]:{data:{date:'20261130',data:['0930 10.02 20 20100','0931 10.52 22 22200','0932 10.48 26 26400','0933 10.51 28 28500']},qt:{[stock.symbol]:fields}}}};
 const read=()=>parseOpeningFrame(raw,stock,day,573,new Date(at));
 assert.equal(read().open,10.02);assert.equal(read().upperLimit,10.52);
 for(const value of ['','--','0','10.00','9.45','10.111','10.01']){
  fields[47]=value;assert.equal(read().upperLimit,null);
 }
 fields[47]='10.52';fields[48]='';assert.equal(read().upperLimit,null);
 fields[48]='9.52';fields[5]='';assert.equal(read().open,null);assert.equal(read().upperLimit,null);
});
