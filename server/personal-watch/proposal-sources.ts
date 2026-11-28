import {chinaDate,fetchMarketData,type MarketSummary} from '../market-data';
import {localParts,tradingDay,previousSessions,marketPhase} from '../observation/calendar';
import {fetchPage,htmlText} from '../library/web';
import {pdfText} from '../library/parse';
import {readDisclosurePdf} from '../disclosure-follow/source';
import type {ThemeReport,StockView,ThemeView} from '../observation/theme-types';
import type {Check} from '../feishu/radar-checks';
import type {ProposalSource} from './proposal-store';

export type Candidate=Pick<StockView,'name'|'symbol'|'segments'|'role'|'relative3'|'relative5'|'sources'>;
export type Pool={id:string;name:string;scope:string;stocks:Candidate[]};
export function eligibleThemes(check:Check,at:Date):{at:string;pools:Pool[]}{
 const report=JSON.parse(check.detail).themeReport as ThemeReport;
 const time=Date.parse(report.observedAt),earliest=previousSessions(chinaDate(at),2)[0];
 if(!earliest||!Number.isFinite(time)||time>+at||chinaDate(new Date(time))<earliest)return {at:report.observedAt,pools:[]};
 const pools=report.themes.slice(0,12).map((t:ThemeView)=>({id:t.id,name:t.name,scope:t.scope,stocks:t.stocks
  .filter(s=>s.verifiedMember===true&&s.role!=='pending'&&s.historyDays>=5&&s.sources?.length&&
   [s.relative3,s.relative5].every(x=>typeof x==='number'&&Number.isFinite(x))&&/^(?:sz(?:00|30)|sh(?:60|68))\d{4}$/.test(s.symbol))
  .slice(0,24).map(({symbol,name,segments,role,relative3,relative5,sources})=>({symbol,name,segments,role,relative3,relative5,sources}))}))
  .filter(t=>t.stocks.length>=3);
 return {at:report.observedAt,pools};
}
export async function quotesFor(stocks:Candidate[],signal:AbortSignal){
 return (await fetchMarketData({instruments:stocks.map(({symbol,name})=>({symbol,name,role:'subject'})),observation:'daily',sessions:5},signal)).data.instruments;
}
export function quoteSource(st:Candidate,i:number,rows:MarketSummary[],at:Date):ProposalSource|null{
 const row=rows.find(x=>x.symbol===st.symbol&&x.name===st.name),q=row?.quote,h=row?.history;
 if(!q||!h||h.intervals<5||q.low===null||q.high===null||q.previousClose===null||q.low>q.price||q.price>q.high)return null;
 const today=chinaDate(at),trading=tradingDay(today),m=localParts(at).minute;
 const expected=trading&&m>=570?today:previousSessions(today,1)[0];
 const ms=Date.parse(q.asOf);
 const recentDate=Number.isFinite(ms)&&chinaDate(new Date(ms))===expected&&ms<=+at;
 const live=marketPhase(at)==='intraday';
 if(trading===null||!recentDate||live&&+at-ms>120000)return null;
 const quoteMinute=localParts(q.asOf).minute;
 if((expected!==today||m>=900)&&quoteMinute<897)return null;
 if(trading&&m>=690&&m<780&&quoteMinute<688)return null;
 const previous=previousSessions(expected,1)[0];
 if(!previous||h.end<previous||h.end>expected)return null;
 return {id:'Q'+i,kind:'quote',symbol:st.symbol,title:st.name+' · 腾讯报价与区间',asOf:q.asOf,url:'https://qt.gtimg.cn/q='+st.symbol,
  text:`快照价 ${q.price} 元，昨收 ${q.previousClose} 元，当日低高 ${q.low}–${q.high} 元；完整区间 ${h.start} 至 ${h.end}，${h.intervals} 个收盘间隔前复权涨跌 ${h.returnPercent}%。`};
}
export async function readMaterial(stock:Candidate,i:number,signal:AbortSignal):Promise<ProposalSource|null>{
 if(!stock.sources.length)return null;
 const descriptors=stock.sources[0].claim.match(/[A-Z]{2,8}|[\p{Script=Han}]{2,6}(?=业务|产品|项目)/gu)||[];
 const terms=[...stock.segments,...descriptors].filter(s=>s.length>=2);
 for(const source of stock.sources.slice(0,2)){
  try{
   const officialPdf=source.type==='disclosure'&&source.url.startsWith('https://static.cninfo.com.cn/finalpage/');
   const page=officialPdf?{bytes:await readDisclosurePdf(source.url,signal),mime:'application/pdf',finalUrl:source.url,
    fetchedAt:new Date().toISOString()}:await fetchPage(source.url,signal);
   const passages=page.mime==='application/pdf'?(await pdfText(page.bytes,signal)).pages.map(p=>({loc:'PDF 第 '+p.page+' 页',text:p.text,fragment:'#page='+p.page})):
    page.mime==='text/html'?htmlText(page.bytes.toString('utf8'),page.finalUrl).paragraphs.map((text,j)=>({loc:'网页第 '+(j+1)+' 段',text,fragment:''})): [];
   for(const p of passages){
    const sentence=p.text.match(/[^。！？\n]{8,280}[。！？]|[^。！？\n]{8,280}$/gu)?.find(line=>terms.some(t=>line.includes(t))&&!/[•…]|\.{4}/.test(line));
    if(!sentence)continue;
    return {id:'M'+i,kind:'material',symbol:stock.symbol,title:source.title+' · '+p.loc,asOf:page.fetchedAt,text:sentence.trim(),url:page.finalUrl+p.fragment};
   }
  }catch{if(signal.aborted)break;}
 }
 return null;
}
