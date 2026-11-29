import {localParts} from '../observation/calendar';
import {parseQuote} from '../market-data';
import type {OpeningStock} from './opening-rules';

export type OpeningFrame={at:string;prev:number;open?:number|null;upperLimit?:number|null;bars:{end:number;close:number;lots:number}[]};
const endpoint='https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=';
// Tencent's SH/SZ SOCKET_MAP names fields 4 PrevClose, 5 Open, 47 LimitUp and 48 LimitDown.
// https://wzq.gtimg.com/resources/web-quota-page/SuperData_v20260825.js
function quotedPrice(raw:unknown){
 if(typeof raw!=='string'||!/^\d+(?:\.\d{1,2})?$/.test(raw))return null;
 const n=Number(raw);return n>0&&Number.isSafeInteger(Math.round(n*100))?n:null;
}
export function parseOpeningFrame(raw:unknown,stock:OpeningStock,date:string,end:number,readAt:Date):OpeningFrame{
 const payload=raw as {code?:number;data?:Record<string,{data?:{date?:string;data?:unknown[]};qt?:Record<string,unknown[]>}>};
 const group=payload?.data?.[stock.symbol],series=group?.data,fields=group?.qt?.[stock.symbol];
 if(payload?.code!==0||!series||series.date!==date.replaceAll('-','')||!Array.isArray(series.data)||series.data.length>500||!Array.isArray(fields)||
  fields.some(x=>typeof x!=='string'||x.includes('"')||x.includes('~')))throw Error(stock.name+' 的分时日期或报价无法核实。');
 const quote=parseQuote('v_'+stock.symbol+'="'+fields.join('~')+'";',stock.symbol,readAt.toISOString());
 if(quote.name!==stock.name||localParts(quote.asOf).date!==date||!quote.previousClose||localParts(quote.asOf).minute<=end)throw Error(stock.name+' 的证券身份、昨收或分时时点未核实。');
 if(!Number.isInteger(end)||end<571||end>600)throw Error('超出开盘分钟观察时段。');
 let expected=570,previousLots=0;
 const bars:OpeningFrame['bars']=[];
 for(const row of series.data){
  if(typeof row!=='string')throw Error('分钟行情格式异常。');
  const [label,price,lots,amount]=row.trim().split(/\s+/);
  if(!/^\d{4}$/.test(label))throw Error('分钟行情标签异常。');
  const minute=Number(label.slice(0,2))*60+Number(label.slice(2));
  if(minute<570)continue;
  if(minute>end)break;
  const close=Number(price),total=Number(lots);
  if(minute!==expected||!price||!Number.isFinite(close)||close<=0||!lots||!Number.isSafeInteger(total)||total<previousLots||
   !amount||!Number.isFinite(+amount)||+amount<0)throw Error(stock.name+' 的开盘分时有缺口或数量异常。');
  // The 09:30 accumulation is a baseline, never an anchor/follower event.
  if(minute>570)bars.push({end:minute,close,lots:total-previousLots});
  previousLots=total;expected++;
 }
 if(expected!==end+1)throw Error(stock.name+' 缺少完整的开盘分时。');
 const open=quotedPrice(fields[5]),upper=quotedPrice(fields[47]),lower=quotedPrice(fields[48]);
 // Non-limited/debut A-shares and incomplete/contradictory quotes cannot establish a limit hit.
 const prices=[quote.price,quote.high,quote.low,open,...bars.map(b=>b.close)];
 const validLimit=!/^[NC]/.test(stock.name)&&upper!==null&&lower!==null&&lower<quote.previousClose&&upper>quote.previousClose&&
  prices.every(p=>p!==null&&p>=lower&&p<=upper);
 return {prev:quote.previousClose,open,upperLimit:validLimit?upper:null,at:quote.asOf,bars};
}
export async function openingFrame(stock:OpeningStock,date:string,end:number):Promise<OpeningFrame>{
 const response=await fetch(endpoint+stock.symbol,{redirect:'error',signal:AbortSignal.timeout(9000)});
 if(!response.ok||!response.body)throw Error('腾讯分时暂不可用。');
 const stream=response.body.getReader(),chunks:Buffer[]=[];let length=0;
 try{
  while(true){const part=await stream.read();if(part.done)break;
   length+=part.value.length;if(length>1024*1024){await stream.cancel();throw Error('分时数据超过读取上限。');}chunks.push(Buffer.from(part.value));}
 }finally{stream.releaseLock();}
 return parseOpeningFrame(JSON.parse(Buffer.concat(chunks).toString('utf8')),stock,date,end,new Date());
}
