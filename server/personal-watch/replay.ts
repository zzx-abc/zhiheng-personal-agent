import {all,db,exec,now,one,transaction} from '../db';
import {permitted,type Scope} from '../feishu/unified-store';
import {localParts,tradingDay} from '../observation/calendar';
import {historicalMinutes,type MinuteSession} from './feed';
import {currentWatchVersion,evaluatorVersion,readWatchVersion} from './versions';
import {marketProposalValid} from './proposal-store';
import {emptyBook,paperCosts,replaySession,timeAt,type PaperDay,type PaperFill} from './replay-engine';

db.exec(`CREATE TABLE IF NOT EXISTS paper_tracking(
 version TEXT PRIMARY KEY REFERENCES personal_watch_versions(id) ON DELETE CASCADE,
 enabled INTEGER NOT NULL,starts_on TEXT NOT NULL,slot TEXT,error TEXT,generation INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS paper_feed_health(
 version TEXT PRIMARY KEY REFERENCES personal_watch_versions(id) ON DELETE CASCADE,
 day TEXT NOT NULL,failures INTEGER NOT NULL,retry_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS paper_policies(
 version TEXT PRIMARY KEY REFERENCES personal_watch_versions(id) ON DELETE CASCADE,policy TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS paper_minutes(
 version TEXT NOT NULL REFERENCES personal_watch_versions(id) ON DELETE CASCADE,day TEXT NOT NULL,symbol TEXT NOT NULL,
 session TEXT NOT NULL,PRIMARY KEY(version,day,symbol));
 CREATE TABLE IF NOT EXISTS paper_checkpoints(
 version TEXT NOT NULL REFERENCES personal_watch_versions(id) ON DELETE CASCADE,day TEXT NOT NULL,
 observed_at TEXT NOT NULL,recorded_at TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(version,day,observed_at));`);
const policy={revision:'paper-minute/1',costs:paperCosts};
function freezePolicy(version:string){
 const encoded=JSON.stringify(policy);
 exec('INSERT OR IGNORE INTO paper_policies VALUES(?,?)',version,encoded);
 if(one<{policy:string}>('SELECT policy FROM paper_policies WHERE version=?',version)?.policy!==encoded)throw Error('冻结的模拟费用或撮合版本不同，不能改写旧账本');
}
type Tracking={enabled:number;starts_on:string;slot:string|null;error:string|null;generation:number};
const tracking=(version:string)=>one<Tracking>('SELECT * FROM paper_tracking WHERE version=?',version);
function authorized(id:string){
 const version=readWatchVersion(id);
 const plan=version&&one<{scope:string;state:string}>('SELECT scope,state FROM personal_watches WHERE id=?',version.watch);
 const scope=plan?JSON.parse(plan.scope) as Scope:null;
 if(!version||!plan||!scope||!permitted(scope,true)||!marketProposalValid(scope,version.watch))throw Error('策略版本或来源授权已失效');
 if(version.evaluator!==evaluatorVersion)throw Error('当前检查器与冻结版本不兼容');
 return {version,state:plan.state};
}
function nextSession(day:string){
 for(let d=Date.parse(day+'T00:00:00Z')+864e5,i=0;i<14;i++,d+=864e5){
  const s=new Date(d).toISOString().slice(0,10);
  if(tradingDay(s)===true)return s;
 }
 throw Error('下一交易日历尚未核实');
}
export function readPaperStatus(versionId:string,asOf=now()){
 const {version,state}=authorized(versionId);
 const t=tracking(versionId),cutoff=new Date(asOf).toISOString();
 const checks=all<{day:string;result:string}>(`SELECT day,result FROM (
  SELECT *,row_number() OVER(PARTITION BY day ORDER BY observed_at DESC,rowid DESC) rn FROM paper_checkpoints
  WHERE version=? AND observed_at<=? AND recorded_at<=?) WHERE rn=1 ORDER BY day`,versionId,cutoff,cutoff);
 const fills:PaperFill[]=[];
 let book=emptyBook();
 const savedPolicy=one<{policy:string}>('SELECT policy FROM paper_policies WHERE version=?',versionId);
 const days=checks.map(c=>{
  const d=JSON.parse(c.result) as PaperDay;
  book=d.book;fills.push(...d.fills);
  return {date:c.day,state:d.state,reason:d.reason,observedAt:d.observedAt,signals:d.signals,gaps:d.gaps??[]};
 });
 return {enabled:!!t?.enabled&&currentWatchVersion(version.watch)?.id===versionId&&['active','holding','expired'].includes(state),startsOn:t?.starts_on??null,error:t?.error??null,days,fills,cash:book.cash,shares:book.shares,costs:savedPolicy?JSON.parse(savedPolicy.policy).costs as typeof paperCosts:paperCosts};
}
export function setPaperTracking(versionId:string,enabled:boolean){
 const {version:v,state}=authorized(versionId),t=tracking(versionId);
 if(enabled&&(currentWatchVersion(v.watch)?.id!==versionId||!['active','holding'].includes(state)))throw Error('只可为当前启用版本开启模拟');
 if(enabled&&!t?.enabled){
  const starts=nextSession(localParts(now()).date);
  const paper=readPaperStatus(versionId);
  if(starts>v.untilDay&&!paper.shares)throw Error('首个可留出的交易日已经超出入场截止日');
  if(t&&paper.days.length&&nextSession(paper.days.at(-1)!.date)<starts)throw Error('纸上模拟已出现交易日缺口。请先按日期回放缺失的交易日，再恢复跟踪。');
  freezePolicy(versionId);
  exec('DELETE FROM paper_feed_health WHERE version=?',versionId);
  exec(`INSERT INTO paper_tracking(version,enabled,starts_on) VALUES(?,1,?)
    ON CONFLICT(version) DO UPDATE SET enabled=1,slot=NULL,error=NULL,generation=generation+1`,versionId,starts);
 }else if(!enabled&&t?.enabled)exec('UPDATE paper_tracking SET enabled=0,generation=generation+1,error=NULL WHERE version=?',versionId);
 return readPaperStatus(versionId);
}
function previousBook(versionId:string,date:string){
 const prev=one<{day:string;result:string}>('SELECT day,result FROM paper_checkpoints WHERE version=? AND day<? ORDER BY day DESC,observed_at DESC LIMIT 1',versionId,date);
 if(!prev)return emptyBook();
 const d=JSON.parse(prev.result) as PaperDay;
 if(nextSession(prev.day)!==date||localParts(d.observedAt).minute!==900)throw Error('前一模拟交易日缺失或未收盘，暂不能延续账本');
 return d.book;
}
function compatible(old:MinuteSession,fresh:MinuteSession){
 return old.prev===fresh.prev&&old.symbol===fresh.symbol&&old.date===fresh.date&&old.bars.every((b,i)=>JSON.stringify(b)===JSON.stringify(fresh.bars[i]));
}
type Reader=typeof historicalMinutes;
async function run(versionId:string,date:string,time:Date,reader:Reader,activeGeneration?:number){
 const {version:v}=authorized(versionId),t=tracking(versionId);
 const {date:today,minute}=localParts(time),limit=date===today?Math.min(900,minute):900;
 const seen=one<{observed_at:string}>('SELECT observed_at FROM paper_checkpoints WHERE version=? AND day=? ORDER BY observed_at DESC LIMIT 1',versionId,date);
 if(tradingDay(date)!==true||date>today||date<=localParts(v.createdAt).date||t&&date<t.starts_on)throw Error('留出日必须晚于版本冻结日、处于获准时段，并已进入交易日');
 if(seen&&localParts(seen.observed_at).minute>=limit)return readPaperStatus(versionId);
 if(one('SELECT 1 FROM paper_checkpoints WHERE version=? AND day>?',versionId,date))throw Error('已经保存更晚的账本，不允许插入或改写早期数据');
 if(t&&!one('SELECT 1 FROM paper_checkpoints WHERE version=?',versionId)&&date!==t.starts_on)throw Error('缺少已预留的首个交易日分钟数据');
 const prior=previousBook(versionId,date);
 if(date>v.untilDay&&(!prior.shares||!prior.buyDay))throw Error('当日超过入场期，且没有纸上持仓');
 const stocks=[v.rules.stock,...v.rules.peers];
 const fetched=await Promise.allSettled(stocks.map(s=>reader(s,date,limit)));
 const guard=()=>{const a=authorized(versionId);if(activeGeneration!==undefined&&(tracking(versionId)?.generation!==activeGeneration||!tracking(versionId)?.enabled||currentWatchVersion(v.watch)?.id!==versionId||!['active','holding','expired'].includes(a.state)))throw Error('模拟任务或授权已改变');};
 guard();
 transaction(()=>{
  guard();
  freezePolicy(versionId);
  const current=one<{observed_at:string}>('SELECT observed_at FROM paper_checkpoints WHERE version=? AND day=? ORDER BY observed_at DESC LIMIT 1',versionId,date);
  if(current?.observed_at!==seen?.observed_at||one('SELECT 1 FROM paper_checkpoints WHERE version=? AND day>?',versionId,date))throw Error('模拟输入已更新，请重新查看');
  const sessions:MinuteSession[]=[],missing:string[]=[];
  for(const [i,stock] of stocks.entries()){
   const stored=one<{session:string}>('SELECT session FROM paper_minutes WHERE version=? AND day=? AND symbol=?',versionId,date,stock.symbol);
   const old=stored?JSON.parse(stored.session) as MinuteSession:null,res=fetched[i];
   if(res.status==='fulfilled'){
    if(old&&!compatible(old,res.value))throw Error('数据源修订或截短了已保存的分钟线，暂停比较');
    sessions.push(res.value);
    exec('INSERT OR REPLACE INTO paper_minutes VALUES(?,?,?,?)',versionId,date,stock.symbol,JSON.stringify(res.value));
   }else{if(old)sessions.push(old);missing.push(stock.name);}
  }
  if(!sessions.some(s=>s.symbol===v.rules.stock.symbol))throw Error('未取得主股 '+v.rules.stock.name+' 在 '+date+' 的连续分钟数据');
  const d=replaySession(v,date,sessions,prior);
  d.gaps=missing;
  if(missing.length)d.reason+='。当前数据源缺少 '+missing.join('、')+' 的更新，已核对到可用分钟。';
  // Do not retroactively turn a recorded gap into an earlier fill.
  if(current){const priorDay=one<{result:string}>('SELECT result FROM paper_checkpoints WHERE version=? AND day=? AND observed_at=?',versionId,date,current.observed_at)!;
   const old=JSON.parse(priorDay.result) as PaperDay;
   const until=Date.parse(old.observedAt),same=(xs:unknown[],ys:unknown[])=>JSON.stringify(xs)===JSON.stringify(ys);
   if(!same(old.fills,d.fills.filter(f=>Date.parse(f.at)<=until))||!same(old.signals.map(s=>[s.id,s.at]),d.signals.filter(s=>Date.parse(s.at)<=until).map(s=>[s.id,s.at])))throw Error('补回的数据会改写早前模拟记录，本轮停止');
  }
  exec('INSERT OR IGNORE INTO paper_checkpoints VALUES(?,?,?,?,?)',versionId,date,new Date(d.observedAt).toISOString(),now(),JSON.stringify(d));
  exec('UPDATE paper_tracking SET error=NULL WHERE version=?',versionId);
 });
 return readPaperStatus(versionId);
}
export const runVersionReplay=(versionId:string,date:string)=>run(versionId,date,new Date(),historicalMinutes);
export async function tickPaperTracking(){
 const time=new Date(),{date,minute}=localParts(time);
 if(tradingDay(date)!==true||!((minute>=571&&minute<=690)||(minute>=781&&minute<=905)))return;
 const slot=timeAt(date,minute);
 const due=all<{version:string;generation:number;failures:number}>(`SELECT t.version,t.generation,COALESCE(h.failures,0) AS failures
  FROM paper_tracking t LEFT JOIN paper_feed_health h ON h.version=t.version AND h.day=?
  WHERE enabled=1 AND starts_on<=? AND COALESCE(slot,'')!=? AND (h.retry_at IS NULL OR h.retry_at<=?) ORDER BY t.version`,date,date,slot,time.toISOString());
 for(const t of due){
  exec('UPDATE paper_tracking SET slot=? WHERE version=?',slot,t.version);
  // Retired versions and revoked scopes stop consuming a worker lane.
  let active;
  try{
   active=authorized(t.version);
   if(currentWatchVersion(active.version.watch)?.id!==t.version||!['active','holding','expired'].includes(active.state))throw Error('策略已暂停、结束或更换版本');
  }catch{exec("UPDATE paper_tracking SET enabled=0,generation=generation+1,error='策略或授权已改变，已停止模拟' WHERE version=?",t.version);continue;}
  try{
   const v=active.version;
   const prior=readPaperStatus(t.version);
   if(!prior.shares&&date>v.untilDay){exec('UPDATE paper_tracking SET enabled=0 WHERE version=?',t.version);continue;}
   const result=await run(t.version,date,time,historicalMinutes,t.generation);
   const recent=result.days.at(-1);
   if(!recent||recent.date!==date||localParts(recent.observedAt).minute<Math.min(minute-1,900)||recent.gaps.length){
    throw Error('分钟数据覆盖尚不完整，后台稍后重查');
   }
   exec('DELETE FROM paper_feed_health WHERE version=?',t.version);
  }catch(e){
   // Persist backoff through restarts. Reserve a fresh opportunity to obtain the close.
   const wait=[5,15,30][Math.min(t.failures,2)];
   const minutes=minute<900?Math.min(wait,901-minute):wait;
   const retryAt=new Date(+time+minutes*60000).toISOString();
   transaction(()=>{
    exec('INSERT OR REPLACE INTO paper_feed_health VALUES(?,?,?,?)',t.version,date,t.failures+1,retryAt);
    exec('UPDATE paper_tracking SET error=? WHERE version=?',(e instanceof Error?e.message:'模拟分钟数据尚未取得')+'。下次最早检查 '+new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit'}).format(new Date(retryAt)),t.version);
   });
  }
 }
}
