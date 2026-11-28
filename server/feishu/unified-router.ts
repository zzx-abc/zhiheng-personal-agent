import {personalDraftCommand} from './personal-draft';
import {routeDisclosureFollow,type DisclosureReply} from '../disclosure-follow/chat';
import {dismissQuotedQuestion,questionReceiptRef,quotedQuestionEvidence} from '../library/question-receipt';
import {dilemmaFollowup} from './dilemma-followup';
import {routeWatchReview} from './watch-review-route';
import {watchCommand} from '../personal-watch/service';
import {describeProposalEvidence,generateMarketDraft} from '../personal-watch/proposal';
import {correctAssociation,judgmentChat} from './judgment-chat';
import {routeResearch} from '../goal-research/route';
import {wantsEvidence} from '../observation/evidence-brief';
import {routeCheck} from './radar-checks';
import {randomBytes} from 'node:crypto';
import {z} from 'zod';
import {one,all,exec,now,transaction,type Run} from '../db';
import {agentCall} from '../runtime';
import type {ModelCall} from '../model';
import {entry,ingest,annotate,search,intent} from '../library/service';
import {answerRecords} from '../library/answers';
import {observationSummary,setObservationStatus} from '../observation/service';
import {readPost} from './content';
import {scopeFor,requireScope,profile,taskAllowed,eventBy,eventBySignal,mapped,candidates,previous,eventText,type Scope,type RadarEvent} from './unified-store';
export type Routed=DisclosureReply & {personalDraftSource?:{recordId:string;recordHash:string};marketProposal?:string;text:string;entryIds:string[];events?:string[];checks?:string[];conversation?:boolean;watchReview?:string;watchReviewHash?:string;watchReviewChoices?:string[];watchNoteId?:number;questionEvidenceParent?:string;evidenceFingerprint?:string};
const personal=/(我的|个人|之前保存|结合.{0,16}(资料|笔记|研报)|收藏|记下来|存下来|记录|暂停|停止)/;
const save=/(记下来|存下来|收藏|保存|收录)/;
function lookup(s:Scope,text:string,row:any){const explicit=[...text.matchAll(/\bE-(\d+)\b/gi)].map(x=>+x[1]);if(explicit.length)return [...new Set(explicit)].map(n=>eventBy(s,n)).filter((x):x is RadarEvent=>!!x);for(const parent of [row.parent,s.thread])if(parent){const result=mapped(s,parent);if(result.length)return result;}return [];}
function choice(s:Scope){const list=candidates(s);return '请给出事件编号，或回复对应提醒并 @知衡。'+(list.length?'可查询：'+list.map(e=>'E-'+e.number+'（'+JSON.parse(e.payload).names?.join('/')+'）').join('、'):'当前没有可查询事件。');}
function handoff(s:Scope,e:RadarEvent){requireScope(s);let h=one<any>('SELECT * FROM feishu_handoffs WHERE app=? AND tenant=? AND source_message=? AND sender=?',s.app,s.tenant,s.messageId,s.sender);if(!h){const code='H-'+randomBytes(6).toString('hex').toUpperCase();exec('INSERT INTO feishu_handoffs VALUES(?,?,?,?,?,?,?,?,?,?,?)',code,s.app,s.tenant,s.sender,s.chat,s.messageId,e.id,'personal_analysis',new Date(Date.now()+30*60000).toISOString(),'pending',now());h={code};}return `个人分析只在私聊处理。请在知衡应用机器人私聊发送 ${h.code}（30分钟有效，仅本人可接续）。尚未向私聊发送消息。`;}
export async function chat(run:Run,text:string,callOverride?:ModelCall):Promise<Routed>{const schema=z.object({answer:z.string().min(1).max(2400)});try{const call=callOverride||agentCall(run.id,AbortSignal.timeout(100000));const scope=scopeFor(run.id);
 if(scope&&profile()&&scope.scene==='p2p'){
  const personalReply=await judgmentChat(run,scope,text,call);
  if(personalReply)return personalReply;
 }
 const history=scope?all<{result:string;content:string}>("SELECT r.result,i.content FROM feishu_scopes s JOIN runs r ON r.id=s.run_id JOIN feishu_inbox i ON i.run_id=r.id WHERE s.app=? AND s.tenant=? AND s.chat=? AND s.thread=? AND s.sender=? AND s.generation=? AND r.status='succeeded' AND r.id!=? ORDER BY r.created_at DESC LIMIT 8",scope.app,scope.tenant,scope.chat,scope.thread,scope.sender,scope.generation,run.id).filter(x=>JSON.parse(x.result||'{}').feishu?.conversation===true&&(!JSON.parse(x.result||'{}').feishu?.judgment||/^(接着|继续|你刚才|你说的|这个问题|为什么这样)/.test(text))).slice(0,3).reverse().map(x=>({question:String(JSON.parse(x.content).text||'').slice(0,1000),answer:JSON.parse(x.result).feishu.text.slice(0,1500)})):[];const result=schema.parse(await call('你是知衡，帮助个人理清投资思路。此次仅为会话问答，无资料检索、实时行情或执行工具。不要声称查过资料、记住规则、保存或创建任务；不了解的信息明确说不知道。不给收益承诺。返回JSON {answer}。',JSON.stringify({question:text.slice(0,5000),history}),schema));return {text:result.answer,entryIds:[],conversation:true};}catch{return {text:'这次对话未完成，原始问题已保留。模型可能暂时不可用或预算不足；没有创建资料或任务，可以稍后重新提问。',entryIds:[]};}}
export async function routeUnified(run:Run,row:any,callOverride?:ModelCall):Promise<Routed|null>{const s=scopeFor(run.id);if(!s||!profile())return null;requireScope(s);const content=JSON.parse(row.content),post=row.type==='post'?readPost(content):null;let text=(post?post.text:row.type==='text'?String(content.text||''):'').replace(/@_user_\d+/g,'').trim();
 // Do not even call library target resolution before the scene decision.
 if(s.scene==='group'&&row.type!=='text'&&!(post&&!post.attachments.length&&!post.unsupported.length))return {text:'群里仅解释雷达信号；资料请发到知衡私聊。',entryIds:[]};
 if(s.scene==='p2p'&&(row.type==='text'||post&&!post.attachments.length&&!post.unsupported.length)){
  if(/^根据市场生成草案[。！!？?]?$/.test(text)){
   const proposal=await generateMarketDraft(s,run.id,callOverride||agentCall(run.id,AbortSignal.timeout(120000)));
   return {text:proposal.text,entryIds:[],marketProposal:proposal.watchId||undefined};
  }
  const personalDraft=await personalDraftCommand(s,run,text,row.parent,callOverride);
  if(personalDraft)return personalDraft;
  const evidence=text.match(/^草案依据\s+(P-[0-9a-f]{8})$/i);
  if(evidence){
   const id=evidence[1];
   const answer=describeProposalEvidence(s,id);
   return {text:answer,entryIds:[],marketProposal:answer.startsWith('未找到')?undefined:id};
  }
  const followed=routeDisclosureFollow(run,s,text,row.parent);
  if(followed)return followed;
 }
 if(s.scene==='p2p'&&row.type==='text'&&row.parent&&/^(?:看依据|查看依据|看看原文|看原文|原文|看上下文)[。！!\s]*$/.test(text)){
  const evidence=quotedQuestionEvidence(s,row.parent);
  if(evidence)return {text:evidence.match.title+' · '+evidence.match.locator+'\n'+evidence.excerpt,entryIds:[evidence.match.entryId],
   questionEvidenceParent:row.parent,evidenceFingerprint:evidence.match.sourceKey};
  if(questionReceiptRef(s,row.parent))return {text:'这条回执引用的关联已经更新或撤回。可回到资料查看当前原文。',entryIds:[]};
 }
 if(s.scene==='p2p'&&row.type==='text'&&/^(?:不是这个问题|这份材料和那个问题无关|这份资料和那个问题无关)[。！!\s]*$/.test(text)&&row.parent){
  if(dismissQuotedQuestion(s,row.parent))return {text:'已移除这份材料与那个问题的关联。原材料和你当时的想法都已保留。',entryIds:[]};
 }
 if(s.scene==='p2p'&&(row.type==='text'||post&&!post.attachments.length&&!post.unsupported.length)){const watch=await watchCommand(s,text,callOverride||agentCall(run.id,AbortSignal.timeout(100000)));if(watch)return {text:watch,entryIds:[]};const review=routeWatchReview(run,s,text,row.parent);if(review)return review;const correction=correctAssociation(run,s,text,row.parent);if(correction)return correction;
  if(row.type==='text'){
   const followup=dilemmaFollowup(run,s,text,row.parent);
   if(followup)return judgmentChat(run,s,text,callOverride||agentCall(run.id,AbortSignal.timeout(100000)),followup);
  }
  const result=await routeResearch(run,s,text,row.parent,callOverride);if(result)return result;}
 const checkReply=routeCheck(s,text,row);if(checkReply)return checkReply;
 let events=lookup(s,text,row);
 const hcode=text.match(/\bH-[A-F0-9]{12}\b/i)?.[0].toUpperCase();if(hcode){requireScope(s,true);const h=one<any>("SELECT * FROM feishu_handoffs WHERE code=? AND app=? AND tenant=? AND sender=? AND status='pending' AND expires_at>?",hcode,s.app,s.tenant,s.sender,now());if(!h)return {text:'交接不存在、已处理或已过期。请直接发送需要分析的事件编号。',entryIds:[]};const e=eventBySignal(s,h.signal_id);if(!e)return {text:'当前无法访问该事件。',entryIds:[]};events=[e];text='结合我的资料解释 E-'+e.number;/* Mark consumed only after a verifiable response below. */}
 if(s.scene==='group'){if(events.length!==1)return {text:choice(s),entryIds:[]};const e=events[0];if(personal.test(text))return {text:handoff(s,e),entryIds:[],events:[e.id]};const prior=/上次|变化|不同|比较/.test(text)?previous(s,e):null;return {text:eventText(e,wantsEvidence(text),text)+(/上次|变化|不同|比较/.test(text)?prior?'\n比较对象：同任务、对象、条件、阶段、规则版本和轮次的上一事件。\n'+eventText(prior):'\n没有找到同任务、对象、条件、阶段与规则版本的上一事件，不能拿其他主题代替。':''),entryIds:[],events:[e.id]};}
 requireScope(s,true);
 if(/^(暂停|停止)/.test(text)){const tasks=observationSummary().filter(t=>taskAllowed(s,t.id));const target=text.replace(/^(暂停|停止)\s*(任务[：:]?)?/,'').replace(/(?:这个任务|任务)?[。！!\s]*$/,'').trim();const exact=tasks.filter(t=>target===t.id||target===t.title);if(exact.length!==1)return {text:'请明确要暂停的完整任务名称或编号。主题可能只是一个多主题任务的一部分，不能据此暂停整项。\n'+tasks.slice(0,5).map(t=>`${t.title}：${t.status}（${t.id}）`).join('\n'),entryIds:[]};setObservationStatus(exact[0].id,'pause');return {text:'已暂停任务：'+exact[0].title+'。未修改其他任务。',entryIds:[]};}
 if(/^(列出|查看|我的).{0,5}(雷达)?任务$/.test(text))return {text:observationSummary().filter(t=>taskAllowed(s,t.id)).map(t=>`${t.title}：${t.status}（${t.id}）`).join('\n')||'没有授权任务。',entryIds:[]};
 const wantsEvent=/\bE-\d+\b|这条|刚才那个|这次提醒|信号|群里/.test(text)||!!hcode||events.length>0;
 if(wantsEvent){if(events.length!==1)return {text:choice(s),entryIds:[]};const e=events[0];
  if(save.test(text)){const saved=(()=>{requireScope(s,true);const old=one<{entry_id:string}>('SELECT entry_id FROM feishu_event_records WHERE signal_id=? AND owner=?',e.id,'local');if(old){if(!one('SELECT id FROM library_annotations WHERE entry_id=? AND body=?',old.entry_id,text))annotate(old.entry_id,text);return {key:old.entry_id,duplicate:true};}const value=ingest({text:'市场事件快照（系统记录，不是用户观点）\n'+eventText(e),instruction:text,intent:'collect',channel:'feishu',eventKey:JSON.stringify([s.app,s.tenant,'save-event',e.id]),sender:s.sender,conversation:s.chat,messageId:s.messageId});const key=value.entryIds[0];exec('UPDATE library_entries SET metadata=? WHERE id=?',JSON.stringify({origin:'radar_event',signalId:e.id,eventRef:'E-'+e.number,sourceRun:e.run_id}),key);exec('INSERT INTO feishu_event_records VALUES(?,?,?)',e.id,'local',key);return {key,duplicate:false};})();return {text:`${saved.duplicate?'已关联已有收藏并保留本次说明':'已收藏事件与原话'}：E-${e.number}。未创建或启用监控任务。记录 ${saved.key}`,entryIds:[saved.key],events:[e.id]};}
  if(personal.test(text)){requireScope(s,true);const found=await search(text.replace(/\bE-\d+\b/gi,'')+' '+(JSON.parse(e.payload).names||[]).join(' '));requireScope(s,true);const keys=found.results.slice(0,3).map(x=>x.id);if(!keys.length)return {text:eventText(e,wantsEvidence(text),text)+'\n没有找到匹配的有效个人资料，不能判断它验证了你此前的产业问题。',entryIds:[],events:[e.id]};
   for(const key of keys)exec('INSERT OR REPLACE INTO library_run_sources VALUES(?,?,?)',run.id,key,entry(key).version);
   const answer=await answerRecords((text+'\n市场事件（仅当时价格/条件，不替代订单、收入证据）：\n'+eventText(e)).slice(0,2000),keys,callOverride);requireScope(s,true);for(const x of all<{entry_id:string;version:number}>('SELECT * FROM library_run_sources WHERE run_id=?',run.id))if(entry(x.entry_id).version!==x.version)throw Error('来源已更新');if(hcode)exec("UPDATE feishu_handoffs SET status='completed' WHERE code=?",hcode);return {text:eventText(e,wantsEvidence(text),text)+'\n资料分析（模型判断）：\n'+answer.answer+'\n'+answer.citations.map(x=>'资料引用：'+x.quote).join('\n')+'\n待核实：'+answer.unknowns.join('；'),entryIds:keys,events:[e.id]};}
  const prior=/上次|变化|不同/.test(text)?previous(s,e):null;return {text:eventText(e,wantsEvidence(text),text)+(/上次|变化|不同/.test(text)?prior?'\n同任务/对象/条件/阶段/版本的上一事件：\n'+eventText(prior):'\n没有可比的上一事件。':''),entryIds:[],events:[e.id]};
 }
 // The old library handler continues to own attachments, explicit collection and record commands.
 const recordCommand=/^(补充|纠正|不是这个意思|重试整理|继续整理|重新整理|确认删除|删除|找回|搜索|检索|帮我找|我上次存|原文|关联|收藏|确认收录|存一下|帮我收一下|这篇存一下)/.test(text);
 if(row.type==='file'||row.type==='image'||/^[对比分析追问比较].*[0-9a-f]{8}-/.test(text)||post?.attachments.length||post?.unsupported.length||/https:\/\//.test(text)||recordCommand||['collect','note'].includes(intent(text)||'pending')||row.parent&&one('SELECT message_id FROM feishu_private_refs WHERE message_id=? AND chat=? AND app=? AND tenant=? AND sender=?',row.parent,s.chat,s.app,s.tenant,s.sender))return null;
 return chat(run,text,callOverride);
}
