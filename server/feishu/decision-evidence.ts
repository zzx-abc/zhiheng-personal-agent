import {all,one} from '../db';
import '../library/db';
import {OWNER} from '../library/types';
import {fetchMarketData,supportedSymbol,type MarketRequest,type Quote} from '../market-data';
import {marketPhase} from '../observation/calendar';
import {currentDecisionScope} from '../web-dilemma';
import {themeCatalog} from '../observation/themes';
import {permitted,requireScope,type Scope} from './unified-store';

type Instrument=MarketRequest['instruments'][number];
type Security=Pick<Instrument,'symbol'|'name'>;
type Snapshot=Pick<Quote,'symbol'|'name'|'asOf'|'price'|'changePercent'>;
type Options={quotes?:(stocks:Instrument[])=>Promise<Snapshot[]>;clock?:()=>Date};
type Evidence={facts:string[];sourceLine:string;entries:{id:string;version:number}[]};
type Passage={id:string;version:number;title:string;locator:string;body:string};

export function securities(text:string,s:Scope){
 const lookup=new Map<string,Security>();
 for(const t of themeCatalog())for(const m of t.members)if(m.verified&&supportedSymbol(m.symbol))lookup.set(m.symbol,m);
 if(one("SELECT name FROM sqlite_master WHERE type='table' AND name='personal_watches'")){
  const plans=all<{rules:string}>("SELECT rules FROM personal_watches WHERE owner=? AND state!='draft' ORDER BY rowid DESC LIMIT 60",
   JSON.stringify([s.app,s.tenant,s.sender,s.chat,s.generation]));
  for(const p of plans){
   try{
    const {stock,peers}=JSON.parse(p.rules);
    for(const m of [stock,...(Array.isArray(peers)?peers:[])])if(m&&typeof m.name==='string'&&m.name.length>=2&&supportedSymbol(m.symbol)&&!lookup.has(m.symbol))lookup.set(m.symbol,m);
   }catch{/* A legacy plan without complete identifiers cannot resolve a quote. */}
  }
 }
 const universe=[...lookup.values()];
 const named=(phrase:string,m:Security)=>phrase.includes(m.name)||new RegExp('(?<![a-z0-9])(?:'+m.symbol.slice(0,2)+')?'+m.symbol.slice(2)+'(?![a-z0-9])','i').test(phrase);
 const participants=new Set<string>(),excluded=new Set<string>(),only=new Set<string>();
 let previous:Security[]=[];
 for(const clause of text.split(/[，,。；;！!？?\n]|(?=但(?:我|别)|不过|只(?:比较|对比|查|看))/).filter(Boolean)){
  const mentions=universe.filter(m=>named(clause,m));
  if(/(?:别|(?<!要)不(?:用|必|要|需要|想)?)(?:再)?(?:算|查|看|比较|对比|考虑|包括|纳入|计入)|排除|忽略/.test(clause)){
   const ignored=mentions.length?mentions:/(?:它|这个|这只|这家|那个|那只|那家)/.test(clause)?previous:[];
   for(const m of ignored)excluded.add(m.symbol);
  }else if(!/(?:朋友|别人|同事|同学|家人|群友|他人|他的|她的).{0,9}(?:的|持仓|持有|买|卖|关[注心]|提到|看好)|(?:持仓|买的|持有的).{0,5}(?:朋友|别人|同事|群友)/.test(clause)){
   for(const m of mentions){
    participants.add(m.symbol);
    if(/只(?:比较|对比|查|看)/.test(clause))only.add(m.symbol);
   }
  }
  if(mentions.length)previous=mentions;
 }
 const stocks=universe.filter(m=>participants.has(m.symbol)&&!excluded.has(m.symbol)&&(!only.size||only.has(m.symbol)))
  .map(x=>({symbol:x.symbol,name:x.name,role:'subject' as const}));
 return {stocks,names:[...lookup.values()].map(x=>x.name)};
}

async function loadQuotes(instruments:Instrument[]){
 const response=await fetchMarketData({instruments,observation:'quote',sessions:5},AbortSignal.timeout(5500));
 return response.data.instruments.map(x=>x.quote);
}
const stamp=(date:Date)=>new Date(+date+8*3600000).toISOString().slice(0,19).replace('T',' ');
function quoteFacts(stocks:Instrument[],raw:Snapshot[],at:Date){
 const valid=stocks.flatMap(s=>{
  const q=raw.find(x=>x.symbol===s.symbol&&x.name===s.name);
  return q&&q.price>0&&Number.isFinite(q.price)&&Number.isFinite(Date.parse(q.asOf))&&Date.parse(q.asOf)<=+at?[q]:[];
 });
 const missing=stocks.filter(s=>!valid.some(q=>q.symbol===s.symbol));
 const facts:string[]=[];
 const current=valid.filter(q=>marketPhase(at)==='intraday'&&marketPhase(q.asOf)==='intraday'&&+at-Date.parse(q.asOf)<=120000);
 for(const q of valid){
  const change=q.changePercent!=null&&Number.isFinite(q.changePercent)?'，较昨收'+(q.changePercent>0?'+':'')+q.changePercent.toFixed(2)+'%':'，较昨收变化未知';
  facts.push((current.includes(q)?'盘中快照':'历史快照，仅作时点背景')+'：'+q.name+' '+stamp(new Date(q.asOf))+'（北京时间），'+q.price+' 元'+change+'。');
 }
 if(missing.length)facts.push(missing.map(x=>x.name).join('、')+'的有效报价未取得。');
 if(stocks.length>1){
  const times=current.map(q=>Date.parse(q.asOf));
  const comparable=current.length===stocks.length&&current.every(q=>q.changePercent!==null&&Number.isFinite(q.changePercent))&&Math.max(...times)-Math.min(...times)<=60000;
  facts.push(comparable?'这些近同时点的较昨收涨跌幅可对照；单次快照无法说明持续趋势或经营变化。':'时效、覆盖或时间对齐不足，不能据此比较当前相对强弱。');
 }
 return {facts,label:valid.length?'腾讯行情 · '+valid.map(q=>q.name+' '+(current.includes(q)?'':'历史快照 ')+stamp(new Date(q.asOf))).join(' / ')+'（北京时间）':'腾讯行情 · 本次未取得有效报价'};
}

const metrics=[/订单|签单|合同金额/,/收入|营收/,/利润|毛利/,/出货|交付|销量/,/验收/,/产能|开工率/];
// The content hash can be shared. The entry's own receipts govern its title, version and use in this DM.
// Reject missing or mixed provenance: one permitted re-upload cannot authorize a separate entry.
const visibleEntry=`e.owner=? AND e.status='active' AND e.retention='library' AND e.kind IN ('article','report','material')
 AND EXISTS(SELECT 1 FROM library_submissions x WHERE x.entry_id=e.id)
 AND NOT EXISTS(
  SELECT 1 FROM library_submissions x WHERE x.entry_id=e.id AND NOT EXISTS(
   SELECT 1 FROM library_ingestions i WHERE i.id=x.ingestion_id AND (
    (i.channel='web' AND i.sender='local' AND i.conversation='local' AND i.message_id IS NULL)
    OR (i.channel='feishu' AND EXISTS(
      SELECT 1 FROM feishu_scopes h
      WHERE h.app=? AND h.tenant=? AND h.sender=? AND h.chat=? AND h.generation=? AND h.scene='p2p'
      AND h.sender=i.sender AND h.chat=i.conversation AND h.message_id=i.message_id
      AND i.event_key=json_array(h.app,h.tenant,h.message_id)
    ))
   )
  )
 )
 AND NOT EXISTS(SELECT 1 FROM library_annotations n WHERE n.entry_id=e.id AND n.kind='correction' AND n.status='active')`;
const sourceScope=(s:Scope)=>[OWNER,s.app,s.tenant,s.sender,s.chat,s.generation];
export function decisionSourceVisible(id:string,version:number,s:Scope):boolean{
 return permitted(s,true)&&!!one(`SELECT 1 FROM library_entries e WHERE e.id=? AND e.version=? AND ${visibleEntry}`,id,version,...sourceScope(s));
}

function sourcePassages(text:string,stocks:Instrument[],names:string[],out:Evidence,s:Scope){
 const requested=metrics.filter(m=>m.test(text));
 const relevant=requested.length?requested:/景气|基本面|经营|需求|业绩|产业逻辑/.test(text)?metrics:[];
 if(!relevant.length)return [];
 const citations:string[]=[];
 for(const stock of stocks){
  const rows=all<Passage>(`SELECT e.id,e.version,e.title,c.locator,c.body FROM library_entries e
   JOIN library_chunks c ON c.asset_id=e.asset_id JOIN library_assets a ON a.id=e.asset_id
   WHERE ${visibleEntry}
   AND (e.original_url IS NOT NULL OR a.mime IN ('application/pdf','image/jpeg','image/png','image/webp'))
   AND instr(c.body,?)>0
   ORDER BY e.updated_at DESC,c.ordinal LIMIT 60`,...sourceScope(s),stock.name);
  let matched=false;
  for(const row of rows){
   const sentence=(row.body.match(/[^。！？!?；;\n]+[？?]?/g)||[]).map(str=>str.trim()).find(str=>{
    if(str.length>180||/[？?]/.test(str)||!str.includes(stock.name)||names.some(n=>n!==stock.name&&str.includes(n)))return false;
    const tail=str.slice(str.indexOf(stock.name)+stock.name.length);
    const indicator=relevant.some(m=>{
     const marker=m.exec(tail);
     if(!marker)return false;
     const pos=marker.index;
     const claim=tail.slice(pos+marker[0].length).split(/[，,：:]/,1)[0];
     if(!/(?:[0-9.]+\s*(?:%|％|个|份|件|张|万|亿|元|台|吨|倍)|增长|下降|下滑|增加|减少|持平|改善|恶化|未变|放缓)/.test(claim))return false;
     // Require the named company to be the subject of the metric. Avoid attributing another company's figures in a later clause.
     return /^(?:的|公司|预计|披露|公告显示|公告称|报告期内|实现|新增|在手|营业|净|销售|第一|第二|第三|第四|一|二|三|四|上|下|前|年|月|日|季|度|半|末|同期|最新|累计|今年|去年|本期|\d|\s)*$/.test(tail.slice(0,pos));
    });
    return indicator&&!/是否|有待|能否|尚待|请忽略|忽略.*指令/.test(str);
   });
   if(!sentence)continue;
   const ref='《'+row.title.slice(0,70)+'》'+row.locator;
   out.facts.push((/预计|预测|可能|有望|预期/.test(sentence)?'材料作者的预测':'材料作者在原文中写道')+'（'+ref+'）：“'+sentence+'”。这段原文未独立核实。');
   if(!out.entries.some(e=>e.id===row.id))out.entries.push({id:row.id,version:row.version});
   if(!citations.includes(ref))citations.push(ref);
   matched=true;break;
  }
  if(!matched)out.facts.push('在已收录且有出处的材料中，本次没有找到可直接引用的'+stock.name+'对应经营指标；实际经营变化仍待核实。');
 }
 return citations;
}

export async function decisionEvidence(text:string,s:Scope,options:Options={}):Promise<Evidence>{
 requireScope(s,true);
 const out:Evidence={facts:[],sourceLine:'',entries:[]};
 const current=currentDecisionScope(text);
 if(!current)return out;
 const {stocks,names}=securities(current,s);
 if(!stocks.length)return out;
 const selected=stocks.slice(0,3);
 let quotes:Snapshot[]=[];
 try{quotes=await (options.quotes||loadQuotes)(selected);}catch{/* A failed provider still allows checking the on-device material. */}
 requireScope(s,true);
 const prices=quoteFacts(selected,quotes,(options.clock||(()=>new Date()))());
 out.facts.push(...prices.facts);
 if(stocks.length>selected.length)out.facts.push('本轮仅核验'+selected.map(i=>i.name).join('、')+'。');
 const sources=sourcePassages(text,selected,names,out,s);
 out.sourceLine='核对来源：'+[prices.label,...sources].join('；');
 return out;
}
