// All fixtures are synthetic. Network calls, model calls and message delivery are disabled.
import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectDisclosure,inspectDisclosureText,listDisclosures,type Disclosure} from '../server/disclosure-follow/source';
const stock={name:'合成样例',symbol:'sz002999'};
const selection={stock,from:'2026-10-01',to:'2026-10-31',signal:AbortSignal.timeout(30000)};
const row={secCode:'002999',secName:stock.name,orgId:'fixture01',announcementId:'1200000001',announcementTitle:'2026年第三季度报告',
 announcementTime:Date.parse('2026-10-24T00:00:00+08:00'),adjunctUrl:'finalpage/2026-10-24/1200000001.PDF'};
const item:Disclosure={id:row.announcementId,date:'2026-10-24',title:row.announcementTitle,url:'https://static.cninfo.com.cn/'+row.adjunctUrl};
const owner={stock,item,question:'我想核实合成样例2026年前三季度的营业收入同比增长了吗？',askedAt:'2026-10-08T01:00:00Z'};
const cover='证券代码：002999  证券简称：合成样例   公告编号：测试001';
const section='（三）主要会计数据和财务指标发生变动的情况及原因\n';
const quote='2026 年 1-9 月公司营业收入   30.12   亿元，同比增长   13.56%';
const page=section+'（ 1 ） '+quote+'，主要原因为本期测试业务有所增加。';
const fixture=(text=page,header=cover)=>({pages:[{page:1,text:header},{page:2,text}],unreadPages:[],totalPages:2});
const preciseIssuer=[{code:'002999',zwjc:stock.name,orgId:'fixture01',category:'A股',delisted:'false'}];
function mock(responses:unknown[],requested:string[]=[]):typeof fetch{
 return async (url,options)=>{
  assert.equal(options?.redirect,'error');
  requested.push(String(url)+' '+String(options.body));
  assert.ok(responses.length);
  return Response.json(responses.shift());
 };
}
const okList=(rows:unknown[],total=rows.length,more=false)=>({announcements:rows,totalAnnouncement:total,hasMore:more});
test('listing sends only the code, provider issuer ID and dates, validates both identity and attachment',async()=>{
 const requested:string[]=[];
 const result=await listDisclosures(selection,mock([preciseIssuer,okList([row])],requested));
 assert.deepEqual(result,{complete:true,items:[item]});
 assert.equal(requested.length,2);
 assert.ok(requested.every(url=>url.startsWith('https://www.cninfo.com.cn/new/')));
 assert.ok(requested[1].includes('stock=002999%2Cfixture01')&&!requested.join(' ').includes('营业收入'));
 await assert.rejects(listDisclosures(selection,mock([[{...preciseIssuer[0],zwjc:'别的公司'}]])),/唯一核对/);
 await assert.rejects(listDisclosures(selection,mock([preciseIssuer,okList([{...row,orgId:'other'}])])),/发行人/);
});
test('an incomplete index, changing page totals and invalid attachment rows cannot become a confirmed empty check',async()=>{
 const list=async (...pages:unknown[])=>listDisclosures(selection,mock([preciseIssuer,...pages]));
 const bad=[{...row,adjunctUrl:'https://example.invalid/doc.pdf'},{...row,adjunctUrl:'finalpage/2026-09-24/1200000001.PDF'}];
 assert.deepEqual(await list(okList(bad)),{items:[],complete:false});
 assert.equal((await list(okList([row],3,true),okList([row],1))).complete,false);
 assert.equal((await list(okList([row],3,true),okList([row],3,true),okList([row],3,true))).complete,false);
 assert.deepEqual(await list({announcements:null,totalAnnouncement:0,hasMore:false}),{items:[],complete:true});
 await assert.rejects(list({announcements:null,hasMore:false}),/目录格式/);
});
test('binds a documented issuer reference only in its own results, cites original whitespace, page, period and correct comparative',()=>{
 const result=inspectDisclosureText(owner,fixture());
 assert.equal(result.status,'matched');if(result.status!=='matched')return;
 assert.equal(result.quote,quote);
 assert.equal(result.locator,'PDF 物理第 2 页');
 assert.ok(page.includes(result.excerpt)&&result.excerpt.includes(quote));
 assert.match(result.finding,/营业收入同比增长13\.56%/);
 for(const question of ['帮我盯合成样例的营业收入。','合成样例的营业收入']){
  assert.equal(inspectDisclosureText({...owner,question},fixture()).status,'matched',question);
 }
 for(const question of ['我想核实合成样例2026年第三季度营业收入同比增长了吗？','我想核实合成样例的在手订单增长了吗？','我想核实合成样例的营收环比增长了吗？']){
  assert.equal(inspectDisclosureText({...owner,question},fixture()).status,'unmatched',question);
 }
});
test('a wrong issuer, broker, table, quotation or hypothetical cannot become period evidence',()=>{
 for(const header of [cover.replace('002999','002998'),cover.replace('合成样例','合成样例资源'),'',cover.replace('合成样例','另一个公司')]){
  assert.equal(inspectDisclosureText(owner,fixture(page,header)).status,'unreadable');
 }
 for(const text of [
  page.replace(section,''),page.replace(section,section+'以下为标的公司历史财务资料。'),
  page.replace(section,section+'模拟情形中的数字。'),page+'上述数字仅为测算值。',
  section+'营业收入（元）  301200.20   13.56%   10.13%',
 ])assert.notEqual(inspectDisclosureText(owner,fixture(text)).status,'matched',text);
 assert.notEqual(inspectDisclosureText({...owner,item:{...item,title:'合成会计师对2026年第三季度报告的核查意见'}},fixture()).status,'matched');
 assert.equal(inspectDisclosureText(owner,{...fixture('没有相关原句'),unreadPages:[3],totalPages:3}).status,'unreadable');
});
test('attachment guard rejects an unbound host, large or non-PDF payloads and preserves source HTTP failures',async()=>{
 const input={...owner,signal:selection.signal};
 await assert.rejects(inspectDisclosure({...input,item:{...item,url:'https://example.invalid/report.pdf'}},async()=>{throw Error('network should not be called');}),/附件地址/);
 const tooBig=await inspectDisclosure(input,async()=>new Response('x',{headers:{'content-length':String(17*1024*1024)}}));
 assert.equal(tooBig.status,'unreadable');
 const nonPdf=await inspectDisclosure(input,async()=>new Response('<html>'));
 assert.equal(nonPdf.status,'unreadable');
 await assert.rejects(inspectDisclosure(input,async()=>new Response('',{status:503})),/503/);
});
test('a direct issuer disclosure about delivery pressure answers a fulfillment concern without treating it as a confirmed delay',()=>{
 const question='我在等'+stock.name+'的在手订单兑现。';
 const intro=section+'报告期内公司完成年度例行工作。';
 const statement='受个别材料供应紧张的影响，短期内公司部分订单交付存在一定压力。';
 const source=fixture(intro+statement);
 const result=inspectDisclosureText({...owner,question},source);
 assert.equal(result.status,'matched');if(result.status!=='matched')return;
 assert.equal(result.quote,statement);
 assert.match(result.finding,/部分订单交付有压力.*没有说明哪些订单已经延期/);
 for(const text of ['公司部分订单交付未出现延期。','客户的部分订单交付存在压力。','预计公司部分订单交付存在压力。',statement+'上述说法不实。',statement+'以上为假设情景。',statement+'这是去年三季报的原话。']){
  assert.notEqual(inspectDisclosureText({...owner,question},fixture(intro+text)).status,'matched',text);
 }
 for(const extra of ['标的公司经营情况。','以下为模拟情景。']){
  assert.notEqual(inspectDisclosureText({...owner,question},fixture(intro+extra+statement)).status,'matched');
 }
 assert.notEqual(inspectDisclosureText({...owner,question},fixture(intro+'预计公司部分订单交付存在压力。')).status,'matched');
 assert.notEqual(inspectDisclosureText({...owner,question:'我在等'+stock.name+'2025年订单兑现。'},source).status,'matched');
 assert.notEqual(inspectDisclosureText({...owner,question,askedAt:'2026-11-01T00:00:00Z'},source).status,'matched');
});
