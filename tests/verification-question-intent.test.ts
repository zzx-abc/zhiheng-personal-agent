// Synthetic matching data. Both capture and recall must use the same intent boundary.
import test from 'node:test';
import assert from 'node:assert/strict';
import {hasOpenVerificationIntent,openInvestmentQuestion} from '../server/judgment-passages';
import {matchMaterialQuestion,type QuestionMaterial} from '../server/library/question-match';
const name='青砚样例厂';
const material:QuestionMaterial={id:'test-assets',title:'合成材料',createdAt:'2026-05-10T12:00:00Z',chunks:[{id:'c1',locator:'第 2 页',body:name+'在手订单同比下降12%。'}]};
function match(text:string){
 return matchMaterialQuestion([{id:'q1',text,createdAt:'2026-05-01T12:00:00Z',subjects:[name]}],material);
}
test('definition requests and completed observations cannot become an outstanding question in historical Web records',()=>{
 for(const text of [
  name+'的在手订单是什么意思？','什么是'+name+'的在手订单？',name+'的在手订单怎么定义？',
  '我观察到'+name+'在手订单下降。','我观察到'+name+'在手订单下降，我该怎么办？','我已经核实了'+name+'的在手订单下降。','我确认过'+name+'的在手订单是否增加。',
 ]){
  assert.equal(hasOpenVerificationIntent(text),false,text);
  assert.equal(openInvestmentQuestion(text),null,text);
  assert.equal(match(text),null,text);
 }
});
test('explicit verification, tracking and a factual question still match the cited original',()=>{
 for(const text of [
  '我想跟踪'+name+'的在手订单有没有增加？','我想核实'+name+'在手订单的变化。',name+'的在手订单有改善吗？',
  '我观察到'+name+'在手订单下降，接下来想继续核实在手订单有没有改善。',
 ]){
  assert.equal(hasOpenVerificationIntent(text),true,text);
  assert.equal(match(text)?.chunkId,'c1',text);
 }
});
