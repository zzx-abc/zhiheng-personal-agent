// Entirely synthetic owner questions and issuer material. No network or model calls.
import test from 'node:test'
import assert from 'node:assert/strict'
import {matchMaterialQuestion, questionFinding, type PriorQuestion, type QuestionMaterial} from '../server/library/question-match'

const subject = '青砚样例厂'
const prior: PriorQuestion = {
  id:'synthetic-question', text:'我想核实青砚样例厂的新签订单有没有改善。', subjects:[subject],
  createdAt:'2026-04-03T03:00:00Z',
}
function material(body: string): QuestionMaterial {
  return {id:'synthetic-report',title:'虚构公司合成资料',createdAt:'2026-11-20T03:00:00Z',chunks:[{id:'chunk-5',locator:'PDF 第5页',body}]}
}
const match = (body: string, question = prior) => matchMaterialQuestion([question],material(body))

test('reported negative movement retains the exact source, locator, question and distinct dates',()=>{
  const quote='2026年第三季度，青砚样例厂新签订单同比下降12.5%。'
  const result=match('说明页。'+quote+'本文仅用于测试。')
  assert.deepEqual(result,{questionId:prior.id,question:prior.text,questionDate:prior.createdAt,
    entryId:'synthetic-report',title:'虚构公司合成资料',materialDate:'2026-11-20T03:00:00Z',subject,
    metric:'订单',kind:'reported',chunkId:'chunk-5',locator:'PDF 第5页',quote})
  assert.equal(match('青砚样例厂新签订单未见改善。')?.kind,'reported')
})
test('goals and analyst forecasts remain prospective, even when a short citation omits the qualifier',()=>{
  const input=material('机构预计，2026年青砚样例厂新签订单同比增长12%。')
  input.claims=[{kind:'claim',origin:'author',citations:[{chunkId:'chunk-5',quote:'青砚样例厂新签订单同比增长12%'}]}]
  const forecast=matchMaterialQuestion([prior],input)
  assert.equal(forecast?.kind,'prospective')
  assert.match(forecast?.quote||'',/^机构预计/)
  assert.equal(match('青砚样例厂预计新签订单将增长12%。')?.kind,'prospective')
  assert.equal(match('青砚样例厂计划新签订单达800万元。')?.kind,'prospective')
  const wrapped='机构盈利预测：\n青砚样例厂新签订单同比增长12%。'
  assert.equal(match(wrapped)?.kind,'prospective')
  assert.equal(match(wrapped)?.quote,wrapped)
  assert.equal(matchMaterialQuestion([prior],{...material('青砚样例厂新签订单增长12%。'),title:'合成的年度业绩预测'})?.kind,'prospective')
  assert.equal(match('青砚样例厂预计新签订单将增长12%。',{...prior,text:'我只看实际披露，青砚样例厂的新签订单有改善吗？'}),null)
})
test('unrelated issuers, metrics, subtypes, attributed views and hypothetical values do not produce a link',()=>{
  for(const body of [
    '朱砂样例厂新签订单同比增长19%。','青砚样例厂股价同比上涨30%。','青砚样例厂营业收入同比增长20%。',
    '青砚样例厂在手订单合计200万元。','青砚样例厂的客户新签订单同比增长20%。',
    '青砚样例厂认为朱砂样例厂新签订单同比增长19%。','如果青砚样例厂新签订单同比增长19%，有望兑现。',
    '青砚样例厂新签订单刺激股价增长19%。','青砚样例厂尚未披露新签订单增长幅度。',
    '青砚样例厂新签订单增长19%的说法尚无依据。','青砚样例厂新签订单增长19%，应当买入。',
  ])assert.equal(match(body),null,body)
  const body='青砚样例厂新签订单同比增长19%。'
  assert.equal(match(body,{...prior,text:'青砚样例厂在做订单系统。'}),null)
  assert.equal(match(body,{...prior,text:'作者问青砚样例厂的新签订单是否改善。'}),null)
  assert.equal(match(body,{...prior,text:'我不想再核实青砚样例厂的新签订单了。'}),null)
  assert.equal(match(body,{...prior,text:'青砚样例厂和朱砂样例厂的订单谁改善更多？',subjects:[subject,'朱砂样例厂']}),null)
  assert.equal(match(body,{...prior,text:'青砚样例厂的新签订单有多少转成了营收？'}),null)
  assert.equal(match(body,{...prior,text:'青砚样例厂的新签订单会转化成收入吗？'}),null)
})
test('matches explicit reporting period and resolves next quarter from the original question across years',()=>{
  const q={...prior,text:'我想等青砚样例厂2026年第三季度的新签订单。'}
  assert.equal(match('青砚样例厂2026年第二季度新签订单同比增长9%。',q),null)
  assert.equal(match('青砚样例厂第三季度新签订单同比增长9%。',q),null)
  assert.equal(match('青砚样例厂2026年三季报新签订单同比增长9%。',q),null)
  assert.equal(match('青砚样例厂2027年新签订单同比增长9%。'),null)
  assert.equal(match('2026年第三季度青砚样例厂新签订单同比下降9%。',q)?.kind,'reported')
  const relative={...prior,createdAt:'2025-12-03T03:00:00Z',text:'我想等青砚样例厂下个季度的新签订单。'}
  assert.equal(match('青砚样例厂2026年一季度新签订单增长7%。',relative)?.kind,'reported')
  assert.equal(match('青砚样例厂2025年一季度新签订单增长7%。',relative),null)
  assert.equal(match('青砚样例厂新签订单增长7%。',relative),null)
})
test('chooses one reported result, never trusts free model text or a forged citation, suppresses stale and unlocatable inputs',()=>{
  const first='青砚样例厂预计新签订单增长88%。'
  const second='青砚样例厂新签订单实际下降12%。'
  const input=material(first+second)
  input.claims=[{kind:'evidence',origin:'author',citations:[{chunkId:'chunk-5',quote:first},{chunkId:'chunk-5',quote:'青砚样例厂新签订单增长999%。'}]}]
  const recent={...prior,id:'recent',createdAt:'2026-09-01T12:00:00Z'}
  const x=matchMaterialQuestion([prior,recent],input)
  assert.equal(x?.questionId,'recent');assert.equal(x?.quote,second);assert.equal(x?.kind,'reported')
  assert.equal(matchMaterialQuestion([{...prior,createdAt:'2027-01-01'}],input),null)
  assert.equal(matchMaterialQuestion([],input),null)
  assert.equal(matchMaterialQuestion([prior],{...input,chunks:[]}),null)
  assert.equal(matchMaterialQuestion([prior],{...input,chunks:[{...input.chunks[0],locator:''}]}),null)
})

test('rank precedes recency; timestamp and document-order ties stay stable across requests',()=>{
  const older={...prior,text:'我想核实青砚样例厂2025年的新签订单。'}
  const recent={...older,id:'recent',createdAt:'2026-08-01T08:00:00Z'}
  const tied={...recent,id:'same-time'}
  const forecast={...recent,id:'forecast',createdAt:'2026-09-01T08:00:00Z',text:'我想核实青砚样例厂2027年的新签订单。'}
  const forecastQuote='机构预计青砚样例厂2027年新签订单增长12%。'
  const first='青砚样例厂2025年新签订单增长4%。', second='青砚样例厂2025年新签订单增长5%。'
  const report=material(forecastQuote+first+second)
  const questions=[older,tied,recent,forecast]
  let selected=matchMaterialQuestion(questions,report)
  assert.equal(selected?.questionId,tied.id);assert.equal(selected.quote,first)
  report.claims=[{kind:'evidence',origin:'author',citations:[{chunkId:'chunk-5',quote:second}]}]
  selected=matchMaterialQuestion(questions,report)
  assert.equal(selected?.questionId,tied.id);assert.equal(selected.quote,second)
  assert.deepEqual(questions.map(q=>q.id),[older.id,tied.id,recent.id,forecast.id])
  report.chunks[0].body=forecastQuote
  assert.equal(matchMaterialQuestion(questions,report)?.questionId,forecast.id)
})

test('a multi-measure bulletin quotes the contiguous first figure and its own comparison, keeping source qualifiers',()=>{
  const question={...prior,text:'我想核实青砚样例厂2024年前三季度的营业收入同比表现。'}
  const first='2024年前三季度，青砚样例厂营业收入达到7.65亿元，同比增长18.4%'
  const second='，归母净利润达到0.84亿元，同比增长7.1%'
  const extra='，公司称将继续推进“合成专项计划”。'
  const report=material(first+second+extra)
  const result=matchMaterialQuestion([question],report)
  assert.equal(result?.quote,first);assert.equal(result.kind,'reported')
  assert.ok(report.chunks[0].body.includes(result.quote));assert.equal(result.locator,'PDF 第5页')
  assert.equal(matchMaterialQuestion([{...question,text:question.text.replace('前三季度','第三季度')}],report),null)
  assert.equal(matchMaterialQuestion([{...question,text:question.text.replace('营业收入','净利润')}],report),null)
  assert.equal(matchMaterialQuestion([question],material('机构预计，'+first+second+'。'))?.kind,'prospective')
  assert.equal(matchMaterialQuestion([question],material(first+second+'，上述数据均为预测。')),null)
  assert.equal(matchMaterialQuestion([question],material(first.replace('同比增长18.4%','总资产同比增长18.4%')+second+'。')),null)
})

test('finding explains a single directly stated comparison using the original metric subtype, period and unit',()=>{
  const q={...prior,text:'我想核实青砚样例厂的订单是否持续改善。'}
  const x=match('2026年第三季度，青砚样例厂在手订单同比下降8%。',q)
  assert.ok(x)
  assert.equal(questionFinding(x),'该期在手订单同比下降8%。单期比较还看不出这种变化是否持续。')
  const income=match('2026年第三季度，青砚样例厂营业收入达到7.65亿元，同比增长18.4%，归母净利润增长7.1%。',
    {...prior,text:'我想核实青砚样例厂的营业收入。'})
  assert.ok(income);assert.equal(questionFinding(income),'该期营业收入同比增长18.4%。')
  const margin=match('2026年第三季度，青砚样例厂毛利率为30%，环比下降1.2个百分点。',{...prior,text:'我想核实青砚样例厂毛利率的变化。'})
  assert.ok(margin);assert.equal(questionFinding(margin),'该期毛利率环比下降1.2个百分点。')
})

test('finding withholds direction when the source only gives a forecast, threshold, different comparison or incompatible unit',()=>{
  const q={...prior,text:'我想核实青砚样例厂的订单有没有持续改善。'}
  const x=match('青砚样例厂在手订单同比下降8%。',q)!
  const forecast=match('青砚样例厂预计在手订单同比增长8%。',q)!
  assert.match(questionFinding(forecast),/计划或预测/);assert.doesNotMatch(questionFinding(forecast),/增长8%/)
  assert.match(questionFinding({...x,question:'订单降幅有没有超过5%？'}),/门槛/)
  assert.match(questionFinding({...x,question:'我关心环比。'}),/口径与原问题不同/)
  assert.match(questionFinding({...x,quote:'青砚样例厂在手订单为500万元。'}),/需要.*同口径数据/)
  assert.match(questionFinding({...x,quote:'青砚样例厂在手订单同比下降8%，环比增长4%。'}),/两种变化要分开看/)
  for(const quote of ['青砚样例厂在手订单同比下降8个百分点。','青砚样例厂在手订单同比下降但修正后涨8%。','青砚样例厂在手订单增长率同比下降8%。','青砚样例厂在手订单同比下降0%。','若青砚样例厂在手订单同比下降8%。','青砚样例厂在手订单金额为25笔，同比下降8%。','青砚样例厂在手订单为35%，同比下降8%。']){
    assert.match(questionFinding({...x,quote}),/不足以单独核准/,quote)
  }
})

test('month and day match only the same dated business period; an intake or bulletin date cannot supply it',()=>{
  const asked={...prior,text:'我想核实青砚样例厂今年11月的新签订单。'}
  const collect=(date:string,text:string,q=asked)=>matchMaterialQuestion([q],{...material(text),createdAt:date})
  const december='2026-12-02T03:00:00Z'
  assert.ok(collect(december,'2026年十一月，青砚样例厂新签订单增长8%。'))
  for(const text of [
    '2026年10月，青砚样例厂新签订单增长8%。','2026年，青砚样例厂新签订单增长8%。',
    '11月，青砚样例厂新签订单增长8%。','青砚样例厂新签订单增长8%。','2026年11月3日，青砚样例厂新签订单增长8%。',
    '截至2026年11月，青砚样例厂新签订单累计增长8%。','2026年1至11月，青砚样例厂新签订单增长8%。',
    '青砚样例厂2026年11月公布新签订单增长8%。',
  ])assert.equal(collect(december,text),null,text)
  const day={...prior,text:'我想核实青砚样例厂2026-10-15的新签订单。'}
  assert.ok(collect(december,'青砚样例厂2026年10月15日新签订单增长8%。',day))
  assert.equal(collect(december,'青砚样例厂2026年10月14日新签订单增长8%。',day),null)
  assert.equal(collect(december,'青砚样例厂2026年10月新签订单增长8%。',day),null)
  const thisMonth={...prior,createdAt:'2026-10-31T16:01:00Z',text:'我想核实青砚样例厂本月的新签订单。'}
  assert.ok(collect(december,'青砚样例厂2026-11新签订单增长8%。',thisMonth))
  const today={...thisMonth,text:'我想核实青砚样例厂今天的新签订单。'}
  assert.ok(collect(december,'2026.11.01，青砚样例厂新签订单增长8%。',today))
  assert.equal(collect(december,'2026年10月31日，青砚样例厂新签订单增长8%。',today),null)
  assert.equal(collect(december,'2026年10月1日，青砚样例厂新签订单增长8%。',
    {...prior,text:'我想核实青砚样例厂2026年10月1日至15日的新签订单。'}),null)
})
test('clearly old periods only answer a historical request; undated numeric evidence remains qualified',()=>{
  const q={...prior,text:'我还在等青砚样例厂的订单是否改善。'}
  const old='2024年前三季度，青砚样例厂在手订单同比下降8%。'
  assert.equal(match(old,q),null)
  assert.ok(match(old,{...q,text:'我想核实青砚样例厂2024年前三季度的订单。'}))
  assert.ok(match(old,{...q,text:'我想回顾青砚样例厂的订单历史上有没有下降过？'}))
  assert.ok(match('2026年10月，青砚样例厂在手订单同比下降8%。',q))
  const undated=match('青砚样例厂在手订单同比下降8%。',q)
  assert.ok(undated);assert.match(questionFinding(undated),/在手订单同比下降8%.*没有给出完整期间/)
  assert.equal(matchMaterialQuestion([q],{...material('青砚样例厂在手订单同比下降8%。'),title:'青砚样例厂2022年年报'}),null)
})
test('completed periods use local China date, and an immediately following scenario qualifier cannot be clipped',()=>{
  const q={...prior,text:'我想核实青砚样例厂2026年第四季度的营业收入。'}
  const figure='2026年第四季度，青砚样例厂营业收入同比增长8%。'
  const at=(createdAt:string,body=figure)=>matchMaterialQuestion([q],{...material(body),createdAt})
  assert.equal(at('2026-11-03T04:00:00Z'),null)
  assert.equal(at('2026-12-31T15:59:59Z'),null)
  assert.equal(at('2026-12-31T16:00:00Z')?.kind,'reported')
  assert.equal(at('2026-11-03T04:00:00Z','机构预计，'+figure)?.kind,'prospective')
  assert.equal(at('2027-01-05T04:00:00Z',figure+'此为假设情景中的测算值。'),null)
})

test('an increase in disclosed backlog does not establish that orders have been fulfilled',()=>{
  const q={...prior,text:'我在等青砚样例厂的在手订单兑现。'}
  const x=match('青砚样例厂在手订单金额同比增长18%。',q)
  assert.ok(x)
  assert.match(questionFinding(x),/订单规模.*还缺.*交付、验收或收入确认/)
  assert.doesNotMatch(questionFinding(x),/已兑现|兑现了|该期在手订单金额同比增长/)
})
