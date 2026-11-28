import {z} from 'zod';
import {db,one,all,exec,id,now,transaction} from '../db';
import {permitted,requireScope,type Scope} from '../feishu/unified-store';
import type {ModelCall} from '../model';
import {localParts,tradingDay,marketPhase} from '../observation/calendar';
import {rulesSchema,entryVerdict,thirdSession,lotsAllowed,continuousMinute,holdingVerdict,minuteLabel,signalValidUntil,type Frame,type Rules} from './rules';
import {frame,historicalClose} from './feed';
import {currentWatchVersion,freezeWatchVersion,recordWatchCheck,recordWatchSignal} from './versions';
import {marketProposalValid} from './proposal-store';
import {readWatchReview} from './review';

db.exec(`CREATE TABLE IF NOT EXISTS personal_watches(
 id TEXT PRIMARY KEY,owner TEXT NOT NULL,scope TEXT NOT NULL,original TEXT NOT NULL,rules TEXT NOT NULL,
 state TEXT NOT NULL,until_day TEXT,capital REAL,buy_day TEXT,basis REAL,shares INTEGER,reduced INTEGER DEFAULT 0,
 last_slot TEXT,last_result TEXT,created_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS personal_watch_review_deliveries(
 watch TEXT NOT NULL REFERENCES personal_watches(id) ON DELETE CASCADE,until_day TEXT NOT NULL,receipt TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL,message_id TEXT,created_at TEXT NOT NULL,PRIMARY KEY(watch,until_day));
 CREATE TABLE IF NOT EXISTS personal_watch_log(watch TEXT NOT NULL REFERENCES personal_watches(id) ON DELETE CASCADE,
 at TEXT NOT NULL,kind TEXT NOT NULL,detail TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS personal_watch_events(watch TEXT NOT NULL REFERENCES personal_watches(id) ON DELETE CASCADE,
 key TEXT NOT NULL,receipt TEXT NOT NULL,status TEXT NOT NULL,detail TEXT NOT NULL,PRIMARY KEY(watch,key));`);
type Plan={id:string;scope:string;rules:string;state:string;until_day:string;capital:number|null;buy_day:string;basis:number;shares:number;reduced:number;last_slot:string;last_result:string};
const owner=(s:Scope)=>JSON.stringify([s.app,s.tenant,s.sender,s.chat,s.generation]);
const log=(key:string,kind:string,detail:string)=>exec('INSERT INTO personal_watch_log VALUES(?,?,?,?)',key,now(),kind,detail);
export function draft(s:Scope,original:string,rules:Rules){
 requireScope(s,true);const r=rulesSchema.parse(rules);
 const old=one<Plan>('SELECT * FROM personal_watches WHERE owner=? AND original=? ORDER BY created_at DESC LIMIT 1',owner(s),original);
 if(old)return old.id;
 const key='P-'+id().slice(0,8);
 exec('INSERT INTO personal_watches(id,owner,scope,original,rules,state,created_at) VALUES(?,?,?,?,?,?,?)',key,owner(s),JSON.stringify(s),original,JSON.stringify(r),'draft',now());return key;
}
function card(p:Plan){
 const proposed=!!one('SELECT 1 FROM personal_watch_proposals WHERE watch_id=?',p.id);
 if(proposed&&!marketProposalValid(JSON.parse(p.scope),p.id))return p.id+' · 草案来源已失效，可暂停或删除此策略。';
 const r=rulesSchema.parse(JSON.parse(p.rules));
 const version=currentWatchVersion(p.id);
 const receipt=one<{status:string;detail:string}>('SELECT status,detail FROM personal_watch_events WHERE watch=? ORDER BY rowid DESC LIMIT 1',p.id);
 const state:Record<string,string>={draft:'草稿',active:'观察入场',holding:'跟踪已成交持仓',paused:'已暂停',ended:'已结束',expired:'入场期限已过'};
 return [r.stock.name+' · '+p.id+' · '+state[p.state],
 '先回落 '+r.floor+'–'+r.zoneTop+'；触区前超过 '+r.cap+' 或跌破 '+r.floor+' 当天作废。',
 minuteLabel(r.confirmFrom??870)+'–'+minuteLabel(r.confirmUntil??896)+' 连续竞价时段检查最近两根已收完15分钟线：低点抬高，各自收盘高于当时日均价，现价 '+r.repairLow+'–'+r.cap+'。',
 [r.stock,...r.peers].map(s=>s.name+' '+s.symbol).join(' / '),
 '两只参照股至少一只高于昨收，另一只自最近一根完整15分钟线开始以来没有刷新此前日低。',
 '首笔限价 '+r.cap+'，账户资金最多 '+r.percent+'%，不足100股跳过，只买一次。'+(p.capital?'最多 '+lotsAllowed(p.capital,r)+' 股。':'账户资金未填，数量须自行核对。'),
 '失效 '+r.stop+'；'+r.trimLow+'–'+r.trimHigh+' 先减半，确认减仓后回到成本或达到 '+r.target+' 提醒退出。亏损不加仓、不下移失效线。',
 '买入次日起算第3个交易日收盘 ≤ '+r.timeLevel+'，下一可卖时段提醒退出。仅提醒，成交由本人登记。',
 p.buy_day&&('已登记 '+p.buy_day+' 买入，均价 '+p.basis+'，剩余 '+p.shares+' 股。'),
 p.until_day&&'入场截止 '+p.until_day,
 proposed&&'可发送「草案依据 '+p.id+'」核对原文。',
  version&&'规则版本 '+version.id,
 p.last_result&&'上次检查：'+p.last_result,receipt&&'最近提醒：'+receipt.status,
 p.state==='draft'?'认可以上口径后发送「启用 '+p.id+' 至 YYYY-MM-DD」，可追加「账户资金 金额」。':'回复「策略状态 '+p.id+'」查看；可发送「暂停 '+p.id+'」。'].filter(Boolean).join('\n');
}
export async function watchCommand(s:Scope,text:string,call:ModelCall):Promise<string|null>{
 const command=text.match(/^(删除策略|策略原文|策略状态|查看策略|启用|暂停|已买|已减仓|已清仓)\s+(P-[0-9a-f]{8})(?:\s+(.*))?$/i);
 const list=/^(?:(?:打开|查看)?个人策略|我的策略|策略监控|我的策略监控|查看策略草稿)[。！!？?]?$/.test(text);
 const create=/^(创建|新建|按.{0,6}计划.{0,4}盯|帮我.{0,4}(创建|监控|盯))/.test(text)&&/策略|计划|监控/.test(text);
 if(!command&&!list&&!create)return null;
 requireScope(s,true);
 if(list){
  const rows=all<Plan>("SELECT * FROM personal_watches WHERE owner=? ORDER BY created_at DESC",owner(s));
  return ['个人策略 · 发送「根据市场生成草案」，或「根据我的想法生成草案」并附上想法',rows.map(card).join('\n\n')||'尚无策略。发送「创建策略监控」并附自己的条件。'].join('\n\n');
 }
 if(!command){
  const schema=z.object({rules:rulesSchema.nullable(),gap:z.string().max(500)});
  const decoded=schema.parse(await call('把本人命令中的策略转为可核对的草稿JSON。仅支持：主股回落区、突破取消、尾盘确认范围（默认14:30至14:56，可收窄）内两根15分钟低点抬高且均高于各自日VWAP、两只同题材至少一红且另一只止跌、5%等资金上限和一次买入、固定失效线、区间减半、余仓目标和保本、买入后第三交易日收盘门槛。confirmFrom和confirmUntil为北京时间整数分钟，未提及时可省略。不得忽略其他条件或猜缺失数值。证券名称代码必须明确或给出待确认建议。返回 {rules:{stock:{name,symbol},peers:[同结构两项],floor,zoneTop,repairLow,cap,stop,trimLow,trimHigh,target,timeLevel,percent,confirmFrom,confirmUntil},gap:""}；不适配或不能确定时 rules:null 并用gap说明。',text,schema));
  requireScope(s,true);if(!decoded.rules||decoded.gap.trim())return '尚未建成可执行策略。'+decoded.gap;
  const key=draft(s,text,decoded.rules);return card(one<Plan>('SELECT * FROM personal_watches WHERE id=?',key)!);
 }
 const [,op,key,tail='']=command,p=one<Plan>('SELECT * FROM personal_watches WHERE id=? AND owner=?',key,owner(s));if(!p)return '未找到本人的这个策略编号。';
 const r=rulesSchema.parse(JSON.parse(p.rules)),today=localParts(now()).date;
 if(op==='策略状态'||op==='查看策略')return card(p);
 if(op==='策略原文'&&!marketProposalValid(s,key))return key+' · 草案来源已失效。';
 if(op==='策略原文')return one<{original:string}>('SELECT original FROM personal_watches WHERE id=?',key)!.original;
 if(op==='删除策略'){
  if(tail!=='确认')return '删除计划与它的本地检查和提醒记录，请发送「删除策略 '+key+' 确认」。';
  exec('DELETE FROM personal_watches WHERE id=?',key);return '已删除策略和派生的监控记录。';
 }
 return transaction(()=>{
  if(op==='启用'){
   const args=/^至\s*(\d{4}-\d\d-\d\d)(?:\s+账户资金\s*(\d+(?:\.\d{1,2})?))?$/.exec(tail);
   if(!args||tradingDay(args[1])!==true||args[1]<today||!['draft','paused'].includes(p.state)||args[2]&&!(Number(args[2])>0&&Number.isFinite(+args[2])))return '请核对策略状态并指定有效的入场截止交易日。';
   if(!marketProposalValid(s,key))return '草案依据已失效，请重新生成并核对。';
   freezeWatchVersion(key,r,args[1],args[2]?Number(args[2]):p.capital,'activated');
   exec('UPDATE personal_watches SET state=?,until_day=?,capital=COALESCE(?,capital),last_slot=NULL WHERE id=?',p.buy_day?'holding':'active',args[1],args[2]?Number(args[2]):null,key);
  }else if(op==='暂停'){if(!['active','holding'].includes(p.state))return '当前策略未运行。';exec("UPDATE personal_watches SET state='paused' WHERE id=?",key);}
  else if(op==='已买'){
   const m=/^(\d{4}-\d\d-\d\d)\s+(\d+(?:\.\d+)?)元?\s+(\d+)股?$/.exec(tail);
   if(!m||p.buy_day||!['active','expired'].includes(p.state)||tradingDay(m[1])!==true||m[1]>today||m[1]>p.until_day||!(+m[2]>0&&+m[3]>=1&&Number.isSafeInteger(+m[3])))return '请登记真实成交，例如「已买 '+key+' YYYY-MM-DD 均价 股数」；只接受一笔。';
   exec("UPDATE personal_watches SET state='holding',buy_day=?,basis=?,shares=?,last_slot=NULL WHERE id=?",m[1],+m[2],+m[3],key);
  }else if(op==='已减仓'){
   const m=/^(\d+)股?$/.exec(tail);if(!m||p.state!=='holding'||p.reduced||+m[1]<=0||+m[1]>=p.shares)return '请输入实际减仓股数，须小于剩余持仓。';
   exec('UPDATE personal_watches SET shares=shares-?,reduced=1 WHERE id=?',+m[1],key);
  }else if(op==='已清仓'){if(!p.buy_day||p.state==='ended')return '没有待结束的已登记持仓。';exec("UPDATE personal_watches SET state='ended',shares=0 WHERE id=?",key);}
  log(key,op,text);return card(one<Plan>('SELECT * FROM personal_watches WHERE id=?',key)!);
 });
}
type WatchInputs={frame:typeof frame;close:typeof historicalClose;clock:()=>Date};
const liveInputs:WatchInputs={frame,close:historicalClose,clock:()=>new Date()};
type Send=(chat:string,text:string,uuid:string)=>Promise<{code:number;messageId?:string}>;
function quote(stock:Rules['stock'],f:Frame){
 return {...stock,at:f.at,price:f.price,previousClose:f.prev,dayLow:f.low};
}
type Checked={
 key:string;state:string;reason:string;at:string;
 evidence:{stock:ReturnType<typeof quote>;peers:ReturnType<typeof quote>[];minutes:number};
 frames:{stock:Frame;peers:Frame[]};
 order?:{side:'buy'|'sell';limit:number|null;shares:number|null};
 timeExit?:{date:string;close:number};
};
async function check(p:Plan,r:Rules,date:string,minute:number,inputs:WatchInputs):Promise<Checked>{
 const stock=await inputs.frame(r.stock,date,minute);
 const base={at:stock.at,frames:{stock,peers:[] as Frame[]},evidence:{stock:quote(r.stock,stock),peers:[] as ReturnType<typeof quote>[],minutes:stock.bars.length}};
 if(p.state==='holding'){
  const position={buyDay:p.buy_day,basis:p.basis,reduced:!!p.reduced};
  const last=thirdSession(p.buy_day);
  let verdict=holdingVerdict(r,stock,position,date);
  let timeExit:Checked['timeExit'];
  if(last&&date>last&&!verdict.kind){
   timeExit={date:last,close:await inputs.close(r.stock,last)};
   verdict=holdingVerdict(r,stock,position,date,timeExit.close);
  }
  const executable=verdict.kind&&!verdict.kind.endsWith('-locked');
  // The user's actual sell price/quantity depends on their available shares and chosen order.
  return {...base,key:verdict.kind,state:verdict.kind||'waiting',reason:verdict.reason,timeExit,
   order:executable?{side:'sell',limit:null,shares:verdict.kind==='trim'?null:p.shares}:undefined};
 }
 if(one('SELECT 1 FROM personal_watch_events WHERE watch=? AND key=?',p.id,'invalid:'+date))
  return {...base,key:'',state:'invalid',reason:'当日入场已失效'};
 const preliminary=entryVerdict(r,stock,[],minute);
 let decision=preliminary;
 if(preliminary.needsPeers){
  const readings=await Promise.allSettled(r.peers.map(x=>inputs.frame(x,date,minute)));
  const missing:string[]=[];
  for(const [index,reading] of readings.entries()){
   if(reading.status!=='fulfilled'||localParts(reading.value.at).date!==date||localParts(reading.value.at).minute!==minute){
    missing.push(r.peers[index].name);continue;
   }
   base.frames.peers.push(reading.value);base.evidence.peers.push(quote(r.peers[index],reading.value));
  }
  decision=missing.length?{state:'unknown',reason:'参照股 '+missing.join('、')+' 行情缺失或时点未对齐，等待核验'}:entryVerdict(r,stock,base.frames.peers,minute);
 }
 const {state}=decision;let reason=decision.reason;
 const key=state==='entry'||state==='invalid'?state+':'+date:'';
 let order:Checked['order'];
 if(state==='entry'){
  const shares=p.capital===null?null:lotsAllowed(p.capital,r);
  if(shares!==null&&shares<100)return {...base,key:'',state:'skipped',reason:'条件齐备，资金上限不足100股，按计划跳过'};
  order={side:'buy',limit:r.cap,shares};
  reason+='；首笔最多 '+r.percent+'%，限价 '+r.cap+'，只买一次。'+(shares===null?'请自行核对至少100股的资金。':'最多 '+shares+' 股。');
 }
 return {...base,key,state,reason,order};
}
async function deliverDueReview(send:Send){
 const delivery=one<{watch:string;receipt:string;scope:string;state:string}>(`
  SELECT d.watch,d.receipt,p.scope,p.state FROM personal_watch_review_deliveries d
  JOIN personal_watches p ON p.id=d.watch
  WHERE d.status='queued' ORDER BY d.created_at LIMIT 1`);
 if(!delivery)return;
 const scope:Scope=JSON.parse(delivery.scope);
 if(delivery.state!=='expired'||!permitted(scope,true)||!marketProposalValid(scope,delivery.watch)){
  exec("UPDATE personal_watch_review_deliveries SET status='cancelled' WHERE receipt=?",delivery.receipt);
  return;
 }
 const review=readWatchReview(scope,delivery.watch);
 if(!review)return;
 // A restart after transmission has an unknown outcome. Do not silently send a second copy.
 const claimed=exec("UPDATE personal_watch_review_deliveries SET status='unknown' WHERE receipt=? AND status='queued'",delivery.receipt);
 if(!claimed.changes)return;
 try{
  const result=await send(scope.chat,review,delivery.receipt);
  const status=result.code!==0?'failed':result.messageId?'sent':'unknown';
  exec('UPDATE personal_watch_review_deliveries SET status=?,message_id=? WHERE receipt=?',status,result.messageId||null,delivery.receipt);
 }catch{/* Ambiguous transport result is retained. The review stays available in the private chat. */}
}
export async function tickPersonalWatches(send:Send,inputs=liveInputs){
 const time=inputs.clock(),{date,minute}=localParts(time);
 const plans=all<Plan>("SELECT * FROM personal_watches WHERE state IN ('active','holding')");
 for(const p of plans){
  const s:Scope=JSON.parse(p.scope);if(!permitted(s,true))continue;
  if(p.state==='active'&&(date>p.until_day||date===p.until_day&&minute>=900)){
   transaction(()=>{
    exec("UPDATE personal_watches SET state='expired' WHERE id=?",p.id);
    exec("INSERT OR IGNORE INTO personal_watch_review_deliveries VALUES(?,?,?,'queued',NULL,?)",p.id,p.until_day,id(),now());
   });
   continue;
  }
  if(marketPhase(time)!=='intraday'||!continuousMinute(minute)||[570,780].includes(minute)||time.getSeconds()<5)continue;
  const slot=date+' '+minute;
  const retry=p.last_slot===slot&&p.last_result?.includes('待核验：')&&time.getSeconds()>=35;
  if((p.last_slot===slot&&!retry)||p.last_slot===slot+' retry')continue;
  if(!marketProposalValid(s,p.id)){
   exec("UPDATE personal_watches SET state='paused',last_result=? WHERE id=?",'草案依据已失效，策略已暂停，需重新核对。',p.id);
   continue;
  }
  const version=currentWatchVersion(p.id)??freezeWatchVersion(p.id,rulesSchema.parse(JSON.parse(p.rules)),p.until_day,p.capital,'legacy');
  exec('UPDATE personal_watches SET last_slot=? WHERE id=?',retry?slot+' retry':slot,p.id);
  try{
   const outcome=await check(p,version.rules,date,minute,inputs);
   const current=one<Plan>('SELECT * FROM personal_watches WHERE id=?',p.id);
   const completed=inputs.clock(),stamp=localParts(outcome.at);
   if(!current||current.state!==p.state||current.reduced!==p.reduced||currentWatchVersion(p.id)?.id!==version.id||
      !permitted(s,true)||!marketProposalValid(s,p.id))continue;
   const futureQuote=[outcome.frames.stock,...outcome.frames.peers].some(f=>Date.parse(f.at)>+completed);
   if(stamp.date!==date||stamp.minute!==minute||futureQuote||
      +completed>=Date.parse(signalValidUntil(outcome.at))||!continuousMinute(stamp.minute)){
    throw Error('报价和本轮观察时点未对齐，信号已过期');
   }
   const detail=outcome.at+' '+(outcome.state==='unknown'?'待核验：':'')+outcome.reason;
   // Commit the check, evidence, deduplication key and outbox receipt before transport.
   const notice=transaction(()=>{
    exec('UPDATE personal_watches SET last_result=? WHERE id=?',detail,p.id);
    recordWatchCheck(version,date,completed.toISOString(),outcome.state,outcome.reason);
    if(!outcome.key||one('SELECT 1 FROM personal_watch_events WHERE watch=? AND key=?',p.id,outcome.key))return;
    const snapshot={...outcome.evidence,frames:outcome.frames,order:outcome.order,timeExit:outcome.timeExit,source:'腾讯报价 / 东方财富不复权分钟线'};
    const signal=recordWatchSignal(version,date,outcome.key.split(':')[0],completed.toISOString(),outcome.reason,snapshot);
    if(!signal.inserted)return;
    const receipt=id();
    const event={at:completed.toISOString(),key:outcome.key,reason:outcome.reason,evidence:outcome.evidence,
     signal:signal.id,version:version.id,validUntil:signal.validUntil};
    exec('INSERT INTO personal_watch_events VALUES(?,?,?,?,?)',p.id,outcome.key,receipt,'未确认',JSON.stringify(event));
    return {...signal,receipt};
   });
   if(!notice)continue;
   const body=['知衡｜策略观察',version.rules.stock.name+' · '+p.id,detail,
    '信号 '+notice.id+' · 有效至北京时间 '+minuteLabel(localParts(notice.validUntil).minute),
    '规则版本 '+version.id,'行情：腾讯报价 / 东方财富不复权分钟线。'].join('\n');
   try{
    const sent=await send(s.chat,body,notice.receipt);
    exec('UPDATE personal_watch_events SET status=? WHERE receipt=?',sent.code!==0?'发送失败':sent.messageId?'已送达平台':'送达未知',notice.receipt);
   }catch{exec('UPDATE personal_watch_events SET status=? WHERE receipt=?','送达未知',notice.receipt);}
  }catch(e){
   const current=one<Plan>('SELECT * FROM personal_watches WHERE id=?',p.id);
   if(!current||current.state!==p.state||currentWatchVersion(p.id)?.id!==version.id||!permitted(s,true)||!marketProposalValid(s,p.id))continue;
   const reason=e instanceof Error?e.message:'行情暂不可用';
   recordWatchCheck(version,date,inputs.clock().toISOString(),'unknown',reason);
   exec('UPDATE personal_watches SET last_result=? WHERE id=?',inputs.clock().toISOString()+' 待核验：'+reason,p.id);
  }
 }
 if(minute>=480&&minute<1260)await deliverDueReview(send);
}
