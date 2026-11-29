'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {signalEvidence,strategyDetail,strategyWorkspace} from '../server/personal-watch/workspace';
import type {weeklyStrategies} from '../server/personal-watch/weekly';
import type {personalDraftStatus} from '../server/personal-draft-jobs';
import type {MarketProposal} from '../server/personal-watch/proposal-store';
import {apiFetch} from './network';
import {RotationStatus} from './rotation-status';
import {MaterialStrategy,type MaterialItem,type MaterialDraft} from './material-strategy';
type Detail=Awaited<ReturnType<typeof strategyDetail>>;
type Summary=ReturnType<typeof strategyWorkspace>&{personalJob:ReturnType<typeof personalDraftStatus>;materialDrafts:MaterialDraft[]};
type Weekly=ReturnType<typeof weeklyStrategies>;
const fmt=(date:string)=>new Date(date).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
const labels:Record<string,string>={active:'观察中',draft:'待核对',holding:'持仓跟踪',paused:'已暂停',expired:'已到期',ended:'已结束'};
async function request<T>(query='',body?:unknown):Promise<T>{
 const res=await apiFetch('/api/personal-strategy'+query,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'}:{cache:'no-store'});
 const json=await res.json();if(!res.ok)throw Error(json.error||'操作未完成。');return json as T;
}
type PersonalIdea={id:string;text:string;createdAt:string};
type IdeaInput={text?:string;recordId?:string};
const pendingJob=(job:{status:string}|null|undefined)=>job?.status==='queued'||job?.status==='running';
const message=(e:unknown)=>e instanceof Error?e.message:'读取失败。';
function Sources({sources,selected}:{sources:MarketProposal['sources'];selected?:string[]}){
 return <div className="strategy-sources">{sources.filter(x=>!selected||selected.includes(x.id)).map(src=><details key={src.id}><summary>{src.title} · {src.kind==='material'?'读取于 ':''}{fmt(src.asOf)}</summary><blockquote>{src.text}</blockquote>{src.url&&<a href={src.url} target="_blank" rel="noreferrer">打开提供方来源 ↗</a>}</details>)}</div>;
}
function SignalRules({watch,id}:{watch:string;id:string}){
 const [open,setOpen]=useState(false),[v,setV]=useState<ReturnType<typeof signalEvidence>|null>(null),[error,setError]=useState('');
 useEffect(()=>{let live=true;if(open){setV(null);setError('');request<ReturnType<typeof signalEvidence>>('?watch='+encodeURIComponent(watch)+'&signal='+encodeURIComponent(id)).then(x=>{if(live)setV(x);}).catch(e=>{if(live)setError(message(e));});}return()=>{live=false;};},[watch,id,open]);
 const at=(m:number)=>Math.floor(m/60)+':'+String(m%60).padStart(2,'0');
 return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>当时的规则与行情快照</summary>{error&&<p>{error}</p>}{v&&<>
 <p>{v.version} · 冻结于 {fmt(v.frozenAt)} · {v.engine}</p>
 <p>回落 {v.rules.floor}–{v.rules.zoneTop} 元，修复 {v.rules.repairLow}–{v.rules.cap} 元。{at(v.rules.confirmFrom??870)}–{at(v.rules.confirmUntil??896)} 检查两根完整 15 分钟线及两只参照股。</p>
 <p>首笔资金上限 {v.rules.percent}%。失效价 {v.rules.stop}，{v.rules.trimLow}–{v.rules.trimHigh} 减半，余仓目标 {v.rules.target}，首次减仓后回到成本也提示退出。第 3 个交易日收盘门槛 {v.rules.timeLevel} 元。</p>
 <small>{v.source}</small>{v.quotes.map(q=><p key={q.symbol}>{q.name||q.symbol} · {fmt(q.at)} · {q.price} 元，当日低点 {q.dayLow} 元</p>)}</>}</details>;
}
function SimHandoff({detail,signal,onChange}:{detail:Detail;signal:Detail['signals'][number];onChange:()=>Promise<void>}){
 const [pasted,setPasted]=useState(''),[confirmed,setConfirmed]=useState(false),[messageText,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const order=signal.order;
 const expires=Date.parse(signal.valid_until);
 const [live,setLive]=useState(()=>Date.now()<expires);
 useEffect(()=>{setLive(Date.now()<expires);const t=setTimeout(()=>setLive(false),Math.max(0,expires-Date.now()));return()=>clearTimeout(t);},[expires]);
 if(!order||signal.kind!=='entry')return null;
 const params=detail.stock.name+' '+detail.stock.symbol+'，买入限价 '+order.limit+' 元，'+(order.shares==null?'股数待本人核对':order.shares+' 股');
 return <details className="strategy-handoff"><summary>查看委托参数与模拟回报</summary>
 <p>{params}</p><small>{live?'待本人核对':'已过信号有效期'} · {signal.id} · {signal.version}</small>
 {live&&<button type="button" className="quiet" onClick={async()=>{try{if(Date.now()>=expires){setLive(false);setMessage('信号已过期。');return;}await navigator.clipboard.writeText(params);setMessage('已复制待核对参数。');}catch{setMessage('可选择上方文字复制。');}}}>复制待核对参数</button>}
 <p className="muted">在同花顺「模拟练习」核对委托。可以把「成交」中的表头和一行结果粘贴到这里，单独记为模拟回报。</p>
 <textarea aria-label="同花顺模拟成交表" value={pasted} onChange={e=>setPasted(e.target.value)} rows={2}/>
 <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> 这行来自同花顺模拟练习</label>
 <button className="quiet" type="button" disabled={!confirmed||!pasted.trim()||busy} onClick={async()=>{setBusy(true);try{const r=await request<{message:string}>('',{action:'sim_receipt',id:detail.id,signal:signal.id,table:pasted,simulationConfirmed:confirmed});setMessage(r.message);setPasted('');setConfirmed(false);await onChange();}catch(e){setMessage(message(e));}finally{setBusy(false);}}}>关联模拟回报</button>
 {messageText&&<p role="status">{messageText}</p>}</details>;
}
function IdeaForm({text,setText,recordId,setRecordId,disabled,submit}:{
 text:string;setText:(value:string)=>void;recordId:string;setRecordId:(value:string)=>void;
 disabled:boolean;submit:(input:IdeaInput)=>void;
}){
 const [history,setHistory]=useState(Boolean(recordId));
 const [ideas,setIdeas]=useState<PersonalIdea[]|null>(null),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
 useEffect(()=>{
  if(!history)return;
  let live=true;
  setError('');setIdeas(null);
  request<{ideas:PersonalIdea[]}>('?ideas=1')
   .then(r=>{if(live)setIdeas(r.ideas);}).catch(e=>{if(live)setError(message(e));});
  return ()=>{live=false;};
 },[history,attempt]);
 useEffect(()=>{if(recordId)setHistory(true);},[recordId]);
 const selected=history?ideas?.find(i=>i.id===recordId):null;
 const invalidSelection=history&&!!recordId&&!selected;
 return <form id="personal-idea-form" className="personal-idea-form" onSubmit={e=>{
  e.preventDefault();
  if(disabled||invalidSelection||(!text.trim()&&!selected))return;
  submit({text:text.trim()||undefined,recordId:selected?.id});
 }}>
  <label htmlFor="personal-idea">{selected?'补充想法（可选）':'你的想法'}</label>
  <textarea id="personal-idea" rows={3} maxLength={4000} disabled={disabled} value={text}
   placeholder="比如：我在观察哪只股票，想等什么变化？" onChange={e=>setText(e.target.value)}/>
  <button type="button" className="quiet" aria-expanded={history} disabled={disabled}
   onClick={()=>{if(history)setRecordId('');setHistory(!history);}}>{history?'收起历史记录':'选择一条历史记录'}</button>
  {history&&<div className="personal-idea-history">
   {error?<div role="alert">{error} <button type="button" className="quiet" onClick={()=>setAttempt(attempt+1)}>重新读取</button></div>
    :ideas===null?<p role="status">正在读取你的记录…</p>
    :ideas.length?<><label htmlFor="personal-idea-history">历史原话</label>
     <select id="personal-idea-history" disabled={disabled} value={recordId} onChange={e=>setRecordId(e.target.value)}>
      <option value="">选择记录</option>
      {ideas.map(i=><option key={i.id} value={i.id}>{fmt(i.createdAt)} · {i.text.slice(0,65)}</option>)}
     </select></>:<p className="muted">暂无可用于策略的历史原话，可以直接写下想法。</p>}
   {selected&&<blockquote>{selected.text}</blockquote>}
   {ideas&&invalidSelection&&<p role="status">这条记录已不可用，请重新选择或收起历史记录。</p>}
  </div>}
  <button className="small-primary" type="submit" disabled={disabled||invalidSelection||(!text.trim()&&!selected)}>生成个人草案</button>
 </form>;
}

export function PersonalStrategyPanel({initial,materials,initialNote}:{initial?:string|null;materials?:MaterialItem[];initialNote?:string}){
 const [data,setData]=useState<Summary|null>(null),[key,setKey]=useState<string|null>(initial??null),[detail,setDetail]=useState<Detail|null>(null);
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState(''),[day,setDay]=useState(''),[capital,setCapital]=useState(''),[replayDay,setReplayDay]=useState('');
 const [ideaOpen,setIdeaOpen]=useState(false),[ideaText,setIdeaText]=useState(''),[ideaRecord,setIdeaRecord]=useState('');
 const refresh=useCallback(async()=>{setData(await request<Summary>());},[]);
 const reload=useCallback(async()=>{await refresh();if(key)setDetail(await request<Detail>('?watch='+encodeURIComponent(key)));},[refresh,key]);
 useEffect(()=>{let live=true;setDetail(null);setError('');request<Summary>().then(x=>{if(live)setData(x);}).catch(e=>{if(live)setError(message(e));});
  if(key)request<Detail>('?watch='+encodeURIComponent(key)).then(x=>{if(live)setDetail(x);}).catch(e=>{if(live)setError(message(e));});return()=>{live=false;};},[key]);
 const marketPending=pendingJob(data?.job),personalPending=pendingJob(data?.personalJob),pending=marketPending||personalPending||!!data?.materialDrafts?.some(pendingJob);
 useEffect(()=>{if(!pending)return;const t=setInterval(()=>{refresh().catch(e=>setError(message(e)));},2400);return()=>clearInterval(t);},[pending,refresh]);
 async function act(body:Record<string,unknown>,done=''){setBusy(true);setNotice('');setError('');try{const r=await request<{message?:string}>('',body);setNotice(r.message||done);await reload();}catch(e){setError(message(e));}finally{setBusy(false);}}
 const detailRef=useRef<HTMLElement>(null);
 useEffect(()=>{
  if(detail?.id)detailRef.current?.scrollIntoView({block:'start'});
 },[detail?.id]);
 function openPlan(id:string){
  setDay('');setCapital('');setReplayDay('');setNotice('');
  if(key===id)detailRef.current?.scrollIntoView({block:'start'});
  else setKey(id);
 }
 function supplementIdea(){
  const prior=data?.personalJob?.input;
  if(!ideaText.trim()&&!ideaRecord&&prior){
   setIdeaText(prior.text||'');
   setIdeaRecord(prior.recordId||'');
  }
  setIdeaOpen(true);
  requestAnimationFrame(()=>document.getElementById('personal-idea')?.focus());
 }
 const latest=detail?.versions[0];
 return <section className="strategy-panel"><div className="form-actions strategy-paths">
  <button className="small-primary" disabled={busy||marketPending||!data?.ready} onClick={()=>act({action:'generate'},'已安排从主题雷达选取三只股票。')}>根据市场生成草案</button>
  <button className="outline" aria-expanded={ideaOpen} aria-controls="personal-idea-form" disabled={!data?.ready} onClick={()=>setIdeaOpen(!ideaOpen)}>根据我的想法生成草案</button>
 </div>
 {data&&!data.ready&&<p>请先配置飞书应用机器人并向知衡本人私聊发送一条消息。个人策略会沿用这个私聊的授权与提醒。</p>}
 {ideaOpen&&<IdeaForm text={ideaText} setText={setIdeaText} recordId={ideaRecord} setRecordId={setIdeaRecord} disabled={busy||personalPending||!data?.ready} submit={input=>act({action:'generate_personal',...input})}/>}
 {data?.ready&&<RotationStatus/>}
 <MaterialStrategy initial={materials} initialNote={initialNote} drafts={data?.materialDrafts||[]} ready={!!data?.ready} onChange={refresh}/>
 {data?.job&&<p role="status"><strong>市场草案</strong> · {marketPending?'正在检查主题、行情和资料…':data.job.error||data.job.summary} {data.job.watch&&<button className="quiet" onClick={()=>openPlan(data.job!.watch!)}>核对新草案 →</button>}</p>}
 {data?.personalJob&&<p role="status"><strong>个人想法草案</strong> · {personalPending?'正在根据你的原话核对行情与规则…':data.personalJob.error||data.personalJob.summary} {data.personalJob.watch
  ?<button className="quiet" onClick={()=>openPlan(data.personalJob!.watch!)}>核对个人草案 →</button>
  :!personalPending&&<button className="quiet" onClick={supplementIdea}>补充想法</button>}</p>}
 {error&&<p className="weekly-status" role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 {data?.ready&&!data.plans.length&&!data.materialDrafts?.length&&!pending&&<p className="muted">还没有个人策略。生成后可以先看原始证据，再决定是否启用。</p>}
 {data?.plans.map(p=><button className="source-preview" aria-pressed={key===p.id} key={p.id} onClick={()=>openPlan(p.id)}><strong>{p.name}</strong> · {labels[p.state]||p.state}<span>{p.origin==='personal'?'我的想法':p.origin==='market'?'市场信息':'本人计划'} · {p.id}</span></button>)}
 {detail&&<article ref={detailRef} className="weekly-card"><h3>{detail.stock.name} · {labels[detail.state]||detail.state}</h3>
 {detail.proposal?.origin==='personal'&&<section className="personal-idea-origin"><h4>这份草案根据你的原话提出</h4>
  {detail.proposal.sources.filter(src=>src.kind==='personal').map(src=><div key={src.id}><small>{src.title} · {fmt(src.asOf)}</small><blockquote>{src.text}</blockquote></div>)}
  {detail.proposal.constraints?.length?<><h4>沿用你明确写下的数值条件</h4>
   <ul>{Array.from(new Set(detail.proposal.constraints.map(c=>c.quote))).map(quote=><li key={quote}>{quote}</li>)}</ul>
   <p className="muted">其余数值为模型建议，启用前请逐条核对。</p></>:<p className="muted">草案中的数值为模型建议，启用前请逐条核对。</p>}

 </section>}
 {detail.proposal&&<><p>{detail.proposal.theme} · {detail.proposal.checkRef} · {fmt(detail.proposal.createdAt)}</p>{detail.proposal.reasons.map(r=><section key={r.label}><h4>{r.label}</h4><p>{r.text}</p><Sources sources={detail.proposal!.sources} selected={r.sourceIds}/></section>)}</>}
 <details open={detail.state==='draft'}><summary>逐条核对策略规则</summary><p className="strategy-rules">{detail.card}</p></details>
 {['draft','paused'].includes(detail.state)&&<div className="strategy-action"><label>入场截止交易日 <input type="date" value={day} onChange={e=>setDay(e.target.value)}/></label><label>账户资金（可选，元） <input type="number" min="0.01" step="0.01" value={capital} onChange={e=>setCapital(e.target.value)}/></label><button className="small-primary" disabled={busy||!day||!!capital&&Number(capital)<=0} onClick={()=>act({action:'activate',id:detail.id,date:day,capital:capital?Number(capital):undefined})}>核对后启用</button></div>}
 {['active','holding'].includes(detail.state)&&<button className="quiet" disabled={busy} onClick={()=>act({action:'pause',id:detail.id})}>暂停监控</button>}
 {latest&&<section><h4>本机模拟与留出验证</h4><p className="muted">版本 {latest.id}。启用模拟后从下一个交易日积累分钟数据。回放仅使用版本冻结后的可用记录。</p>
 <button className="quiet" disabled={busy||(!detail.paper?.enabled&&!['active','holding'].includes(detail.state))} onClick={()=>act({action:'paper',id:latest.id,enabled:!detail.paper?.enabled},detail.paper?.enabled?'已暂停本机模拟。':'已启用本机模拟。')}>{detail.paper?.enabled?'暂停本机模拟':'启用本机模拟'}</button>
 <div className="strategy-action"><label>回放交易日 <input type="date" value={replayDay} onChange={e=>setReplayDay(e.target.value)}/></label><button className="quiet" disabled={busy||!replayDay} onClick={()=>act({action:'replay',id:latest.id,date:replayDay},'已核对当日分钟覆盖，结果见下方。')}>回放这一天</button></div>
 {detail.paper&&<p className="muted">独立模拟账户以 {detail.paper.costs.initialCash.toLocaleString()} 元起算。滑点 {detail.paper.costs.slippageBps} 个基点，佣金 {detail.paper.costs.commissionBps} 个基点、最低 {detail.paper.costs.minCommission} 元，另计过户与卖出费用。{detail.paper.startsOn?' 首个留出日 '+detail.paper.startsOn+'。':''}</p>}
 {detail.paper?.error&&<p role="status">{detail.paper.error}</p>}
 {detail.paper?.days.slice(-5).map(d=><p key={d.date}>{d.date} · {d.state} · {d.reason}</p>)}</section>}
 {!!detail.signals.length&&<section><h4>检查器留下的信号</h4>{detail.signals.map(sig=><div className="weekly-item" key={sig.id}><p>{fmt(sig.at)} · {sig.reason}</p><small>{sig.id} · 有效至 {fmt(sig.valid_until)}</small><SignalRules watch={detail.id} id={sig.id}/><SimHandoff detail={detail} signal={sig} onChange={reload}/></div>)}</section>}
 </article>}</section>;
}

export function WeeklyStrategyPanel({week='recent',openPlan}:{week?:string;openPlan:(id:string)=>void}){
 const [opened,setOpen]=useState(false),[items,setItems]=useState<Weekly|null>(null),[error,setError]=useState('');
 useEffect(()=>{let live=true;if(opened){setItems(null);setError('');request<{items:Weekly}>('?week='+encodeURIComponent(week)).then(x=>{if(live)setItems(x.items);}).catch(e=>{if(live)setError(message(e));});}return()=>{live=false;};},[opened,week]);
 return <details className="strategy-weekly" onToggle={e=>setOpen(e.currentTarget.open)}><summary>{week==='recent'?'最近 7 天的个人策略':'这一期的个人策略'}</summary>
 {error&&<p role="alert">{error}</p>}{items?.length===0&&<p className="muted">这个时段没有可回顾的个人策略记录。</p>}
 {items?.map(p=><article className="weekly-logic" key={p.id}><h3>{p.name}</h3><h4>当初为什么提出</h4><p>{p.basis}</p><Sources sources={p.sources}/>
 <h4>后来有没有触发</h4><p>{p.state} · 检查覆盖 {p.coverage.days} 天，共 {p.checks} 次，其中 {p.coverage.unknowns} 次缺少可核验数据</p>{p.latest&&<p>{p.latest}</p>}
 <h4>触发后发生了什么</h4><p>{p.registered.length?'本人登记：'+p.registered.map(t=>fmt(t.at)+' '+t.detail).join('，'):'本期没有本人登记的实际成交。'}</p>
 <p>本期新记入的本机模拟成交 {p.simulated.length} 笔，同花顺模拟回报 {p.broker.length} 笔。</p>
 {p.paperDays.map((d,i)=><p className="muted" key={i}>{d.date} · {d.state} · {d.reason} {d.outcomes.map(o=>o.outcome).join('、')}</p>)}
 {p.simulated.map((x,i)=><small key={i}>{fmt(x.at)} · 本机模拟{x.side==='buy'?'买入':'卖出'} {x.shares} 股 × {x.price} 元 · 费用 {x.fee} 元<br/></small>)}
 {p.broker.map((x,i)=><small key={i}>{fmt(x.filled_at)} · 同花顺模拟买入 {x.shares} 股 × {x.price} 元 · {fmt(x.imported_at)} 导入<br/></small>)}
 <button className="quiet" onClick={()=>openPlan(p.id)}>查看原始策略与证据 →</button></article>)}</details>;
}
