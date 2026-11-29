'use client';
import {useEffect,useState} from 'react';
import {apiFetch} from './network';
import type {OpeningStock,OpeningRules} from '../server/personal-watch/opening-rules';

type Current={id:string;state:string;untilDay:string;rules:OpeningRules;last:string|null;
 recent:{day:string;reason:string;delivery:string|null;points:{name:string;prev:number;prices:{at:string;close:number}[]}[]}[]};
type ResponseData={observation?:Current|null;stocks?:OpeningStock[];error?:string};
type Props={draftId:string;opening:{anchors:string[];follower:string}};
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
  <p>从 09:31 起按有成交的腾讯分时价格观察先后，每个分钟标签结束后再核对。秒板、封单与一字涨停需要其他行情，本观察无法验证这些条件。</p>
  {error&&<p role="alert">{error}</p>}
  {current&&<section><strong>{running?'正在按分钟观察':current.state==='paused'?'观察已暂停':'观察已结束'}</strong>
   <p>{current.rules.anchors.map(a=>a.name).join('、')}（{current.rules.anchorMode==='all'?'两只同时':'任一只'}涨幅达到 {current.rules.anchorPct}%）→ {current.rules.follower.name}（涨幅达到 {current.rules.followerPct}%）。每日到 {hm(current.rules.endMinute)}，有效至 {current.untilDay}。</p>
   {current.recent.map(d=><article key={d.day}><p>{d.day} · {d.reason}{d.delivery?' · '+d.delivery:''}</p>
    {d.points.length>0&&<details><summary>查看当时的分钟价格</summary>{d.points.map(p=><p key={p.name}>{p.name} · 昨收 {p.prev} · {p.prices.map(x=>x.at+' '+x.close).join(' / ')}</p>)}<small>腾讯分时，按北京时间保存。</small></details>}</article>)}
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
     anchorPct:Number(anchorPct),followerPct:Number(followerPct),endMinute:h*60+m}});
   }}>
    <p>{stocks.map((s,i)=>(i===2?'跟随股 ':'锚股 ')+s.name+' '+s.symbol).join(' / ')}</p>
    <label>锚股怎样算成立<select aria-label="锚股满足方式" value={mode} required onChange={e=>setMode(e.target.value)}>
     <option value="">请选择</option><option value="any">任一只达到</option><option value="all">同一分钟两只都达到</option></select></label>
    <label>锚股较昨收涨幅（%）<input type="number" min="0.01" max="30" step=".01" inputMode="decimal" required value={anchorPct} onChange={e=>setAnchorPct(e.target.value)}/></label>
    <label>跟随股较昨收涨幅（%）<input type="number" min="0.01" max="30" step=".01" inputMode="decimal" required value={followerPct} onChange={e=>setFollowerPct(e.target.value)}/></label>
    <label>每日截至（09:32–10:00）<input type="time" required min="09:32" max="10:00" value={time} onChange={e=>setTime(e.target.value)}/></label>
    <label>有效至交易日<input type="date" required value={until} onChange={e=>setUntil(e.target.value)}/></label>
    <p>从下一个尚未开盘的交易日观察。跟随股须在锚股之后的另一分钟首次达标。知衡后台运行并连上飞书时，达标当日私聊提醒一次。</p>
    <button className="small-primary" disabled={busy} type="submit">确认分钟规则并启用私聊提醒</button>
   </form>}
  </>}
 </div>;
}
