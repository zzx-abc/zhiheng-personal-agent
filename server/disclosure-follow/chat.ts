import {createHash} from 'node:crypto';
import {one,type Run} from '../db';
import {permitted,type Scope} from '../feishu/unified-store';
import {securities} from '../feishu/decision-evidence';
import {recordTurn} from '../feishu/judgment-chat';
import {openInvestmentQuestion} from '../judgment-passages';
import {oneMetric} from '../library/question-match';
import {createFollow,getFollow,listFollows,changeFollow,deleteFollow,requestFollowCheck,followForMessage,type FollowView} from './service';

type Check = {id:string;mode:'task'|'status'|'evidence';hash:string;notice?:string};
export type DisclosureReply={text:string;entryIds:string[];disclosureView?:Check[];disclosureClarify?:'stock'|'metric';disclosurePick?:'status'|'evidence'};
const reply=(text:string):DisclosureReply=>({text,entryIds:[]});
const stateLabel={active:'跟进中',paused:'已暂停',stopped:'已停止'};
const bareId=/\bF-[a-f\d]{8}\b/ig;
const chinaTime=(at:string)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(at));

function fingerprint(v:FollowView,mode:Check['mode']){
 const facts:unknown[]=[v.id,v.stock,v.question,v.state];
 if(mode==='evidence')facts.push(v.lastFinding);
 if(mode==='status')facts.push(v.lastCheck,v.lastFinding,v.nextAt,v.checking);
 return createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}
function show(text:string,v:FollowView,mode:Check['mode']='task',notice?:string):DisclosureReply{
 return {...reply(text),disclosureView:[{id:v.id,mode,hash:fingerprint(v,mode),notice}]};
}
export function disclosureReplyCurrent(s:Scope,r:Pick<DisclosureReply,'disclosureView'>){
 if(!permitted(s,true))return false;
 return (r.disclosureView||[]).every(c=>{
  const v=c.notice?followForMessage(s,c.notice):getFollow(s,c.id);
  return v?.id===c.id&&fingerprint(v,c.mode)===c.hash;
 });
}
const scopeWhere="h.app=? AND h.tenant=? AND h.sender=? AND h.chat=? AND h.generation=? AND h.scene='p2p'";
const identity=(s:Scope)=>[s.app,s.tenant,s.sender,s.chat,s.generation] as const;

// An implicit reply is eligible only when the immediately preceding turn in this thread
// was actually delivered. A quoted bot reply can survive a new thread or day.
function previous(run:Run,s:Scope,parent:string|null){
 const prior=one<{id:string;result:string|null}>(`SELECT r.id,r.result FROM runs r JOIN feishu_scopes h ON h.run_id=r.id
  WHERE ${scopeWhere} AND r.rowid<(SELECT rowid FROM runs WHERE id=?)
  AND ${parent?'EXISTS(SELECT 1 FROM feishu_replies p WHERE p.run_id=r.id AND p.message_id=? AND p.chat=h.chat)':
    "h.thread=? AND julianday(?) - julianday(r.created_at) BETWEEN 0 AND (30.0/1440)"}
  ORDER BY r.rowid DESC LIMIT 1`,...identity(s),run.id,...(parent?[parent]:[s.thread,run.created_at]));
 if(!prior?.result||!one(`SELECT 1 FROM feishu_replies p JOIN runs r ON r.id=p.run_id WHERE p.run_id=? AND r.status='succeeded' AND p.chat=?
  AND p.created_at<=? AND (? IS NULL OR p.message_id=?)`,prior.id,s.chat,run.created_at,parent,parent))return null;
 return {id:prior.id,saved:JSON.parse(prior.result).feishu as DisclosureReply & {judgment?:boolean}};
}
function original(s:Scope,id:string){
 return one<{content:string}>(`SELECT r.content FROM records r JOIN judgment_turns t ON t.record_id=r.id
  JOIN feishu_scopes h ON h.run_id=t.run_id JOIN feishu_inbox i ON i.run_id=t.run_id
  WHERE r.id=? AND r.role='user' AND r.kind='message' AND ${scopeWhere} AND i.message_id=h.message_id
  AND i.content!='{}' AND NOT EXISTS(SELECT 1 FROM memories WHERE source_id=r.id AND status='withdrawn')
  AND NOT EXISTS(SELECT 1 FROM judgment_corrections WHERE record_id=r.id)
  AND NOT EXISTS(SELECT 1 FROM record_context c JOIN records x ON c.record_id=x.id WHERE c.parent_id=r.id AND x.kind='correction')`,id,...identity(s))?.content;
}

function delegated(text:string){
 return /公告|定期报告|季报|年报|财报|半年报/.test(text)&&
  /(?:后面|以后|之后|今后|往后|持续|定期|每天|出了|有新|有相关|一有|一旦|后续|有.{0,5}公告|新公告)|(?:跟进|跟踪|订阅|监控|盯).{0,24}(?:公告|定期报告|季报|财报)/.test(text)&&
  /帮我|替我|给我|提醒我|通知我|告诉我|发我|推送|请.{0,10}(?:跟进|跟踪|盯|看)|开启.{0,4}(?:跟进|跟踪|订阅)|订阅.{0,20}公告/.test(text);
}
const blocked=/https?:\/\/|转发|转述|摘录|收藏|帮我收|只(?:想)?(?:了解|记录|记下)|(?:不要|不必|不用|不想|无需|别).{0,12}(?:跟|盯|查|看|提醒|推送|通知|自动)|(?:假设|假如|举例|演示|模拟|比方|如果我说)|[“”「」"‘’]|(?:朋友|同事|群里|作者|别人|他|她)(?:刚才|刚刚)?(?:说|问|想|要|希望)|能否设置|怎么(?:设置|实现|订阅|开启)|可不可以.{0,10}这个功能/;
const market=/股价|涨停|跌停|涨幅|买入|卖出|止损|开仓|减仓|到价|限价|跌破|分时|[ERP]-[0-9a-f]+/i;
const listing=/^(?:我的公告(?:跟进|跟踪|委托)|(?:查看|列出)(?:我的|所有)?公告(?:跟进|跟踪|委托)|我让你(?:跟进|跟踪)了哪些公告)[？?。]?$/;
const metricPrompt='你想从公告里核实哪项经营变化？例如在手订单、营业收入或经营现金流。';
const stockPrompt='你要跟进哪一家公司的公告？请给出证券简称或代码。';

function questionPart(text:string){
 // Keep verbatim words (including period, threshold, and comparison). Drop a separate logistics clause.
 const parts=text.match(/[^。！？!?；;\n]+[。！？!?；;]?/gu)||[];
 const relevant=parts.filter(p=>oneMetric(p));
 return relevant.length===1&&oneMetric(text)?relevant[0].trim():null;
}
function startFollow(run:Run,s:Scope,text:string,prior:ReturnType<typeof previous>,parent:string|null){
 const clarification=prior?.saved.disclosureClarify;
 const fromEarlier=prior&&original(s,prior.id);
 const resolved=clarification?securities(text,s).stocks:[];
 const stockAnswer=text.trim().replace(/^(?:是|就看|就|选|代码)\s*/,'').replace(/(?:吧|这家)?[。.]?$/,'').trim().toLowerCase();
 const namesOneStock=resolved.length===1&&[resolved[0].name,resolved[0].symbol,resolved[0].symbol.slice(2)].includes(stockAnswer);
 const metricAnswer=clarification==='metric'&&!!questionPart(text)&&!resolved.length&&!/那算了|算了|换个话题|是什么意思|如何定义|不看|不关心|不再|不是在|不想/.test(text)
  &&(/^(?:就看|我想看|我想核实|核实|只看|看|想知道)?(?:20\d{2}年?)?(?:[前第一二三四季度半年]+)?(?:在手|新签|新增|国内|海外|归母|扣非|经营|营业|应收|现金|销售)?(?:订单|收入|营收|净利润|毛利率|现金流|回款)/.test(text));
 const completing=!!(clarification&&fromEarlier&&delegated(fromEarlier)&&text.length<100&&
  (clarification==='stock'?namesOneStock:metricAnswer));
 if(!completing&&!delegated(text))return null;
 if(blocked.test(text)||market.test(text))return null;
 if(/(?:只在|只有|仅在|等到|一旦|若|如果).{0,40}(?:超过|高于|低于|达到|增长|下降|翻倍|连续).{0,25}(?:才|就)?(?:提醒|通知|推送)|(?:超过|高于|低于|达到).{0,12}(?:才|再)(?:提醒|通知|推送)/.test(text)){
  return reply('这条委托要求达到指定条件后才提醒。公告跟进目前只能核对披露中的证据。此次未开启。');
 }
 if(/每(?:半?小时|半个小时|周|星期|个月|月|\d+分钟)|仅今天|只查今天|只查一次|只提醒一次|(?:早上|早晨|上午|中午|晚上|下午|每天)\s*[一二三四五六七八九十\d]+(?:点|[：:])|(?:发|推送|转发)(?:到|给)(?:群|别人|同事)/.test(text)){
  return reply('公告跟进目前每天北京时间 19:30 检查，结果发到本人私聊。这次指定的时间或接收位置无法执行，尚未开启。');
 }
 let seed=text,origin:{recordId:string;quote:string}|undefined;
 let stocks=securities(text,s).stocks;
 let question=questionPart(text);
 if(completing&&prior&&fromEarlier){
  if(clarification==='stock'){question=questionPart(fromEarlier);if(question)origin={recordId:prior.id,quote:question};}
  else {stocks=securities(fromEarlier,s).stocks;origin={recordId:prior.id,quote:fromEarlier};}
  seed=fromEarlier;
 }else if(!question&&parent&&prior?.saved.judgment&&fromEarlier){
  const historical=openInvestmentQuestion(fromEarlier);
  const named=historical?securities(historical,s).stocks:[];
  if(historical&&oneMetric(historical)&&named.length===1){
   if(stocks.length&&(!stocks.some(x=>x.symbol===named[0].symbol)||stocks.length>1))return reply('这次点名的公司和所回复的问题不一致。你要跟进哪家公司的哪一项变化？');
   stocks=named;question=historical;origin={recordId:prior.id,quote:historical};
  }
 }
 if(!stocks.length&&!question&&parent)return reply('没有找到这条回复对应的有效经营问题。你希望跟进哪家公司的哪项变化？');
 if(stocks.length!==1||!question){
  if(!completing)recordTurn(run,text,'message');
  const need=stocks.length!==1?'stock':'metric';
  if(completing)return reply('还需要一个明确的核对对象。请合在一句里说，例如“以后帮我看江丰电子的公告，有在手订单变化提醒我”。');
  return {...reply(need==='stock'?stockPrompt:metricPrompt),disclosureClarify:need} as DisclosureReply;
 }
 if(seed.length>1500||question.length>500)return reply('这条委托涉及的内容较多。你希望我先看哪家公司、哪一项经营变化？');
 const v=createFollow(s,{stock:{symbol:stocks[0].symbol,name:stocks[0].name},question,origin},run.id);
 return show(`${v.stock.name} · ${v.id} · ${stateLabel[v.state]}\n核对问题：${v.question}\n首次检查登记已有公告。此后每天北京时间 19:30 检查新增披露，找到回应这个问题的原文时发到本私聊。\n回复“跟进到哪了”可查进度，“暂停”可暂停。`,v);
}

const actionWords=[
 ['evidence',/^(?:看(?:看)?(?:依据|原文|证据|来源)|查看(?:依据|原文|证据|来源))$/],
 ['answer',/^(?:这(?:份公告|条|次)?(?:回答|解决)了我原来的问题吗|这和我(?:之前|原来)的问题有什么关系|那这说明什么)$/],
 ['status',/^(?:查看|状态|进度|公告跟进状态|公告跟进进度|跟进到哪(?:了|一步了)|查得怎样了|有进展吗|进展怎么样|最近检查(?:了什么|结果)?|上次查到什么|看进度)$/],
 ['check',/^(?:现在|立即|马上|再)?(?:检查(?:一次|一下)?|查一次公告|查一下公告|检查公告|查一次|查一下)$/],
 ['pause',/^(?:暂停(?:一下)?|先暂停|先别跟了|先不跟了)$/],
 ['resume',/^(?:恢复(?:跟进)?|重新启用|重新开始跟进)$/],
 ['stop',/^(?:结束|停止|取消)(?:跟进|委托)?$|^不用再跟了$/],
 ['delete',/^删除(?:这个)?(?:跟进|委托)?(?:\s*确认)?$/],
] as const;
function deal(s:Scope,v:FollowView,op:string,text:string,notice?:string){
 const name=v.stock.name+' · '+v.id;
 if(op==='delete'){
  if(!/确认\s*[。!！]?\s*$/.test(text))return show('删除会清除本机委托及检查证据。要删除这项，发送“删除 '+v.id+' 确认”。',v);
  return reply(deleteFollow(s,v.id)?'已删除这项公告委托和本机检查记录。':'这项公告委托已不存在。');
 }
 if(op==='pause'||op==='resume'||op==='stop'){
  if(v.state==='stopped'&&op!=='stop')return show(name+' 已停止。需要继续时，请重新提出公告委托。',v);
  const newState=op==='pause'?'paused':op==='resume'?'active':'stopped';
  const changed=changeFollow(s,v.id,newState);
  return show(name+' · '+(newState==='active'?'已恢复每日检查':stateLabel[newState]),changed);
 }
 if(op==='check'){
  if(v.state!=='active')return show(name+' · '+stateLabel[v.state]+'。仅运行中的委托可安排检查。',v);
  const view=requestFollowCheck(s,v.id);
  return show(name+' · 已安排本机后台检查。可回复“跟进到哪了”查看结果。',view);
 }
 if(op==='evidence'||op==='answer'){
  const f=v.lastFinding;
  if(!f)return show([name,v.lastCheck?.summary||'首次检查尚未完成。','目前还没有能引用的公告正文。'].join('\n'),v,'evidence',notice);
  if(op==='answer')return show(['你要核对的是“'+v.question+'”。',f.finding,'依据位于'+f.title+'的'+f.locator+'。'].join('\n'),v,'evidence',notice);
  // Surround the exact contiguous quote and preserve its original punctuation. Never substitute an unrelated paragraph.
  const i=f.excerpt.indexOf(f.quote);
  const excerpt=i<0?f.quote:f.excerpt.slice(Math.max(0,i-180),i+f.quote.length+240);
  return show([f.date+' · '+f.title+' · '+f.locator,excerpt,f.url].join('\n'),v,'evidence',notice);
 }
 const lines=[name+' · '+stateLabel[v.state],'你交代核对的是「'+v.question+'」'];
 if(v.lastCheck)lines.push('最近检查 '+chinaTime(v.lastCheck.at)+'（北京时间）\n'+v.lastCheck.summary);
 else lines.push('首次检查尚未完成。');
 if(v.lastFinding)lines.push('最近的依据 · '+v.lastFinding.date+' '+v.lastFinding.title+'。回复“看依据”可查看。');
 if(v.state==='active'&&v.nextAt){
  if(v.checking)lines.push('本轮正在检查，结果尚未返回。');
  else if(Date.parse(v.nextAt)<Date.now()-60000)lines.push('原定 '+chinaTime(v.nextAt)+'（北京时间）的检查仍待执行。');
  else lines.push('下次安排 '+chinaTime(v.nextAt)+'（北京时间）。');
 }
 return show(lines.join('\n'),v,'status');
}
type ReadOp='status'|'evidence';
const progressWords=/进展|进度|到哪|(?:现在|最近|后来)?(?:怎样|怎么样|如何)|结果|有更新|查到什么/;
const evidenceWords=/依据|证据|原文|来源/;
const selectionQualifiers=[/在手|存量|未交付/,/新签|新增|新接/,/同比/,/环比/,/归母/,/扣非/];
function recallFollow(s:Scope,text:string,pick?:DisclosureReply):DisclosureReply|null{
 const clean=text.trim().replace(/[？?。！!]+$/,'');
 if(/暂停|停止|删除|取消|恢复|重启|立即检查|现在检查|[“”「」"]|转发|同事说|朋友说|^如果|^假设/.test(clean))return null;
 let op:ReadOp,descriptor:string;
 if(pick?.disclosurePick){
  if(clean.length>35||/[，,。！？?!]/.test(clean))return null;
  op=pick.disclosurePick;descriptor=clean.replace(/^(?:就看|就|是|选)\s*/,'').replace(/(?:那一项|那项|这项|吧)$/,'');
 }else{
  // Only an explicit reference to a past personal assignment can open the task register.
  const ref=/^(?:帮我看看[，,]?)?(?:我(?:上次|之前|前几天|先前|原先|此前|当时|昨天|前天)?|上次我?|之前我?)(?:让|请|托付给|交代|委托|拜托)你(?:帮我)?(?:盯(?:着)?|跟(?:进|踪|着)?|接着看|看|留意)(?:的|一下)?/.exec(clean);
  if(!ref||!/(?:公告|定期报告|季报|年报)/.test(clean))return null;
  if(!evidenceWords.test(clean)&&!progressWords.test(clean))return null;
  op=evidenceWords.test(clean)?'evidence':'status';
  const rest=clean.slice(ref[0].length);
  // Read both sides of punctuation: “那项公告，甲公司有进展吗” names the issuer after the comma.
  descriptor=rest.replace(/公告|定期报告|季报|年报/g,'')
   .replace(/进展怎么样|进度怎么样|(?:查到|找到|有(?:没有)?)(?:了)?(?:什么|哪些|啥)?(?:新)?(?:进展|更新|证据|依据|原文|结果)|(?:依据|证据|原文|来源)(?:在哪里|在哪|是什么|呢)?|(?:跟进)?到哪(?:一步)?|(?:怎么样|怎样|如何)|进展|进度|结果/g,'')
   .replace(/现在|最近|后来|目前|给我看看|我想看看|能看一下吗|[，,？?！!。]|[吗呢了]$/g,'').trim();
 }
 const rows=pick?.disclosureView?pick.disclosureView.flatMap(c=>getFollow(s,c.id)||[]):listFollows(s);
 const {stocks}=securities(descriptor,s);
 const names=new Map(stocks.map(m=>[m.symbol,m]));
 for(const v of rows)if(descriptor.includes(v.stock.name)||descriptor.includes(v.stock.symbol.slice(2)))names.set(v.stock.symbol,{...v.stock,role:'subject'});
 const metric=oneMetric(descriptor);
 let remainder=descriptor;
 for(const v of names.values())for(const part of [v.name,v.symbol,v.symbol.slice(2)])remainder=remainder.replaceAll(part,'');
 if(metric)remainder=remainder.replace(metric.pattern,'');
 for(const q of selectionQualifiers)remainder=remainder.replace(q,'');
 remainder=remainder.replace(/这个|那个|那份|那项|那条|这家|那家|公司|披露|这次|上次|相关|的|里的|里|那|这|情况|变化|金额|数量|问题|有啥|有什么|呢|\s/g,'');
 if(pick&&(!names.size&&!metric||remainder))return null; // a short unrelated message continues to the normal chat
 if(remainder||names.size>1)return reply('你要查看哪一家公司的哪项公告委托？');
 const matched=rows.filter(v=>(!names.size||names.has(v.stock.symbol))&&(!metric||oneMetric(v.question)?.name===metric.name)&&
  selectionQualifiers.every(q=>!q.test(descriptor)||q.test(v.question)));
 if(!matched.length)return reply('在本私聊没有找到符合这个描述的公告委托。');
 if(matched.length===1)return deal(s,matched[0],op,text);
 const visible=matched.slice(0,8);
 return {text:'你指哪一项公告委托？可以回公司名、指标或编号。\n'+visible.map(v=>v.stock.name+' · '+v.question.slice(0,58)+' · '+v.id).join('\n'),
  entryIds:[],disclosurePick:op,disclosureView:visible.map(v=>({id:v.id,mode:'task',hash:fingerprint(v,'task')}))};
}
export function routeDisclosureFollow(run:Run,s:Scope,text:string,parent:string|null):DisclosureReply|null{
 if(!permitted(s,true)||!text.trim()||text.length>3000)return null;
 if(listing.test(text)){
  const rows=listFollows(s);
  if(!rows.length)return reply('目前没有可查看的公告委托。');
  const visible=rows.slice(0,12);
  return {text:visible.map(v=>v.stock.name+' · '+v.id+' · '+stateLabel[v.state]+'\n'+v.question).join('\n\n'),entryIds:[],
   disclosureView:visible.map(v=>({id:v.id,mode:'task',hash:fingerprint(v,'task')}))};
 }
 const ids=[...new Set((text.match(bareId)||[]).map(x=>'F-'+x.slice(2).toLowerCase()))];
 const words=text.replace(bareId,'').trim().replace(/[。！!?？]+$/,'').trim();
 const op=actionWords.find(([,r])=>r.test(words))?.[0]||(!words&&ids.length?'status':null);
 if(!ids.length&&!parent){const recalled=recallFollow(s,text);if(recalled)return recalled;}
 if(!op&&!delegated(text)&&(!parent&&text.length>100||blocked.test(text)||market.test(text)))return null;
 // Normal questions carry on to existing research, radar, collection or judgment handlers.
 const prior=previous(run,s,parent);
 if(prior?.saved.disclosurePick&&!op&&!ids.length){const selected=recallFollow(s,text,prior.saved);if(selected)return selected;}
 if(prior?.saved.disclosurePick&&op==='status'&&!words&&ids.length===1&&prior.saved.disclosureView?.some(c=>c.id===ids[0])){
  const v=getFollow(s,ids[0]);return v?deal(s,v,prior.saved.disclosurePick,text):reply('这项委托已移除或当前无法访问。');
 }
 if(op){
  if(ids.length>1)return reply('请指定一个公告跟进编号。');
  if(op==='delete'&&ids.length===1&&/确认\s*[。!！]?\s*$/.test(text))return reply(deleteFollow(s,ids[0])?'已删除这项公告委托和本机检查记录。':'本私聊没有这项可删除的公告委托。');
  const quoted=prior?.saved.disclosureView;
  const referenced=quoted?.length===1?quoted[0]:undefined;
  const directNotice=parent&&!ids.length?followForMessage(s,parent):null;
  const notice=ids.length?undefined:directNotice?parent!:referenced?.notice;
  const notification=directNotice||(notice?followForMessage(s,notice):null);
  const id=ids[0]||notification?.id||referenced?.id;
  if(!id)return ids.length?reply('未找到本私聊的这项公告委托。'):null;
  const useNotice=notice&&(op==='answer'||op==='evidence');
  const view=useNotice?notification:getFollow(s,id);
  return view?deal(s,view,op,text,useNotice?notice:undefined):reply('这项公告委托已移除或当前无法访问。');
 }
 if(ids.length)return reply('可发送“进度 '+ids[0]+'”“看依据 '+ids[0]+'”或“暂停 '+ids[0]+'”。');
 return startFollow(run,s,text,prior,parent);
}
