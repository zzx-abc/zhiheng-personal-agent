'use client';
import {useEffect,useState} from 'react';
import type {RotationRules} from '../server/personal-watch/rotation-rules';
import {apiFetch} from './network';

type Watch={id:string;draft:string;state:string;day:string;rules:RotationRules;recent:{kind:string;reason:string;delivery:string|null}[]};
async function readWatches(response:Response):Promise<Watch[]>{
 const data=await response.json();
 if(!response.ok)throw Error(data.error||'暂时无法读取题材分化观察。');
 return data.watches;
}

export function RotationStatus(){
 const [watches,setWatches]=useState<Watch[]>([]);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{
  const controller=new AbortController();
  async function refresh(){
   try{
    const response=await apiFetch('/api/rotation-watch',{cache:'no-store',signal:controller.signal});
    const data=await readWatches(response);
    if(!controller.signal.aborted){setWatches(data);setError('');}
   }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'读取观察状态失败。');}
  }
  void refresh();
  const onFocus=()=>{void refresh();};
  window.addEventListener('focus',onFocus);
  return ()=>{controller.abort();window.removeEventListener('focus',onFocus);};
 },[]);
 async function pause(watch:Watch){
  setBusy(true);
  try{
   const response=await apiFetch('/api/rotation-watch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'pause',draft:watch.draft,id:watch.id})});
   const updated=await readWatches(response);
   setWatches(current=>current.map(w=>updated.find(x=>x.id===w.id)??w));setError('');
  }catch(e){setError(e instanceof Error?e.message:'暂停观察失败。');}finally{setBusy(false);}
 }
 if(!watches.length&&!error)return null;
 return <section aria-label="开盘题材分化观察" className="personal-idea-form">
  <h4>开盘题材分化观察</h4>
  {error&&<p role="alert">{error}</p>}
  {watches.map(w=><article key={w.id}>
   <strong>{w.day} · {w.state==='active'?'私聊提醒已启用':w.state==='paused'?'已暂停':'观察已结束'}</strong>
   <p>09:31–10:00 检查完整分钟。优先看{w.rules.primary.name}，再看{w.rules.secondary.name}。窗口结束后私聊当日结果。</p>
   <details><summary>观察对象与结果</summary>
    {[w.rules.primary,w.rules.secondary].map(g=><p key={g.name}>{g.name} · {g.stocks.map(s=>s.name).join('、')}，对照{g.benchmark.name}。</p>)}
    {w.recent.map(r=><p key={r.kind}><strong>{r.kind==='summary'?'窗口小结':r.kind==='primary'?w.rules.primary.name:w.rules.secondary.name}</strong> · {r.reason}{r.delivery&&' · '+r.delivery}</p>)}
   </details>
   {w.state==='active'&&<button className="quiet" disabled={busy} onClick={()=>pause(w)}>暂停这组分化提醒</button>}
  </article>)}
 </section>;
}
