'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {apiFetch} from './network';
import type {MaterialDraftView} from '../server/personal-watch/material-drafts';
import {OpeningObservation} from './opening-observation';
import {MaterialMarketContext} from './material-market-context';

export type MaterialChoice={id:string;title:string};
type LibraryChoice=MaterialChoice&{createdAt:string;parseState:string};
export type MaterialDraft=MaterialDraftView;
type Statement=NonNullable<MaterialDraft['body']>['steps'][number];
export type MaterialItem=MaterialChoice&{file?:File};
const maxItems=5;
const date=(iso:string)=>new Date(iso).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
const errorText=(error:unknown)=>error instanceof Error?error.message:'操作未完成，请重试。';
async function readJson<T>(res:Response):Promise<T>{
 const data=await res.json();if(!res.ok)throw Error(data.error||'读取失败，请重试。');return data;
}

function LocalThumb({file}:{file:File}){
 const [url,setUrl]=useState('');
 useEffect(()=>{const value=URL.createObjectURL(file);setUrl(value);return()=>URL.revokeObjectURL(value);},[file]);
 return url?<img src={url} alt="" className="material-thumb"/>:null;
}

function Original({source,draftId}:{source:MaterialChoice;draftId:string}){
 const [open,setOpen]=useState(false),[error,setError]=useState('');
 const [record,setRecord]=useState<{asset:{mime:string}|null;entry:{original_url:string|null};chunks:{id:string;locator:string;body:string}[]}|null>(null);
 const path='/api/library?id='+encodeURIComponent(source.id);
 useEffect(()=>{
  if(!open)return;
  const controller=new AbortController();setRecord(null);setError('');
  apiFetch(path,{cache:'no-store',signal:controller.signal}).then(res=>readJson<NonNullable<typeof record>>(res))
   .then(value=>{if(!controller.signal.aborted)setRecord(value);})
   .catch(e=>{if(!controller.signal.aborted)setError(errorText(e));});
  return()=>controller.abort();
 },[open,path]);
 return <details id={draftId+'-source-'+source.id} className="material-original" onToggle={e=>setOpen(e.currentTarget.open)}><summary>{source.title}</summary>
  {open&&<>{error&&<p role="alert">{error}</p>}{!record&&!error&&<p role="status">正在读取原件…</p>}
  {record?.asset?.mime.startsWith('image/')&&<img alt={source.title+'原图'} loading="lazy" src={path+'&original=1'}/>}
  {record?.asset&&<a href={path+'&original=1'} download>下载原始材料</a>}
  {record?.entry.original_url&&/^https?:\/\//i.test(record.entry.original_url)&&<a href={record.entry.original_url} target="_blank" rel="noreferrer">打开原始网页</a>}
  {record&&record.chunks.length>0&&<details><summary>查看原文片段</summary>{record.chunks.map(chunk=><blockquote key={chunk.id}><small>{chunk.locator}</small>{chunk.body}</blockquote>)}</details>}</>}
 </details>;
}

function Basis({item,sources,draftId}:{item:Statement;sources:MaterialChoice[];draftId:string}){
 function openSource(id:string){
  const target=document.getElementById(draftId+'-source-'+id);
  if(target instanceof HTMLDetailsElement){target.open=true;target.scrollIntoView({block:'nearest'});target.querySelector('summary')?.focus({preventScroll:true});}
 }
 return <><p>{item.text}</p><details className="strategy-sources"><summary>核对依据</summary>
 {item.citations.map((c,i)=><blockquote key={i}>{c.quote}<small>{c.locator} · <button type="button" className="quiet" onClick={()=>openSource(c.entryId)}>查看 {sources.find(s=>s.id===c.entryId)?.title||'原件'}</button></small></blockquote>)}</details></>;
}

const draftState={queued:'等待处理',running:'正在整理',failed:'未完成',stale:'来源已变更',succeeded:'待核对'};
export function MaterialStrategy({initial=[],initialNote='',drafts,ready,onChange}:{initial?:MaterialItem[];initialNote?:string;drafts:MaterialDraft[];ready:boolean;onChange:()=>Promise<void>}){
 const [items,setItems]=useState<MaterialItem[]>(initial),[note,setNote]=useState(initialNote),[picker,setPicker]=useState(false);
 const [library,setLibrary]=useState<LibraryChoice[]|null>(null),[query,setQuery]=useState(''),[reloadLibrary,setReloadLibrary]=useState(0);
 const [error,setError]=useState(''),[libraryError,setLibraryError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const [openDraft,setOpenDraft]=useState<string|null>(null);
 const [awaitingRefresh,setAwaitingRefresh]=useState(false);
 const fileInput=useRef<HTMLInputElement>(null),form=useRef<HTMLFormElement>(null),lock=useRef(false);
 const lastAttempt=useRef<{signature:string;id:string}|null>(null);
 const pickerActive=picker&&ready;
 useEffect(()=>{
  if(!pickerActive)return;
  const controller=new AbortController();setLibrary(null);setLibraryError('');
  apiFetch('/api/personal-strategy?materials=1',{cache:'no-store',signal:controller.signal})
   .then(res=>readJson<{materials:LibraryChoice[]}>(res)).then(value=>{if(!controller.signal.aborted)setLibrary(value.materials);})
   .catch(e=>{if(!controller.signal.aborted)setLibraryError(errorText(e));});
  return()=>controller.abort();
 },[pickerActive,reloadLibrary]);
 useEffect(()=>{
  if(!awaitingRefresh)return;
  if(drafts.some(d=>d.id===openDraft)){setAwaitingRefresh(false);return;}
  const timer=setInterval(()=>onChange().catch(e=>setError(errorText(e))),2400);
  return()=>clearInterval(timer);
 },[drafts,openDraft,awaitingRefresh,onChange]);
 const addFiles=useCallback((incoming:File[])=>{
  if(lock.current||!incoming.length)return;
  setError('');setNotice('');
  if(incoming.some(f=>!['image/png','image/jpeg','image/webp'].includes(f.type))){
   setError('请粘贴 PNG、JPEG 或 WebP 截图。');return;
  }
  if(incoming.some(f=>!f.size||f.size>15*1024*1024)){
   setError('单张截图需大于 0 字节且不超过 15 MB。');return;
  }
  if(items.length+incoming.length>maxItems){setError('一份草案最多使用 5 份材料，请移除一份再添加。');return;}
  const next=incoming.map((file,i)=>({id:crypto.randomUUID(),title:/^(image|blob)(\.|$)/i.test(file.name)||!file.name?'截图 '+(items.length+i+1)+'.'+(file.type==='image/jpeg'?'jpg':file.type.split('/')[1]):file.name,file}));
  setItems(previous=>[...previous,...next]);form.current?.scrollIntoView({block:'nearest'});
 },[items.length]);
 useEffect(()=>{
  const receive=(event:ClipboardEvent)=>{
   const contents=event.clipboardData;if(!contents)return;
   let images=Array.from(contents.files).filter(f=>f.type.startsWith('image/'));
   if(!images.length)images=Array.from(contents.items).filter(i=>i.kind==='file'&&i.type.startsWith('image/')).flatMap(i=>{const f=i.getAsFile();return f?[f]:[];});
   if(!images.length)return;event.preventDefault();addFiles(images);
  };
  document.addEventListener('paste',receive);
  return()=>document.removeEventListener('paste',receive);
 },[addFiles]);
 function toggleMaterial(source:MaterialChoice){
  if(lock.current)return;
  setError('');
  if(items.some(item=>item.id===source.id))setItems(old=>old.filter(item=>item.id!==source.id));
  else if(items.length>=maxItems)setError('一份草案最多使用 5 份材料。');
  else setItems(old=>[...old,{id:source.id,title:source.title}]);
 }
 async function generate(){
  if(lock.current||!ready||!items.length)return;
  if(note.trim().length>2000){setError('请将策略说明缩短到 2000 字以内。');return;}
  lock.current=true;setBusy(true);setError('');setPicker(false);
  try{
   const entryIds:string[]=[];
   for(const item of items){
    if(!item.file){entryIds.push(item.id);continue;}
    setNotice('正在保存 '+item.title+'…');
    const data=new FormData();data.set('intent','collect');data.set('eventKey',item.id);data.append('files',item.file,item.title);
    const {entryIds:saved}=await readJson<{entryIds:string[]}>(await apiFetch('/api/library',{method:'POST',body:data}));
    if(saved.length!==1)throw Error('未收到原图记录编号，请重试。');
    entryIds.push(saved[0]);
    setItems(old=>old.map(i=>i.id===item.id?{id:saved[0],title:item.title}:i));
   }
   const signature=JSON.stringify([entryIds,note.trim()]);
   if(lastAttempt.current?.signature!==signature)lastAttempt.current={signature,id:crypto.randomUUID()};
   const result=await readJson<{runId:string}>(await apiFetch('/api/personal-strategy',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'generate_material',entryIds,note:note.trim()||undefined,requestId:lastAttempt.current.id})}));
   lastAttempt.current=null;setOpenDraft(result.runId);setAwaitingRefresh(true);setItems([]);setNote('');setNotice('已接收，正在从原文整理策略。');
   await onChange();
  }catch(e){setError(errorText(e));setNotice('');}
  finally{lock.current=false;setBusy(false);}
 }
 function revise(d:MaterialDraft){
  setItems(d.sources.map(s=>({id:s.id,title:s.title})));setNote(d.note||'');setPicker(false);setError('');
  setNotice('已带回这份草案的材料，可以补图或补充说明。');
  form.current?.scrollIntoView({block:'start'});form.current?.querySelector('textarea')?.focus({preventScroll:true});
 }
 const visibleLibrary=(library||[]).filter(s=>s.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
 return <>
 <form className="material-composer" aria-label="策略截图与资料" ref={form} onSubmit={e=>{e.preventDefault();void generate();}}
  onDragOver={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.dataTransfer.dropEffect='copy';}}}
  onDrop={e=>{if(!e.dataTransfer.files.length)return;e.preventDefault();addFiles(Array.from(e.dataTransfer.files));}}>
  <h3>从截图或资料起草</h3>
  <textarea aria-label="策略资料说明" rows={2} maxLength={2000} value={note} disabled={busy} onChange={e=>setNote(e.target.value)}
   placeholder="直接粘贴截图，或拖到这里。想验证什么，也可以顺手写一句。"/>
  {items.length>0&&<ul className="material-items">{items.map(item=><li key={item.id}>{item.file&&<LocalThumb file={item.file}/>}<span>{item.title}</span>
   <button type="button" className="quiet" disabled={busy} aria-label={'移除 '+item.title} onClick={()=>setItems(old=>old.filter(i=>i.id!==item.id))}>移除</button></li>)}</ul>}
  <div className="form-actions"><button type="button" className="quiet" aria-expanded={picker} disabled={busy||!ready} onClick={()=>setPicker(!picker)}>选择已有资料</button>
   <input ref={fileInput} tabIndex={-1} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden aria-label="从设备选择截图" onChange={e=>{addFiles(Array.from(e.target.files||[]));e.target.value='';}}/>
   <button className="quiet" type="button" disabled={busy} onClick={()=>fileInput.current?.click()}>从设备选图</button></div>
  {pickerActive&&<div className="material-library">{libraryError?<p role="alert">{libraryError} <button type="button" className="quiet" onClick={()=>setReloadLibrary(x=>x+1)}>重试</button></p>:
   library===null?<p role="status">正在读取资料…</p>:<><input aria-label="筛选已有资料" value={query} onChange={e=>setQuery(e.target.value)} placeholder="按标题找资料"/>
   {visibleLibrary.map(s=><label key={s.id}><input type="checkbox" checked={items.some(i=>i.id===s.id)} onChange={()=>toggleMaterial(s)}/><span>{s.title}<small>{date(s.createdAt)}</small></span></label>)}
   {!visibleLibrary.length&&<p className="muted">{query?'没有匹配的资料。':'还没有可选资料，可以直接粘贴截图。'}</p>}</>}</div>}
  {items.length>0&&<button className="small-primary" disabled={busy||!ready}>{busy?'正在提交…':'用这些资料起草策略'}</button>}
  {error&&<p className="task-error" role="alert">{error}</p>}
  {notice&&(!drafts.some(d=>d.id===openDraft)||busy||items.length>0)&&<p role="status">{notice}</p>}
 </form>
 {drafts.map(d=><article key={d.id} className="material-draft" aria-label="资料策略草案">
  <button className="source-preview" aria-expanded={openDraft===d.id} onClick={()=>setOpenDraft(openDraft===d.id?null:d.id)}>
   <strong>{d.body?.title||d.sources[0]?.title||'资料策略草案'}</strong><span>{draftState[d.status]} · {date(d.createdAt)}</span></button>
  {openDraft===d.id&&<div className="material-detail">
   {d.status==='queued'||d.status==='running'?<p role="status">正在等待原文识别并梳理策略…</p>:null}
   {d.error&&<p role="status" className="task-error">{d.error}</p>}
   {d.note&&<p className="muted">我的说明 · {d.note}</p>}
   {d.body&&d.status==='succeeded'&&<>
    <h4>按什么顺序观察</h4><ol>{d.body.steps.map((s,i)=><li key={i}><Basis item={s} sources={d.sources} draftId={d.id}/></li>)}</ol>
    {d.body.background.length>0&&<details><summary>资料中的背景与观点</summary>{d.body.background.map((s,i)=><Basis key={i} item={s} sources={d.sources} draftId={d.id}/>)}</details>}
    {d.body.question&&<section><h4>待你确认</h4><p>{d.body.question}</p></section>}
    <p>{d.body.limitation}</p>
    <MaterialMarketContext draftId={d.id}/>
    {d.body.opening&&<OpeningObservation draftId={d.id} opening={d.body.opening}/>}
   </>}
   {d.sources.length>0&&<section><h4>来源材料</h4>{d.sources.map(s=><Original key={s.id} source={s} draftId={d.id}/>)}</section>}
   {d.sources.length>0&&['succeeded','failed','stale'].includes(d.status)&&<button className="quiet" disabled={busy||!!items.length||!!note.trim()} onClick={()=>revise(d)}>用原资料补充草案</button>}
  </div>}
 </article>)}
 </>;
}
