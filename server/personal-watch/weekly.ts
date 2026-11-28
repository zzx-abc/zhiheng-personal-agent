import {all,one} from '../db';
import {localParts} from '../observation/calendar';
import {requireScope,type Scope} from '../feishu/unified-store';
import {readMarketProposal,marketProposalValid} from './proposal-store';
import {readPaperStatus} from './replay';
import {strategyOwner} from './workspace';
import {rulesSchema} from './rules';
import './sim-receipts';

type Plan={id:string;created_at:string;original:string;rules:string};
type Version={id:string;created_at:string;until_day:string};
export function weeklyStrategies(s:Scope,start:string,end:string){
 requireScope(s,true);
 const inside=(at:string)=>Date.parse(at)>=Date.parse(start)&&Date.parse(at)<Date.parse(end);
 const cut=new Date(Date.parse(end)-1).toISOString(),before=new Date(Date.parse(start)-1).toISOString(),startDay=localParts(start).date;
 const rows=all<Plan>('SELECT id,created_at,original,rules FROM personal_watches WHERE owner=? AND created_at<? ORDER BY created_at DESC',strategyOwner(s),end);
 return rows.flatMap(p=>{
  if(!marketProposalValid(s,p.id))return [];
  const versions=all<Version>('SELECT id,created_at,until_day FROM personal_watch_versions WHERE watch=? AND created_at<? ORDER BY created_at',p.id,end);
  const proposal=readMarketProposal(s,p.id);
  const coverage=one<{checks:number;days:number;unknowns:number}>(`SELECT count(*) AS checks,count(DISTINCT day) AS days,count(CASE WHEN state='unknown' THEN 1 END) AS unknowns
   FROM personal_watch_checks WHERE watch=? AND at>=? AND at<?`,p.id,start,end)!;
  const checks=coverage.checks;
  const latest=one<{state:string;reason:string}>('SELECT state,reason FROM personal_watch_checks WHERE watch=? AND at>=? AND at<? ORDER BY at DESC LIMIT 1',p.id,start,end);
  const signals=all<{id:string;kind:string;reason:string;version:string;at:string;valid_until:string}>('SELECT id,kind,reason,version,at,valid_until FROM personal_watch_signals WHERE watch=? AND at>=? AND at<? ORDER BY at',p.id,start,end);
  const registered=all<{kind:string;at:string;detail:string}>("SELECT kind,at,detail FROM personal_watch_log WHERE watch=? AND kind IN ('已买','已减仓','已清仓') AND at>=? AND at<? ORDER BY at",p.id,start,end);
  // A fill from a past trading day can first become known through a replay this week.
  const changes=versions.map(v=>{
   const book=readPaperStatus(v.id,cut),prior=inside(v.created_at)?null:readPaperStatus(v.id,before);
   const earlierFills=new Set(prior?.fills.map(fill=>fill.signalId));
   const earlierDays=new Map(prior?.days.map(day=>[day.date,day.observedAt]));
   return {fills:book.fills.filter(fill=>!earlierFills.has(fill.signalId)),
    days:book.days.filter(day=>earlierDays.get(day.date)!==day.observedAt)};
  });
  const simulated=changes.flatMap(ch=>ch.fills);
  const paperDays=changes.flatMap(ch=>ch.days.map(d=>({date:d.date,state:d.state,reason:d.reason,outcomes:d.signals.map(x=>({id:x.id,outcome:x.outcome}))})));
  const broker=all<{filled_at:string;imported_at:string;price:number;shares:number}>(`SELECT r.filled_at,r.imported_at,r.price,r.shares FROM personal_watch_sim_receipts r JOIN personal_watch_signals s ON s.id=r.signal
   WHERE s.watch=? AND r.imported_at>=? AND r.imported_at<? ORDER BY r.imported_at`,p.id,start,end);
  if(!inside(p.created_at)&&!checks&&!signals.length&&!registered.length&&!paperDays.length&&!simulated.length&&!broker.length&&!versions.some(v=>v.until_day>=startDay))return [];
  const primary=signals.filter(x=>x.kind==='entry');
  const invalid=signals.filter(x=>x.kind==='invalid');
  const mostRecent=versions.at(-1);
  const ended=mostRecent&&Date.parse(mostRecent.until_day+'T15:00:00+08:00')<=Date.parse(cut);
  let state='本期没有入场信号';
  if(primary.length)state='已触发 '+primary.length+' 次';
  else if(invalid.length)state='当日入场条件失效';
  else if(!versions.length)state='草案尚未启用';
  else if(!checks)state=ended?'入场期限已到，本期没有分钟检查记录':'本期没有分钟检查记录';
  else if(coverage.unknowns===checks)state='本期检查均缺数据，无法确定是否满足条件';
  else if(ended)state='入场期限已到，本期未记录入场信号';
  return [{id:p.id,name:rulesSchema.parse(JSON.parse(p.rules)).stock.name,createdAt:p.created_at,
   basis:proposal?.reasons.map(x=>x.text).slice(0,2).join(' ')||p.original,
   sources:proposal?.sources??[],checks,coverage,state,latest:latest?.reason??null,signals,registered,simulated,paperDays,broker}];
 });
}
