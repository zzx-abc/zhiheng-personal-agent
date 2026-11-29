import {hasOpenVerificationIntent} from '../judgment-passages';
import {chinaDate} from '../market-data';
import {safePublicUrl} from '../security';
import {matchMaterialQuestion,questionFinding} from '../library/question-match';

type Stock={symbol:string;name:string};
export type Disclosure={id:string;title:string;date:string;url:string};
export type Inspection=
 | {status:'matched';quote:string;excerpt:string;locator:string;finding:string}
 | {status:'unmatched'}
 | {status:'unreadable';reason:string};
type ListInput={stock:Stock;from:string;to:string;signal:AbortSignal};
type InspectInput={stock:Stock;item:Disclosure;question:string;askedAt:string;signal:AbortSignal};
type Pdf={pages:{page:number;text:string}[];unreadPages:number[];totalPages:number};
const endpoint='https://www.cninfo.com.cn/new/';
const attachmentOrigin='https://static.cninfo.com.cn/';
const truncated='部分页面没有可读文字；尚未在已读部分定位到符合口径的原句。';

function validDate(value:string){
 return /^\d{4}-\d{2}-\d{2}$/.test(value)&&new Date(value+'T00:00:00Z').toJSON()?.slice(0,10)===value;
}
function verifyStock(stock:Stock){
 if(!/^(?:sz(?:00|30)|sh(?:60|68))\d{4}$/.test(stock.symbol)||!stock.name.trim()||stock.name.length>30)throw Error('公告跟进需要已核实的沪深A股代码和简称。');
}
async function limitedBody(response:Response,limit:number){
 const reader=response.body?.getReader();
 if(!reader)throw Error('公开公告来源返回了空响应。');
 const chunks:Uint8Array[]=[];
 let length=0;
 try{
  while(true){
   const {done,value}=await reader.read();
   if(done)break;
   length+=value.length;
   if(length>limit){await reader.cancel();throw Error('响应超过本轮读取上限。');}
   chunks.push(value);
  }
 }finally{reader.releaseLock();}
 return Buffer.concat(chunks,length);
}
async function post(route:string,fields:Record<string,string>,signal:AbortSignal,transport:typeof fetch){
 const response=await transport(endpoint+route,{method:'POST',body:new URLSearchParams(fields),headers:{Accept:'application/json'},
  redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
 if(!response.ok){await response.body?.cancel();throw Error('巨潮公告查询暂不可用（HTTP '+response.status+'）。');}
 return JSON.parse((await limitedBody(response,1024*1024)).toString('utf8'));
}
// Only an explicit public security code is sent to the issuer directory.
export async function issuerByCode(symbol:string,signal:AbortSignal,transport:typeof fetch=fetch):Promise<Stock|null>{
 if(!/^(?:sz(?:00|30)|sh(?:60|68))\d{4}$/.test(symbol))return null;
 const code=symbol.slice(2);
 const rows=await post('information/topSearch/query',{keyWord:code,maxNum:'8'},signal,transport);
 if(!Array.isArray(rows))return null;
 const matches=rows.filter(row=>row?.code===code&&row.category==='A股'&&row.delisted==='false'&&
  typeof row.zwjc==='string'&&row.zwjc.trim().length>=2&&row.zwjc.length<=12);
 return matches.length===1?{symbol,name:matches[0].zwjc.trim()}:null;
}
// Only used after the person asks to verify the displayed, editable issuer names.
export async function issuerByShortName(name:string,signal:AbortSignal,transport:typeof fetch=fetch):Promise<Stock|null>{
 if(!/^[A-Za-z0-9*\u3400-\u9fff]{2,12}$/.test(name))return null;
 const rows=await post('information/topSearch/query',{keyWord:name,maxNum:'12'},signal,transport);
 if(!Array.isArray(rows))return null;
 const exact=rows.filter(x=>x?.zwjc===name&&x.category==='A股'&&x.delisted==='false'&&/^(?:00|30|60|68)\d{4}$/.test(x.code));
 if(exact.length!==1)return null;
 const {code}=exact[0];return {name,symbol:(code.startsWith('6')?'sh':'sz')+code};
}
function pdfAddress(date:string,id:string){
 return attachmentOrigin+'finalpage/'+date+'/'+id+'.PDF';
}
function validDisclosure(item:Disclosure){
 return validDate(item.date)&&/^\d{6,18}$/.test(item.id)&&safePublicUrl(item.url)&&item.url.toLowerCase()===pdfAddress(item.date,item.id).toLowerCase();
}
export async function listDisclosures({stock,from,to,signal}:ListInput,transport:typeof fetch=fetch):Promise<{items:Disclosure[];complete:boolean}>{
 verifyStock(stock);
 if(!validDate(from)||!validDate(to)||from>to)throw Error('公告查询期间无效。');
 const code=stock.symbol.slice(2);
 const candidates=await post('information/topSearch/query',{keyWord:code,maxNum:'8'},signal,transport);
 const exact=Array.isArray(candidates)?candidates.filter(x=>x?.code===code&&x.zwjc===stock.name&&x.category==='A股'&&x.delisted==='false'&&/^[a-z0-9]{3,30}$/i.test(x.orgId)):[];
 if(exact.length!==1)throw Error('巨潮返回的证券代码和简称无法唯一核对。');
 const orgId=exact[0].orgId,items=new Map<string,Disclosure>();
 let advertised:number|undefined,complete=true;
 for(let page=1;page<=3;page++){
  const result=await post('hisAnnouncement/query',{pageNum:String(page),pageSize:'30',column:stock.symbol.startsWith('sz')?'szse':'sse',
   tabName:'fulltext',stock:code+','+orgId,seDate:from+'~'+to},signal,transport);
  if(!result||!Number.isSafeInteger(result.totalAnnouncement)||result.totalAnnouncement<0||typeof result.hasMore!=='boolean'||
   !(Array.isArray(result.announcements)||(result.announcements===null&&result.totalAnnouncement===0)))throw Error('公告目录格式异常，无法确认本次覆盖。');
  if(advertised!==undefined&&advertised!==result.totalAnnouncement)complete=false;
  advertised=result.totalAnnouncement;
  for(const row of result.announcements||[]){
   if(row?.secCode!==code||row.secName!==stock.name||row.orgId!==orgId)throw Error('公告目录的发行人信息与受托证券不符。');
   const date=typeof row.announcementTime==='number'&&Number.isFinite(new Date(row.announcementTime).getTime())?chinaDate(new Date(row.announcementTime)):'';
   const item:Disclosure={id:String(row.announcementId||''),date,title:typeof row.announcementTitle==='string'?row.announcementTitle.trim():'',url:attachmentOrigin+row.adjunctUrl};
   if(!validDisclosure(item)||date<from||date>to||!item.title||item.title.length>500){complete=false;continue;}
   items.set(item.id,item);
  }
  if(!result.hasMore)return {items:[...items.values()],complete:complete&&items.size===advertised};
 }
 return {items:[...items.values()],complete:false};
}

const accountingReport=/(?:第?[一二三四1234]季度|[一二三四]季|半年度|年度)报告(?:全文|摘要)?(?:[（(].*?[）)])?$/;
const thirdParty=/问询|审核|核查|鉴证|评估|审计报告|律师|保荐|独立财务顾问|草案|模拟|测算|业绩预告|预测/;

function pageExcerpt(text:string,quote:string){
 const at=text.indexOf(quote);
 if(at<0)return quote;
 const end=at+quote.length;
 // Include only complete nearby sentences. A cut-off new table or a different
 // financial metric makes the cited passage harder to understand on a phone.
 const startSection=/(?:^|[。！？])([^。！？]{1,115}[。！？])\s*$/u.exec(text.slice(0,at));
 const previous=startSection?.[1];
 const start=previous&&at>0?text.lastIndexOf(previous,at):at;
 const after=text.slice(end,end+200);
 const next=/^([。！？]?\s*(?![（(]\s*\d)(?:(?:本?公司|截至|其中|因此|此外|主要|报告期)[^。！？]{1,145}[。！？]))/u.exec(after)?.[1];
 return text.slice(start<0?at:start,end+(next?.length??(/^[。！？]/u.test(after)?1:0)));
}

// A quarterly filing may say “公司” instead of the short stock name. Only bind
// it inside the issuer's own financial analysis, with identity on the cover.
// Use normalized text for matching but map the actual quote back to PDF text.
function managementFigures(item:Disclosure,stock:Stock,page:{page:number;text:string},question:string,askedAt:string):Inspection|null{
 if(!accountingReport.test(item.title)||thirdParty.test(item.title))return null;
 const offsets:number[]=[];
 let compact='';
 for(let i=0;i<page.text.length;i++)if(!/\s/.test(page.text[i])){offsets.push(i);compact+=page.text[i];}
 const section=/主要会计数据和财务指标发生变动的情况及原因|经营情况讨论与分析|管理层讨论与分析|主要经营情况/u.exec(compact);
 if(!section)return null;
 const sectionStart=section.index+section[0].length;
 const outsideIssuerContext=(index:number)=>index<sectionStart||/标的公司|拟收购|被收购|目标公司|子公司.{0,8}(?:经营|财务|业绩)|分部.{0,8}(?:资料|数据)|客户.{0,12}(?:经营|案例)|同业比较|预测|模拟|预计|假设|下述为往年|上期原话|[“「]/.test(compact.slice(sectionStart,index));
 const sourceText=(index:number,length:number)=>page.text.slice(offsets[index],offsets[index+length-1]+1);
 const locator='PDF 物理第 '+page.page+' 页';
 const afterIssuer=question.split(stock.name);
 if(afterIssuer.length===2&&hasOpenVerificationIntent(question)&&/^(?:的)?(?:在手|部分|现有|已签)?订单.{0,12}(?:交付|交货|兑现|履约|验收)/.test(afterIssuer[1])&&
  !/[年月日季%％\d]|比例|金额|同比|环比|具体合同|客户|子公司|供应商|不再|不要|不用|假设|如果|转述|[“「]/.test(question)){
  // A stated delivery difficulty addresses a different question from order volume.
  // Only report what management explicitly says about its own orders in prose.
  const delivery=/(?:^|[。！？；])((?:此外[，,])?(?:受[^。！？；：“”]{1,30}影响[，,])?(?:短期内|当前|目前|报告期内)?(?:本公司|公司)(?:部分|个别)?订单(?:的)?(?:交付|交货|履约)(?:存在(?:一定)?压力|面临(?:一定)?压力|出现(?:了)?延期|发生(?:了)?延迟)[。])/gu;
  for(const m of compact.matchAll(delivery)){
   const index=m.index+m[0].length-m[1].length;
   const following=compact.slice(index+m[1].length).split(/[。！？；]/,1)[0];
   if(outsideIssuerContext(index)||/^(?:此|该|这|上述|以上|前述|有关|目前|现已).{0,30}(?:假设|预测|测算|模拟|传闻|不实|未经核实|尚未核实|不准确|不代表|并非|不成立|已经解决|已解决|不再存在|去年|往年|上年度)/.test(following))continue;
   const quote=sourceText(index,m[1].length),pressure=m[1].includes('压力');
   const scope=/公司(?:部分|个别)订单/.test(m[1])?'部分订单':'订单';
   const finding=pressure?'公司在这份公告中提到'+scope+'交付有压力。原句没有说明哪些订单已经延期，也没有给出已确认的收入。':'公司在这份公告中披露了'+scope+'履约延迟。原句没有给出受影响的金额或已经确认的收入。';
   return {status:'matched',quote,locator,excerpt:pageExcerpt(page.text,quote),finding};
  }
 }
 // Deliberately handle one supported, explicit amount and comparable change;
 // never infer units or columns from the position of a number on the page.
 const figure=/(?:^|[。；]|[（(]\d+[）)])((20\d{2}年)(前三季度|上半年|全年|第?[一二三四]季度|1[-—至](?:3|6|9|12)月)[，,]?(?:本公司|公司)(?:实现)?(?:营业收入|营收|在手订单(?:金额|总额)?|新签订单(?:金额|总额)?|归母净利润|净利润|回款金额)(?:达到|达|为|约为)?[\d,]+(?:\.\d+)?(?:亿|万)?元[，,](?:同比|环比)(?:增长|增加|下降|下滑|上升|减少)\d+(?:\.\d+)?[%％])(?=。|[，,](?:主要原因|系|主要系))/gu;
 for(const m of compact.matchAll(figure)){
  const index=m.index+m[0].length-m[1].length;
  if(outsideIssuerContext(index))continue;
  const tail=compact.slice(index+m[1].length).split(/[。！？]/).slice(0,2).join('。').slice(0,350);
  if(/预测|预计|假设|模拟|测算值|未经核实|可能有误|数据有误|非本公司/.test(tail))continue;
  const range=m[3].match(/^1[-—至](3|6|9|12)月$/);
  const period=range?({'3':'第一季度','6':'上半年','9':'前三季度','12':'全年'} as Record<string,string>)[range[1]]:m[3];
  const normalized=m[1].replace(m[2]+m[3],m[2]+period).replace(/本?公司/,stock.name);
  const match=matchMaterialQuestion([{id:'delegation',text:question,createdAt:askedAt,subjects:[stock.name]}],
   {id:item.id,title:item.title,createdAt:item.date+'T23:59:59.999+08:00',chunks:[{id:'page',locator,body:normalized}]});
  if(!match)continue;
  const quote=sourceText(index,m[1].length);
  return {status:'matched',finding:questionFinding(match),quote,locator,excerpt:pageExcerpt(page.text,quote)};
 }
 return null;
}

export function inspectDisclosureText({stock,item,question,askedAt}:Omit<InspectInput,'signal'>,pdf:Pdf):Inspection{
 // This function runs on an explicitly delegated, issuer-bound concern. A short
 // clarification such as “在手订单” is an instruction to inspect that measure.
 // Only the local lookup string receives an intent prefix; receipts keep the user's exact words.
 if(!question.includes(stock.name))return {status:'unmatched'};
 if(!hasOpenVerificationIntent(question))question='我想核实'+question;
 const cover=pdf.pages.find(p=>p.page===1)?.text.replace(/\s/g,'')||'';
 const code=stock.symbol.slice(2);
 const asked=Date.parse(askedAt),disclosed=Date.parse(item.date+'T23:59:59.999+08:00');
 if(!Number.isFinite(asked)||!Number.isFinite(disclosed)||asked>=disclosed)return {status:'unmatched'};
 // These PDFs can describe an appraisal target, customer or auditor's scenario.
 if(/核查意见|审计报告|鉴证报告|评估报告|法律意见|独立财务顾问|交易草案|问询函/.test(item.title))return {status:'unmatched'};
 const printedCode=cover.match(/(?:证券|股票)代码[：:]?(\d{6})(?!\d)/)?.[1];
 const printedName=cover.match(/(?:证券|股票)简称[：:]([^：:，,。；;]{1,40}?)(?=公告(?:编号|代码)|编号[：:]|[，,。；;]|$)/)?.[1];
 const exactIssuer=printedCode===code&&printedName===stock.name;
 // An attached third-party opinion or wrongly titled file cannot silently stand in for the issuer.
 if(!exactIssuer)return {status:'unreadable',reason:'正文首页未能同时核对发行人代码和证券简称。'};
 for(const page of pdf.pages){
  const reported=managementFigures(item,stock,page,question,askedAt);
  if(reported)return reported;
 }
 const prior={id:'delegation',text:question,createdAt:askedAt,subjects:[stock.name]};
 const title=/业绩预告|盈利预测|业绩预测/.test(item.title)?item.title+'（业绩指引）':item.title;
 const match=matchMaterialQuestion([prior],{id:item.id,title,createdAt:item.date+'T23:59:59.999+08:00',
  chunks:pdf.pages.map(p=>({id:String(p.page),locator:'PDF 物理第 '+p.page+' 页',body:p.text}))});
 if(match){
  const page=pdf.pages.find(p=>String(p.page)===match.chunkId)!;
  return {status:'matched',quote:match.quote,finding:questionFinding(match),locator:match.locator,excerpt:pageExcerpt(page.text,match.quote)};
 }
 return pdf.unreadPages.length||!pdf.pages.length?{status:'unreadable',reason:truncated}:{status:'unmatched'};
}

// Shared by disclosure follow-ups and strategy evidence. Only canonical CNINFO attachments
// use the larger PDF budget; redirects, response size and magic bytes are checked here.
export async function readDisclosurePdf(url:string,signal:AbortSignal,transport:typeof fetch=fetch){
 const match=/^https:\/\/static\.cninfo\.com\.cn\/finalpage\/(\d{4}-\d{2}-\d{2})\/(\d{6,18})\.PDF$/i.exec(url);
 if(!match||!validDisclosure({url,date:match[1],id:match[2],title:''}))throw Error('公告附件地址与披露编号、日期不符。');
 const response=await transport(url,{redirect:'error',signal});
 if(!response.ok){await response.body?.cancel();throw Error('巨潮公告正文暂不可用（HTTP '+response.status+'）。');}
 if(Number(response.headers.get('content-length'))>15*1024*1024){await response.body?.cancel();throw Error('公告超过15MB，本轮没有读取正文。');}
 const bytes=await limitedBody(response,15*1024*1024);
 if(!bytes.subarray(0,5).equals(Buffer.from('%PDF-')))throw Error('公告附件未返回可辨认的 PDF 原文。');
 return bytes;
}

export async function inspectDisclosure(input:InspectInput,transport:typeof fetch=fetch):Promise<Inspection>{
 verifyStock(input.stock);
 if(!validDisclosure(input.item))throw Error('公告附件地址与披露编号、日期不符。');
 const signal=AbortSignal.any([input.signal,AbortSignal.timeout(42000)]);
 try{
  const bytes=await readDisclosurePdf(input.item.url,signal,transport);
  const {pdfText}=await import('../library/parse');
  const pages=await pdfText(bytes,signal);
  return inspectDisclosureText(input,pages);
 }catch(error){
  signal.throwIfAborted();
  if(error instanceof Error&&/公告超过15MB|公告附件未返回/.test(error.message))return {status:'unreadable',reason:error.message};
  if(error instanceof Error&&/超过本轮读取上限|PDF解析/.test(error.message))return {status:'unreadable',reason:'PDF超出读取上限、加密或文字层解析失败。'};
  throw error;
 }
}
