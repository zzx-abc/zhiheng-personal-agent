'use client';
import {useEffect,useState} from 'react';
import {apiFetch} from './network';
import type {OpeningStock,OpeningRules} from '../server/personal-watch/opening-rules';

type Current={id:string;state:string;untilDay:string;rules:OpeningRules;last:string|null;
 recent:{day:string;state:string;reason:string;delivery:string|null;points:{name:string;prev:number;open?:number|null;upperLimit?:number|null;prices:{at:string;close:number}[]}[]}[]};
type ResponseData={observation?:Current|null;stocks?:OpeningStock[];error?:string};
type Props={draftId:string;opening:{anchors:string[];follower:string}};
const states:Record<string,string>={waiting:'窗口内观察中',linked:'联动成立',no_anchor:'锚股未达标',no_follow:'跟随未确认',out_of_order:'先后不符',unknown:'行情不足'};
function anchorDescription(rules:OpeningRules){
 const group=rules.anchorMode==='all'?'两只在同一分钟':'任一只';
 return group+(rules.anchorTrigger==='high_open_limit'?'高开且分钟末价格等于当日涨停价':'较昨收涨幅达到 '+rules.anchorPct+'%');
}
const hm=(m:number)=>Math.floor(m/60)+':'+String(m%60).padStart(2,'0');

export function OpeningObservation({draftId,opening}:Props){
 const [open,setOpen]=useState(false);
 return <details className="strategy-sources" onToggle={e=>setOpen(e.currentTarget.open)}>
  <summary>按分钟观察开盘联动</summary>
  {open&&<OpeningForm key={draftId} draftId={draftId} opening={opening}/>}
 </details>;
}
function OpeningForm({draftId,opening}:Props){
 const initialAnchors=opening.anchors.length<=2?opening.anchors:[];
 const [names,setNames]=useState([initialAnchors[0]||'',initialAnchors[1]||'',opening.follower]);
 const [stocks,setStocks]=useState<OpeningStock[]>([]);
 const [mode,setMode]=useState(''),[anchorPct,setAnchorPct]=useState(''),[followerPct,setFollowerPct]=useState('');
 const [anchorTrigger,setAnchorTrigger]=useState<'percent'|'high_open_limit'>('percent'),[notifyOutcome,setNotifyOutcome]=useState(false);
 const [until,setUntil]=useState(''),[time,setTime]=useState('');
 const [current,setCurrent]=useState<Current|null>(null),[ready,setReady]=useState(false),[error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const url='/api/opening-observation';
 useEffect(()=>{
  const controller=new AbortController();
  apiFetch(url+'?draft='+encodeURIComponent(draftId),{signal:controller.signal,cache:'no-store'}).then(async response=>{
   const data=await response.json() as ResponseData;
   if(!response.ok)throw Error(data.error||'暂时无法查看观察状态。');
   if(!controller.signal.aborted){setCurrent(data.observation??null);setReady(true);}
  }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
  return ()=>controller.abort();
 },[draftId]);
 async function act(data:Record<string,unknown>){
  setBusy(true);setError('');
  try{
   const response=await apiFetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...data,draft:draftId})});
   const result=await response.json() as ResponseData;
   if(!response.ok)throw Error(result.error||'操作未完成。');
   if(result.stocks)setStocks(result.stocks);
   if(result.observation!==undefined)setCurrent(result.observation);
  }catch(e){setError(e instanceof Error?e.message:'操作失败。');}finally{setBusy(false);}
 }
 const running=current?.state==='active';
 return <div className="personal-idea-form">
  <p>从 09:31 起按有成交的完整分钟核对。锚股先达标，跟随股须在后续另一分钟首次达到你设定的涨幅。提醒只记录条件及先后，交易由你决定。</p>
  {error&&<p role="alert">{error}</p>}
  {current&&<section><strong>{running?'正在按分钟观察':current.state==='paused'?'观察已暂停':'观察已结束'}</strong>
   <p>{current.rules.anchors.map(a=>a.name).join('、')}（{anchorDescription(current.rules)}）→ {current.rules.follower.name}（涨幅达到 {current.rules.followerPct}%）。每日到 {hm(current.rules.endMinute)}，有效至 {current.untilDay}。</p>
   {current.rules.anchorTrigger==='high_open_limit'&&<p className="muted">高开指开盘价高于昨收。分钟末处于涨停价可用于核对这个条件，期间的开板、封单队列和成交先后仍未知。</p>}
   <p>{current.rules.notifyOutcome?'当天有结论时私聊一条，包含未成立或未核实的结果。':'仅在联动成立时私聊提醒。'}</p>
   {current.recent.map(d=><article key={d.day}><p><strong>{d.day} · {states[d.state]||'观察记录'}</strong></p><p>{d.reason}{d.delivery?' · '+d.delivery:''}</p>
    {d.points.length>0&&<details><summary>查看当时的分钟价格</summary>{d.points.map(p=><p key={p.name}>{p.name} · 昨收 {p.prev}{p.open!=null&&' · 开盘 '+p.open}{p.upperLimit!=null&&' · 当日涨停价 '+p.upperLimit} · {p.prices.map(x=>x.at+' '+x.close).join(' / ')}</p>)}<small>腾讯分时，按北京时间保存。</small></details>}</article>)}
   {running&&<button className="quiet" disabled={busy} onClick={()=>act({action:'pause'})}>暂停开盘观察</button>}</section>}
  {ready&&!running&&<>
   <p>{opening.anchors.length===2?'核对图中所指的三只股票，可修改简称或填写证券代码。':'材料中提到的锚股为 '+opening.anchors.join('、')+'。本观察使用两只锚股，请自行确定要观察的组合。'}</p>
   {['锚股一','锚股二','跟随股'].map((label,i)=><label key={label}>{label}
    <input aria-label={label} maxLength={12} value={names[i]} onChange={e=>{setNames(names.map((x,n)=>n===i?e.target.value:x));setStocks([]);}}/></label>)}
   <button className="outline" type="button" disabled={busy||names.some(x=>!x.trim())} onClick={()=>act({action:'verify',terms:names})}>{busy?'处理中…':'用公开简称或代码核对'}</button>
   {stocks.length===3&&<form onSubmit={e=>{
    e.preventDefault();
    const [h,m]=time.split(':').map(Number);
    void act({action:'start',confirmed:true,untilDay:until,rules:{anchors:stocks.slice(0,2),follower:stocks[2],anchorMode:mode,
     anchorTrigger,...(anchorTrigger==='percent'?{anchorPct:Number(anchorPct)}:{}),notifyOutcome,followerPct:Number(followerPct),endMinute:h*60+m}});
   }}>
    <p>{stocks.map((s,i)=>(i===2?'跟随股 ':'锚股 ')+s.name+' '+s.symbol).join(' / ')}</p>
    <label>需要几只锚股达标<select aria-label="锚股满足方式" value={mode} required onChange={e=>setMode(e.target.value)}>
     <option value="">请选择</option><option value="any">任一只达到</option><option value="all">同一分钟两只都达到</option></select></label>
    <label>怎样判断锚股走强<select value={anchorTrigger} onChange={e=>setAnchorTrigger(e.target.value==='high_open_limit'?'high_open_limit':'percent')}>
     <option value="percent">分钟末涨幅达到设定值</option><option value="high_open_limit">高开且分钟末处于涨停价</option></select></label>
    {anchorTrigger==='high_open_limit'?<p className="muted">比较当日开盘价和昨收，再看有成交的完整分钟末价格是否等于行情源给出的当日涨停价。这个观察粒度无法核实是否秒板、是否一字封住或封单排队情况。缺少开盘价或涨停价时保留为未核实。</p>:
    <label>锚股较昨收涨幅（%）<input type="number" min="0.01" max="30" step=".01" inputMode="decimal" required value={anchorPct} onChange={e=>setAnchorPct(e.target.value)}/></label>}
    <label>跟随股较昨收涨幅（%）<input type="number" min="0.01" max="30" step=".01" inputMode="decimal" required value={followerPct} onChange={e=>setFollowerPct(e.target.value)}/></label>
    <label>每日截至（09:32–10:00）<input type="time" required min="09:32" max="10:00" value={time} onChange={e=>setTime(e.target.value)}/></label>
    <label>有效至交易日<input type="date" required value={until} onChange={e=>setUntil(e.target.value)}/></label>
    <label className="notification-option"><input type="checkbox" checked={notifyOutcome} onChange={e=>setNotifyOutcome(e.target.checked)}/>未形成联动时，也私聊告诉我结果</label>
    {notifyOutcome&&<p className="muted">当天出现明确结果时发一条。会区分锚股未达标、跟随未确认、先后不符和行情不足。</p>}
    <p>从下一个尚未开盘的交易日开始。知衡后台运行并连上飞书时发送提醒。</p>
    <button className="small-primary" disabled={busy} type="submit">确认分钟规则并启用私聊提醒</button>
   </form>}
  </>}
 </div>;
}
