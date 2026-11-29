import {parseHTML} from 'linkedom';
import {previousSessions,tradingDay} from '../observation/calendar';

type MarginPoint={day:string;yuan:number;financingYuan?:number};
export type EnvironmentFacts={
 turnover:{day:string;shYi:number;szYi:number;urls:string[]}|null;
 margin:{points:MarginPoint[];url:string}|null;
 breadth:{day:string;at:string;up:number;down:number;limitUp?:number;url:string}|null;
};
type Wanted={turnover:boolean;margin:boolean;breadth:boolean;limitUp?:boolean};

async function body(url:string,referer:string,transport:typeof fetch){
 const response=await transport(url,{redirect:'error',signal:AbortSignal.timeout(9000),
  headers:{Referer:referer,Accept:'*/*','User-Agent':'Mozilla/5.0'}});
 if(!response.ok||!response.body)throw Error('数据源暂不可用');
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];
 let length=0;
 try{
  while(true){
   const {done,value}=await reader.read();
   if(done)break;
   length+=value.byteLength;
   if(length>800000){await reader.cancel();throw Error('数据源响应过大');}
   chunks.push(value);
  }
 }finally{reader.releaseLock();}
 return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
}
function number(value:unknown){
 if(typeof value==='number'&&Number.isFinite(value)&&value>=0)return value;
 if(typeof value!=='string'||!/^\s*(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?\s*$/.test(value))throw Error('缺少有效数值');
 const result=Number(value.replaceAll(',',''));
 if(!Number.isFinite(result))throw Error('数值异常');
 return result;
}
type Row=Record<string,unknown>;
function rows(value:unknown):Row[]{
 if(!Array.isArray(value)||!value.every(item=>item&&typeof item==='object'&&!Array.isArray(item)))throw Error('数据表结构变化');
 return value;
}
function requiredRow(table:Row[],predicate:(r:Row)=>boolean){
 const matches=table.filter(predicate);
 if(matches.length!==1)throw Error('分项缺失或重复');
 return matches[0];
}
function roundYi(value:number){return Math.round(value*100)/100;}
async function turnover(day:string,transport:typeof fetch):Promise<EnvironmentFacts['turnover']>{
 const date=day.replaceAll('-','');
 const sh='https://query.sse.com.cn/commonQuery.do?sqlId=COMMON_SSE_SJ_GPSJ_CJGK_MRGK_C&PRODUCT_CODE=01,03&type=inParams&SEARCH_DATE='+date;
 const sz='https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=1803_sczm&txtQueryDate='+day;
 const [shBody,szBody]=await Promise.all([body(sh,'https://www.sse.com.cn/',transport),body(sz,'https://www.szse.cn/',transport)]);
 const shRows=rows(JSON.parse(shBody).result);
 const shYi=roundYi(['01','03'].reduce((sum,code)=>{
  const row=requiredRow(shRows,r=>r.PRODUCT_CODE===code);
  if(row.TRADE_DATE!==date)throw Error('沪市成交日不匹配');
  return sum+number(row.TRADE_AMT);
 },0));
 const report=requiredRow(rows(JSON.parse(szBody)),row=>{
  const meta=row.metadata as {subname?:string;catalogid?:string;cols?:Row}|undefined;
  return meta?.catalogid==='1803_sczm'&&meta.subname===day&&typeof meta.cols?.cjje==='string'&&
   /^成交金额[（(]亿元[）)]$/.test(meta.cols.cjje.replace(/<br\s*\/?\s*>|\s/gi,''));
 });
 const szRows=rows(report.data);
 const szYi=roundYi(['主板A股','创业板A股'].reduce((sum,category)=>{
  const row=requiredRow(szRows,r=>typeof r.lbmc==='string'&&r.lbmc.replace(/&nbsp;|\s/gi,'')===category);
  return sum+number(row.cjje);
 },0));
 return shYi>0&&szYi>0?{day,shYi,szYi,urls:[sh,sz]}:null;
}
async function margin(day:string,transport:typeof fetch):Promise<EnvironmentFacts['margin']>{
 const query=new URLSearchParams({reportName:'RPTA_RZRQ_LSHJ',columns:'DIM_DATE,RZRQYE,RZYE,RQYE',
  sortColumns:'DIM_DATE',sortTypes:'-1',pageSize:'8',filter:"(DIM_DATE<='"+day+"')"});
 const url='https://datacenter-web.eastmoney.com/api/data/v1/get?'+query;
 const reply=JSON.parse(await body(url,'https://data.eastmoney.com/',transport));
 if(reply.success!==true)return null;
 const table=rows(reply.result?.data);
 const points:MarginPoint[]=[],dates=new Set<string>();
 for(const row of table){
  const raw=row.DIM_DATE;
  if(typeof raw!=='string'||!/^\d{4}-\d\d-\d\d(?: 00:00:00)?$/.test(raw))return null;
  const observed=raw.slice(0,10);
  if(observed>day||dates.has(observed))return null;
  dates.add(observed);
  if(points.length>=3)continue;
  const previous=points.at(-1);
  if(tradingDay(observed)!==true)return null;
  if(previous){
   if(observed!==previousSessions(previous.day,1)[0])return null;
  }else if(observed!==day&&observed!==previousSessions(day,1)[0])return null;
  const yuan=number(row.RZRQYE),financingYuan=number(row.RZYE),shortYuan=number(row.RQYE);
  if(yuan<=0||Math.abs(yuan-financingYuan-shortYuan)>1)return null;
  points.push({day:observed,yuan,financingYuan});
 }
 return points.length?{points,url}:null;
}
async function breadth(day:string,transport:typeof fetch):Promise<EnvironmentFacts['breadth']>{
 const url='https://legulegu.com/stockdata/market-activity';
 const html=await body(url,'https://legulegu.com/',transport);
 const document=parseHTML(html).document;
 const times=document.querySelectorAll('.market-activity-time');
 if(times.length!==1||times[0].textContent.trim()!==day+' 15:00:00')return null;
 const view=times[0].closest('.data-view');
 if(!view)return null;
 const counts=new Map<string,number>();
 for(const row of view.querySelectorAll('table tr')){
  const cells=Array.from(row.querySelectorAll('td'),cell=>cell.textContent.trim());
  for(let i=0;i<cells.length;i++){
   const label=cells[i];
   if(label!=='上涨'&&label!=='下跌'&&label!=='涨停')continue;
   if(counts.has(label))return null;
   const value=number(cells[i+1]);
   if(!Number.isSafeInteger(value))return null;
   counts.set(label,value);
  }
 }
 const up=counts.get('上涨'),down=counts.get('下跌'),limitUp=counts.get('涨停');
 return up!==undefined&&down!==undefined&&up+down>0?{day,at:day+'T15:00:00+08:00',up,down,...(limitUp!==undefined&&limitUp<=up?{limitUp}:{}),url}:null;
}
export async function fetchEnvironment(day:string,wanted:Wanted,transport:typeof fetch=fetch):Promise<EnvironmentFacts>{
 if(tradingDay(day)!==true)return {turnover:null,margin:null,breadth:null};
 const [amount,balances,advancers]=await Promise.all([
  wanted.turnover?turnover(day,transport).catch(()=>null):null,
  wanted.margin?margin(day,transport).catch(()=>null):null,
  wanted.breadth||wanted.limitUp?breadth(day,transport).catch(()=>null):null
 ]);
 return {turnover:amount,margin:balances,breadth:advancers};
}
