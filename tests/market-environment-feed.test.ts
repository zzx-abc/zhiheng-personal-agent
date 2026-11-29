// Synthetic response rows in the documented provider formats. No network, model or account data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchEnvironment} from '../server/personal-watch/market-environment-feed';

const day='2026-11-27',wanted={turnover:true,margin:true,breadth:true};
function fixtures(){
 const rows=[
  {lbmc:'股票',cjje:'12,000.00'},{lbmc:'&nbsp;&nbsp;主板A股',cjje:'1,735.20'},
  {lbmc:'主板B股',cjje:'30.50'},{lbmc:' 创业板A股',cjje:'742.11'}
 ];
 return {
  sh:{result:[{PRODUCT_CODE:'01',TRADE_DATE:'20261127',TRADE_AMT:'100.50'},{PRODUCT_CODE:'03',TRADE_DATE:'20261127',TRADE_AMT:'23.4'}]},
  sz:[{metadata:{catalogid:'1803_sczm',subname:day,cols:{cjje:'成交金额<br>(亿元)'}},data:rows}],
  margin:{success:true,result:{data:['2026-11-26','2026-11-25','2026-11-24'].map((d,i)=>({DIM_DATE:d+' 00:00:00',RZRQYE:3000+i,RZYE:2800+i,RQYE:200}))}},
  html:'<div class="data-view"><span class="market-activity-time">'+day+' 15:00:00</span><table><tr><td>上涨</td><td>100</td><td>下跌</td><td>0</td></tr></table></div>'
 };
}
type Fixture=ReturnType<typeof fixtures>;
function serve(f:Fixture,visits:string[]=[]):typeof fetch{
 return async(input,opts)=>{
  const url=new URL(String(input));
  visits.push(url.hostname);
  assert.ok(new Headers(opts?.headers).has('Referer'));
  assert.equal(opts?.redirect,'error');assert.ok(opts?.signal);
  switch(url.hostname){
   case 'query.sse.com.cn':assert.equal(url.searchParams.get('PRODUCT_CODE'),'01,03');return Response.json(f.sh);
   case 'www.szse.cn':assert.equal(url.searchParams.get('txtQueryDate'),day);return Response.json(f.sz);
   case 'datacenter-web.eastmoney.com':assert.equal(url.searchParams.get('filter'),"(DIM_DATE<='2026-11-27')");return Response.json(f.margin);
   case 'legulegu.com':return new Response(f.html);
   default:throw Error('unknown source');
  }
 };
}
test('turnover uses only Shanghai and Shenzhen A-share boards; dated breadth and separately dated margin return source URLs',async()=>{
 const visits:string[]=[];
 const v=await fetchEnvironment(day,wanted,serve(fixtures(),visits));
 assert.equal(visits.length,4);
 assert.equal(v.turnover?.shYi,123.9);assert.equal(v.turnover?.szYi,2477.31);
 assert.equal(v.turnover?.urls.length,2);assert.ok(v.margin?.url);
 assert.deepEqual(v.margin?.points.map(p=>p.day),['2026-11-26','2026-11-25','2026-11-24']);
 assert.equal(v.margin?.points[0].yuan,3000);assert.equal(v.margin?.points[0].financingYuan,2800);
 assert.deepEqual(v.breadth,{day,at:day+'T15:00:00+08:00',up:100,down:0,url:'https://legulegu.com/stockdata/market-activity'});
});
test('only requested data are fetched and a failed source cannot wipe the other measurements',async()=>{
 const visits:string[]=[];
 const f=fixtures(),result=await fetchEnvironment(day,{turnover:false,margin:false,breadth:true},serve(f,visits));
 assert.deepEqual(visits,['legulegu.com']);assert.equal(result.turnover,null);assert.equal(result.margin,null);
 const partial=await fetchEnvironment(day,wanted,async(input,opts)=>{
  if(String(input).includes('query.sse.com.cn'))return new Response('',{status:503});
  return serve(f)(input,opts);
 });
 assert.equal(partial.turnover,null);assert.ok(partial.margin);assert.ok(partial.breadth);
 const off=await fetchEnvironment('2026-11-28',wanted,serve(f,visits));
 assert.deepEqual(off,{turnover:null,breadth:null,margin:null});assert.deepEqual(visits,['legulegu.com']);
});
test('drops wrong dates, duplicate boards, changed units and missing turnover components',async()=>{
 for(const tamper of [
  (f:Fixture)=>{f.sh.result[1].TRADE_DATE='20261126';},
  (f:Fixture)=>{f.sh.result.push(f.sh.result[0]);},
  (f:Fixture)=>{f.sz[0].metadata.subname='2026-11-26';},
  (f:Fixture)=>{f.sz[0].metadata.cols.cjje='成交金额(元)';},
  (f:Fixture)=>{f.sz[0].data.pop();},
  (f:Fixture)=>{f.sz[0].data[1].cjje=' ';},
  (f:Fixture)=>{f.sz[0].data[1].cjje='1,73.50';}
 ]){
  const f=fixtures();tamper(f);assert.equal((await fetchEnvironment(day,{...wanted,margin:false,breadth:false},serve(f))).turnover,null);
 }
});
test('only a verified contiguous published balance series and a uniquely dated close breadth observation qualify',async()=>{
 for(const tamper of [
  (f:Fixture)=>{f.margin.result.data.shift();},
  (f:Fixture)=>{f.margin.result.data.splice(1,1);},
  (f:Fixture)=>{f.margin.result.data.push(f.margin.result.data[1]);},
  (f:Fixture)=>{f.margin.result.data[0].RZRQYE+=300;},
  (f:Fixture)=>{Object.assign(f.margin.result.data[0],{RQYE:null});},
  (f:Fixture)=>{f.margin.success=false;}
 ]){
  const f=fixtures();tamper(f);assert.equal((await fetchEnvironment(day,{...wanted,turnover:false,breadth:false},serve(f))).margin,null);
 }
 for(const change of [(s:string)=>s.replace(day,'2026-11-26'),(s:string)=>s.replace('15:00:00','14:59:59'),
  (s:string)=>s.replace('<td>100','<td>'),(s:string)=>s.replace('下跌','上涨'),(s:string)=>s.replace('下跌','平盘'),
  (s:string)=>s.replace('<td>100','<td>100.3')]){
  const f=fixtures();f.html=change(f.html);
  assert.equal((await fetchEnvironment(day,{...wanted,turnover:false,margin:false},serve(f))).breadth,null);
 }
});

test('the limit-up field comes exclusively from its own close count and does not reuse advancing or real-limit-up counts',async()=>{
 const f=fixtures();
 f.html=f.html.replace('</tr>','</tr><tr><td>真实涨停</td><td>7</td><td>涨停</td><td>9</td></tr>');
 const opt={turnover:false,margin:false,breadth:false,limitUp:true};
 const full=await fetchEnvironment(day,opt,serve(f));
 assert.equal(full.breadth?.up,100);assert.equal(full.breadth?.limitUp,9);
 f.html=f.html.replace('<td>涨停</td>','<td>其他</td>');
 assert.equal((await fetchEnvironment(day,opt,serve(f))).breadth?.limitUp,undefined);
});
