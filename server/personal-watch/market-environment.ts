import {all,db,exec,id,now,one,transaction} from '../db';
import {permitted,scopeFor,type Scope} from '../feishu/unified-store';
import {localParts,previousSessions,tradingDay} from '../observation/calendar';
import {readMaterialDraft,type MaterialDraftView} from './material-drafts';
import {fetchEnvironment,type EnvironmentFacts} from './market-environment-feed';

db.exec(`CREATE TABLE IF NOT EXISTS material_market_settings(
 draft TEXT PRIMARY KEY REFERENCES material_strategy_drafts(run_id) ON DELETE CASCADE,
 enabled INTEGER NOT NULL DEFAULT 0,first_day TEXT);
 CREATE TABLE IF NOT EXISTS material_market_checks(
 draft TEXT NOT NULL REFERENCES material_strategy_drafts(run_id) ON DELETE CASCADE,
 day TEXT NOT NULL,checked TEXT NOT NULL,facts TEXT NOT NULL,PRIMARY KEY(draft,day));
 CREATE TRIGGER IF NOT EXISTS clear_material_market AFTER UPDATE OF body ON material_strategy_drafts
 WHEN NEW.body IS NULL BEGIN
 DELETE FROM material_market_settings WHERE draft=NEW.run_id;
 DELETE FROM material_market_checks WHERE draft=NEW.run_id;
 END;`);

// Enqueue when the evidence-checked draft body is persisted. Classification runs once per body;
// the worker never polls chats, historical notes or the model to discover new questions.
db.exec(`CREATE TABLE IF NOT EXISTS material_market_initial(
 draft TEXT PRIMARY KEY REFERENCES material_strategy_drafts(run_id) ON DELETE CASCADE,state TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS material_market_initial_state ON material_market_initial(state);
 CREATE TABLE IF NOT EXISTS material_market_leases(
 draft TEXT PRIMARY KEY REFERENCES material_strategy_drafts(run_id) ON DELETE CASCADE,
 day TEXT NOT NULL, token TEXT NOT NULL,expires TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS enqueue_material_market_on_ready AFTER UPDATE OF body ON material_strategy_drafts
 WHEN NEW.body IS NOT NULL AND OLD.body IS NULL
 BEGIN INSERT OR REPLACE INTO material_market_initial VALUES(NEW.run_id,'pending'); END;
 CREATE TRIGGER IF NOT EXISTS clear_material_market_queue AFTER UPDATE OF body ON material_strategy_drafts
 WHEN NEW.body IS NULL BEGIN
 DELETE FROM material_market_initial WHERE draft=NEW.run_id;
 DELETE FROM material_market_leases WHERE draft=NEW.run_id;
 END;`);
// Populate earlier completed drafts exactly once. Already checked drafts keep their former result.
transaction(()=>{
 if(one("SELECT 1 FROM meta WHERE key='material_market_initial_v1'"))return;
 exec(`INSERT OR IGNORE INTO material_market_initial
  SELECT j.run_id,CASE WHEN EXISTS(SELECT 1 FROM material_market_checks c WHERE c.draft=j.run_id) THEN 'done' ELSE 'pending' END
  FROM material_strategy_drafts j WHERE j.body IS NOT NULL`);
 exec("INSERT INTO meta(key,value) VALUES('material_market_initial_v1','1')");
});

type Wanted={turnover:boolean;margin:boolean;breadth:boolean;limitUp?:boolean;floor:number|null};
type CheckRow={day:string;checked:string;facts:string};
export type MarketLine={label:string;value:string;meaning:string;links:string[]};
export function marketQuestions(draft:MaterialDraftView):Wanted {
 const points=[...(draft.body?.steps??[]),...(draft.body?.background??[])];
 const evidence=[...new Set(points.flatMap(p=>p.citations.map(c=>c.quote))),draft.note].join('\n');
 const clauses=evidence.replace(/\s/g,'').split(/[。！？；;]/).filter(Boolean);
 // Only derive an all-market check from the user's note or cited original. A stock/sector's
 // turnover and the market's turnover have the same units but answer different questions.
 const narrow=/(?:个股|这只股|该股|本股|该公司|该行业|板块内?|某股|本公司|标的股)/;
 const broad=/(?:市场整体|全市场|两市|沪深|大盘|全A|全Ａ|全体A股|全体Ａ股|市场成交额)/i;
 const scoped=clauses.filter(c=>!narrow.test(c)||broad.test(c));
 const terms=scoped.join('。');
 const margin=/两融余额|融资融券余额/.test(terms);
 const breadth=/上涨家数|涨跌家数|市场广度/.test(terms);
 const limitUp=/涨停(?:股(?:票)?)?(?:家数|数量|数目|只数|板数)|涨停板数量/.test(terms);
 const turnoverClauses=scoped.filter(c=>/成交(?:金)?额/.test(c)
  &&(broad.test(c)||/万亿/.test(c)||margin||breadth||limitUp));
 const levels=turnoverClauses.flatMap(c=>[...c.matchAll(/成交(?:金)?额[^，,。！？；]{0,16}?(?:守住|至少|不低于|保持在|达到|站上)(\d+(?:\.\d+)?)万亿/g)].map(m=>Number(m[1])));
 const unique=[...new Set(levels.filter(n=>n>0&&Number.isFinite(n)))];
 return {turnover:turnoverClauses.length>0,margin,breadth,limitUp,floor:unique.length===1?unique[0]:null};
}
export function closedMarketDay(at:Date){
 const {date,minute}=localParts(at),isDay=tradingDay(date);
 if(isDay===null)throw Error('交易日历尚未覆盖当前日期。');
 const day=isDay&&minute>=16*60?date:previousSessions(date,1)[0];
 if(!day)throw Error('缺少可核对的已收盘交易日。');
 return day;
}
export function sessionNumber(first:string|null,day:string){
 if(!first||first>day||tradingDay(first)!==true||tradingDay(day)!==true)return null;
 const dates=previousSessions(day,120);if(first===day)return 1;
 const i=dates.indexOf(first);return i<0?null:dates.length-i+1;
}
const wan=(v:number)=>v.toFixed(3)+' 万亿元';
export function marketLines(w:Wanted,f:EnvironmentFacts,day:string,previous:EnvironmentFacts|null):MarketLine[]{
 const lines:MarketLine[]=[];
 if(w.turnover){
  const t=f.turnover,val=t?(t.shYi+t.szYi)/10000:null;
  lines.push({label:'沪深 A 股成交额',value:val===null?'缺数据':wan(val),meaning:val===null?'沪深两侧须同日且单位一致。':w.floor===null?'沪深主板 A 股、科创板和创业板合计。':
   '按这两市的口径，当日'+(val>=w.floor?'达到':'低于')+'资料中的 '+w.floor+' 万亿元门槛。统计范围仅含沪深 A 股，单日只能核对当天。',links:t?.urls??[]});
 }
 if(w.margin){
  const m=f.margin,p=m?.points??[],last=p[0];
  const delta=p.length>=2?(last.yuan-p[1].yuan)/1e8:null;
  const direction=delta===null?'相邻交易日不足。':'较前一交易日'+(delta>0?'增加 ':delta<0?'减少 ':'持平 ')+(delta===0?'':Math.abs(delta).toFixed(1)+' 亿元。');
  const trend=p.length>=3?(p[0].yuan>p[1].yuan&&p[1].yuan>p[2].yuan?'连续两个交易日增加。':'最近两次变化未连续增加。'):'';
  lines.push({label:'融资融券余额',value:last?wan(last.yuan/1e12):'缺数据',meaning:last?'数据截至 '+last.day+'。'+direction+trend+(last.day!==day?'本次观察日余额尚未取得。':''):'尚无可核对的近期汇总值。',links:m?[m.url]:[]});
 }
 if(w.breadth){
  const b=f.breadth,prev=previous?.breadth?.day===previousSessions(day,1)[0]?previous?.breadth:null;
  const compare=b&&prev?'较 '+prev.day+(b.up>prev.up?' 增加 '+(b.up-prev.up)+' 家。':b.up<prev.up?' 减少 '+(prev.up-b.up)+' 家。':' 持平。'):'缺少上一交易日同口径记录，暂不能判断是否回落。';
  lines.push({label:'上涨家数',value:b?b.up+' 家':'缺数据',meaning:b?'下跌 '+b.down+' 家。'+compare:'未取得当日收盘的涨跌家数。',links:b?[b.url]:[]});
 }
 if(w.limitUp){
  const b=f.breadth,up=b?.limitUp,p=previous?.breadth?.day===previousSessions(day,1)[0]?previous?.breadth:null;
  const prior=p?.limitUp;
  const delta=up!==undefined&&prior!==undefined?up-prior:null;
  const diff=delta===null?'缺少上一交易日同口径记录，暂不能判断是否回落。':delta>0?'较上一交易日增加 '+delta+' 家。':delta<0?'较上一交易日减少 '+Math.abs(delta)+' 家。':'与上一交易日持平。';
  lines.push({label:'涨停家数',value:up===undefined?'缺数据':up+' 家',
   meaning:up===undefined?'未取得收盘“涨停”统计。':'乐咕乐股收盘“涨停”栏（包含一字涨停）。'+diff,links:b?[b.url]:[]});
 }
 return lines;
}
function wanted(scope:Scope,draft:string){
 const view=readMaterialDraft(scope,draft);if(!view?.body||view.status!=='succeeded')throw Error('资料草案已失效或尚未整理完。');
 return marketQuestions(view);
}
type Settings={enabled:number;first_day:string|null};
function settings(draft:string){return one<Settings>('SELECT enabled,first_day FROM material_market_settings WHERE draft=?',draft)??{enabled:0,first_day:null};}
function records(draft:string){return all<CheckRow>('SELECT day,checked,facts FROM material_market_checks WHERE draft=? ORDER BY day DESC LIMIT 16',draft);}
const hasQuestion=(w:Wanted)=>w.turnover||w.margin||w.breadth||!!w.limitUp;
export function marketView(scope:Scope,draft:string){
 const w=wanted(scope,draft),prefs=settings(draft),rows=records(draft);
 const pending=!!one(`SELECT 1 FROM material_market_initial WHERE draft=? AND state='pending' UNION ALL
  SELECT 1 FROM material_market_leases WHERE draft=? AND expires>? LIMIT 1`,draft,draft,now());
 return {available:hasQuestion(w),enabled:!!prefs.enabled,firstDay:prefs.first_day,pending,checks:rows.slice(0,15).map(row=>{
  const prev=rows.find(r=>r.day===previousSessions(row.day,1)[0]);
  return {day:row.day,checked:row.checked,session:sessionNumber(prefs.first_day,row.day),lines:marketLines(w,JSON.parse(row.facts),row.day,prev?JSON.parse(prev.facts):null)};
 })};
}
export function configureMarket(scope:Scope,draft:string,enabled:boolean,first:string|null){
 const w=wanted(scope,draft);if(!hasQuestion(w))throw Error('这份资料没有可核对的市场环境指标。');
 if(first&&(tradingDay(first)!==true||first>localParts(now()).date))throw Error('起点应为已发生、可核对的交易日。');
 transaction(()=>{
  const pausing=!enabled&&!!settings(draft).enabled;
  exec('INSERT INTO material_market_settings VALUES(?,?,?) ON CONFLICT(draft) DO UPDATE SET enabled=excluded.enabled,first_day=excluded.first_day',draft,Number(enabled),first);
  if(pausing){
   exec("UPDATE material_market_initial SET state='paused' WHERE draft=? AND state='pending'",draft);
   exec('DELETE FROM material_market_leases WHERE draft=?',draft);
  }
 });
 return marketView(scope,draft);
}

type Fetcher=typeof fetchEnvironment;
type CheckKind='manual'|'initial'|'daily';
const noFacts=():EnvironmentFacts=>({turnover:null,margin:null,breadth:null});
const finishInitial=(draft:string,state:string)=>exec("UPDATE material_market_initial SET state=? WHERE draft=? AND state='pending'",state,draft);

async function runCheck(scope:Scope,draft:string,at:Date,fetcher:Fetcher,kind:CheckKind){
 const w=wanted(scope,draft);
 if(!hasQuestion(w))throw Error('资料中尚无可核对的市场环境指标。');
 const day=closedMarketDay(at),checked=at.toISOString(),token=id();
 const acquired=transaction(()=>{
  if(kind==='daily'&&!settings(draft).enabled)return false;
  if(kind==='initial'&&!one("SELECT 1 FROM material_market_initial WHERE draft=? AND state='pending'",draft))return false;
  if(kind!=='manual'&&one('SELECT 1 FROM material_market_checks WHERE draft=? AND day=?',draft,day)){
   finishInitial(draft,'done');return false;
  }
  const lock=exec(`INSERT INTO material_market_leases VALUES(?,?,?,?) ON CONFLICT(draft)
   DO UPDATE SET day=excluded.day,token=excluded.token,expires=excluded.expires
   WHERE material_market_leases.expires<=?`,draft,day,token,new Date(Date.now()+30000).toISOString(),now());
  return lock.changes===1;
 });
 if(!acquired)return;
 try{
  const facts=await fetcher(day,w).catch(noFacts);
  transaction(()=>{
   if(!one('SELECT 1 FROM material_market_leases WHERE draft=? AND token=?',draft,token))return;
   // Clearing or pausing a source and a new requester taking over an expired lease fence late HTTP results.
   wanted(scope,draft);
   if(kind==='daily'&&!settings(draft).enabled)return;
   const existing=one<CheckRow>('SELECT day,checked,facts FROM material_market_checks WHERE draft=? AND day=?',draft,day);
   if(existing){
    if(existing.checked>checked)return;
    const previous=JSON.parse(existing.facts) as EnvironmentFacts;
    // Keep the dated, complete earlier snapshot when this later attempt would discard a verified measurement.
    const lostFact=(w.turnover&&previous.turnover&&!facts.turnover)||(w.margin&&previous.margin&&!facts.margin)
     ||(w.breadth&&previous.breadth&&!facts.breadth)||(w.limitUp&&previous.breadth?.limitUp!==undefined&&facts.breadth?.limitUp===undefined);
    if(lostFact){finishInitial(draft,'done');return;}
   }
   exec('INSERT OR REPLACE INTO material_market_checks VALUES(?,?,?,?)',draft,day,checked,JSON.stringify(facts));
   finishInitial(draft,'done');
  });
 }finally{exec('DELETE FROM material_market_leases WHERE draft=? AND token=?',draft,token);}
}
export async function checkMarket(scope:Scope,draft:string,at=new Date(),fetcher=fetchEnvironment,automatic=false){
 await runCheck(scope,draft,at,fetcher,automatic?'daily':'manual');
 return marketView(scope,draft);
}
export async function tickMarketContexts(at=new Date(),fetcher=fetchEnvironment){
 let day:string;
 try{day=closedMarketDay(at);}catch{return;}
 const due=all<{draft:string;source_scope:string;kind:CheckKind}>(`
  SELECT q.draft,q.source_scope,q.kind FROM (
   SELECT i.draft,j.source_scope,'initial' AS kind FROM material_market_initial i
    JOIN material_strategy_drafts j ON j.run_id=i.draft WHERE i.state='pending' AND j.body IS NOT NULL
   UNION ALL
   SELECT p.draft,j.source_scope,'daily' AS kind FROM material_market_settings p
    JOIN material_strategy_drafts j ON j.run_id=p.draft WHERE p.enabled=1 AND j.body IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM material_market_initial i WHERE i.draft=p.draft AND i.state='pending')
    AND NOT EXISTS(SELECT 1 FROM material_market_checks c WHERE c.draft=p.draft AND c.day=?)
  ) q WHERE NOT EXISTS(SELECT 1 FROM material_market_leases l WHERE l.draft=q.draft AND l.expires>?) LIMIT 4`,day,now());
 await Promise.all(due.map(async({draft,source_scope,kind})=>{
  const scope=scopeFor(source_scope);
  if(!scope||!permitted(scope,true)||readMaterialDraft(scope,draft)?.status!=='succeeded'){
   transaction(()=>{finishInitial(draft,'stale');exec('UPDATE material_market_settings SET enabled=0 WHERE draft=?',draft);});return;
  }
  if(!hasQuestion(wanted(scope,draft))){finishInitial(draft,'irrelevant');return;}
  await runCheck(scope,draft,at,fetcher,kind);
 }));
}
