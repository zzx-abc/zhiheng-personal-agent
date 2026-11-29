'use client';
import {useEffect,useState} from 'react';
import {apiFetch} from './network';
import type {MarketLine} from '../server/personal-watch/market-environment';
type View={available:boolean;pending:boolean;enabled:boolean;firstDay:string|null;checks:{day:string;checked:string;session:number|null;lines:MarketLine[]}[]};
export function MaterialMarketContext({draftId}:{draftId:string}){
 const [view,setView]=useState<View|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[first,setFirst]=useState('');
 useEffect(()=>{
  const c=new AbortController();setView(null);setError('');
  let timer:ReturnType<typeof setTimeout>|undefined;
  async function refresh(){
   try{
    const r=await apiFetch('/api/material-market?draft='+encodeURIComponent(draftId),{signal:c.signal,cache:'no-store'});
    const v=await r.json();if(!r.ok)throw Error(v.error);if(c.signal.aborted)return;
    setView(v);if(timer===undefined)setFirst(v.firstDay||'');
    if(v.pending&&v.available)timer=setTimeout(refresh,3500);
   }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'读取市场环境失败。');}
  }
  void refresh();return ()=>{c.abort();clearTimeout(timer);};
 },[draftId]);
 async function act(action:'configure'|'check',enabled=view?.enabled){
  setBusy(true);setError('');
  try{
   const r=await apiFetch('/api/material-market',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(
    action==='check'?{action,draft:draftId}:{action,draft:draftId,enabled,firstDay:first||null})});
   const v=await r.json();if(!r.ok)throw Error(v.error);setView(v);setFirst(v.firstDay||'');
  }catch(e){setError(e instanceof Error?e.message:'无法读取市场资料。');}finally{setBusy(false);}
 }
 if(!view?.available)return error?<p role="alert">{error}</p>:null;
 const latest=view.checks[0];
 const gaps=latest?.lines.filter(l=>l.value==='缺数据'||/尚未取得|未取得|缺少上一交易日|暂无上一个|缺少同口径/.test(l.meaning));
 const next=gaps?.length?'下一次先核对'+gaps.map(l=>l.label).join('、')+'的可比数据，再判断市场前提有没有变化。':'下一次对照同口径的收盘数据，看今天的变化能否延续。';
 return <section className="strategy-market-context"><h4>市场环境</h4>
 {latest?<><p><strong>{latest.day}</strong>{latest.session?' · 自选起点第 '+latest.session+' 个交易日':''}</p>
 <ul>{latest.lines.map(l=><li key={l.label}><strong>{l.label} · {l.value}</strong><p>{l.meaning}</p>
 {l.links.map((url,i)=><a key={url} href={url} target="_blank" rel="noreferrer">{l.links.length===2?['沪市数据','深市数据'][i]:'查看数据来源'} </a>)}</li>)}</ul>
 <p>{next}</p><small>核对时间 {new Date(latest.checked).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}（北京时间）</small></>:<p role="status">{view.pending?'正在核对最近收盘的市场数据…':'用最近已收盘的数据核对资料中提到的指标。'}</p>}
 <div className="form-actions"><button type="button" className="small-primary" disabled={busy} onClick={()=>act('check')}>{busy?'处理中…':'核对市场环境'}</button>
 <button type="button" className="quiet" disabled={busy} onClick={()=>act('configure',!view.enabled)}>{view.enabled?'暂停收盘跟进':'每个交易日收盘后跟进'}</button></div>
 {view.enabled&&<p>已开启。知衡后台运行时每日核对，结果保存在这里。</p>}
 <details><summary>观察起点与历史</summary><label>第一个交易日（可选） <input type="date" value={first} onChange={e=>setFirst(e.target.value)}/></label>
 <button type="button" className="quiet" disabled={busy||first===(view.firstDay||'')} onClick={()=>act('configure')}>保存起点</button>
 {view.checks.slice(1).map(c=><p key={c.day}>{c.day} · {c.lines.map(l=>l.label+' '+l.value).join('，')}</p>)}</details>
 {error&&<p role="alert">{error}</p>}</section>;
}
