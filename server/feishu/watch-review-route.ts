import {createHash} from 'node:crypto';
import {all,one,type Run} from '../db';
import {readWatchReview,watchReviewSources,writeWatchFeedback} from '../personal-watch/review';
import {permitted,requireScope,type Scope} from './unified-store';

type Watch={id:string;name:string;symbol:string;until_day:string|null};
type Reply={text:string;entryIds:string[];watchReview?:string;watchReviewHash?:string;watchReviewChoices?:string[];watchNoteId?:number};
type Anchor=Pick<Reply,'watchReview'|'watchReviewChoices'|'watchNoteId'>;
const owner=(s:Scope)=>JSON.stringify([s.app,s.tenant,s.sender,s.chat,s.generation]);
function fingerprint(s:Scope,id:string,summary:string){
 return createHash('sha256').update(JSON.stringify([summary,watchReviewSources(s,id)])).digest('hex');
}
const priorScope='h.app=? AND h.tenant=? AND h.sender=? AND h.chat=? AND h.generation=? AND h.scene=\'p2p\'';

function anchor(run:Run,s:Scope,parent:string|null):Anchor|null{
 const identity=[s.app,s.tenant,s.sender,s.chat,s.generation];
 if(parent){
  const auto=one<{watch:string}>(`SELECT d.watch FROM personal_watch_review_deliveries d JOIN personal_watches w ON w.id=d.watch
   WHERE d.message_id=? AND d.status='sent' AND w.owner=?`,parent,owner(s));
  if(auto)return {watchReview:auto.watch};
 }
 // An explicitly quoted message can open a new Feishu thread. Implicit references
 // may use only the immediately preceding turn in the same thread, including intervening topic changes.
 const r=one<{result:string|null}>(`SELECT r.result FROM runs r JOIN feishu_scopes h ON h.run_id=r.id
   WHERE ${priorScope} AND r.id<>? AND r.created_at<=? AND ${parent
    ?'(h.message_id=? OR EXISTS (SELECT 1 FROM feishu_replies p WHERE p.run_id=r.id AND p.message_id=?))'
    :"h.thread=? AND julianday(?) - julianday(r.created_at) <= 1"}
   ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1`,...identity,run.id,run.created_at,...(parent?[parent,parent]:[s.thread,run.created_at]));
 return JSON.parse(r?.result||'{}').feishu||null;
}
const readCue=/复盘|回顾|回看|回忆|当时.{0,12}(为什么|为啥|怎么想|想法|依据|理由|考虑|看中)|为什么.{0,10}(没买|没做|没进|失效)|怎么失效|当时.{0,8}怎么定|(?:计划|策略).{0,8}(?:怎么样了|后来怎样|后来如何|结果如何|结果怎么样|最后怎样|最后如何|最后怎么样|执行.*怎样|执行.*如何|执行.*怎么样)|(?:那次|上次).{0,5}(?:怎么样了|后来怎样|后来如何)/;
const sourceCue=/查看依据|看依据|查看来源|看来源|回顾依据|回顾来源|当时的证据|原始依据/;
const referCue=/这条|这笔|这次|刚才|上次|那次|那个|当时|我的计划|我的策略/;
const question=/[?？]|为什么|为啥|怎么回事|是不是|有没有|是否|能不能|可以吗/;
function feedback(text:string,parent:boolean){
 if(question.test(text))return null;
 if(/^(?:请)?(?:删除|撤回)(?:这条|那条|上条|上次|我的|这次)?(?:回顾)?(?:解释|补充|反馈|理由)/.test(text))return 'delete' as const;
 if(/(?:^|[，。\s])(?:更正|纠正|改口|我补正|刚才说错了|我说错了|你理解错了|其实我当时)/.test(text))return 'correct' as const;
 if(/(?:^|[，。\s])(?:补充|我的理由是|我当时(?:没|没有|决定|考虑|想|犹豫|买|主要|看重)|我那(?:天|次)(?:没|没有|决定|考虑|想|犹豫|买)|我(?:没有|没)(?:买|做|进|跟|动手)[，,。 ]*(?:是)?因为)/.test(text)
    ||parent&&/^(?:因为|那天没(?:买|做)|当时没(?:买|做)|我的考虑是)/.test(text))return 'add' as const;
 return null;
}

function matchesName(text:string,w:Watch){
 const short=w.name.replace(/(?:科技|电子|股份|集团|设备|新材|材料)$/,'');
 return text.includes(w.name)||text.includes(w.symbol.slice(2))||(short.length>=2&&short!==w.name&&text.includes(short));
}
function candidates(s:Scope){
 return all<Watch>(`SELECT id, json_extract(rules,'$.stock.name') AS name,json_extract(rules,'$.stock.symbol') AS symbol,until_day
   FROM personal_watches WHERE owner=? ORDER BY created_at DESC,rowid DESC`,owner(s));
}
function choices(rows:Watch[]):Reply{
 const visible=rows.slice(0,6);
 return {text:'你想回顾哪一项？回复对应编号即可。\n'+visible.map(w=>w.name+' · '+w.id+(w.until_day?' · 截止 '+w.until_day:'')).join('\n'),entryIds:[],watchReviewChoices:visible.map(w=>w.id)};
}
export function reviewReplyCurrent(s:Scope,r:Reply){
 if(!r.watchReview&&!r.watchReviewChoices)return true;
 if(!permitted(s,true))return false;
 if(r.watchReviewChoices)return r.watchReviewChoices.every(id=>one('SELECT 1 FROM personal_watches WHERE id=? AND owner=?',id,owner(s)));
 const current=readWatchReview(s,r.watchReview!);
 return current!=null&&fingerprint(s,r.watchReview!,current)===r.watchReviewHash;
}

export function routeWatchReview(run:Run,s:Scope,text:string,parent:string|null):Reply|null{
 requireScope(s,true);
 const ids=[...new Set((text.match(/\bP-[\da-f]{8}\b/ig)||[]).map(x=>'P-'+x.slice(2).toLowerCase()))];
 if(/(?:另外一件事|换个话题|换个问题|无关的事|说个别的)/.test(text)||/\b[GER]-\d+\b/i.test(text))return null;
 const read=readCue.test(text),source=sourceCue.test(text),action=feedback(text,Boolean(parent));
 const context=anchor(run,s,parent);
 if(!read&&!source&&!action&&!context?.watchReviewChoices?.length&&!(context?.watchReview&&referCue.test(text)&&question.test(text)))return null;
 const rows=candidates(s);
 const named=rows.filter(w=>matchesName(text,w));
 const strategy=/策略|计划|监控|委托/.test(text);
 // New material, a market question, or a new topic in the same chat stays independent.
 if(read&&!strategy&&!ids.length&&!named.length&&!context?.watchReview&&!context?.watchReviewChoices)return null;
 if(source&&!strategy&&!ids.length&&!context?.watchReview&&!named.length)return null;
 if(action&&!context?.watchReview&&!ids.length&&!named.length&&!strategy)return null;
 const selecting=Boolean(context?.watchReviewChoices?.length)&&(
  ids.length>0&&/^P-[\da-f]{8}[。！!\s]*$/i.test(text)||named.some(w=>text===w.name||text===w.symbol||text===w.symbol.slice(2)));
 if(!read&&!action&&!source&&!selecting&&!(context?.watchReview&&/^(?:那|所以|具体|请问)?(?:我)?(?:当时|那次|这次)(?:是)?(?:怎么想|怎么考虑|为什么)/.test(text)))return null;
 const empty:Reply={text:'没有找到这项属于你的策略回顾。',entryIds:[]};
 if(ids.some(id=>!rows.some(w=>w.id===id)))return empty;
 let selected=ids.length?rows.filter(w=>ids.includes(w.id)):named;
 if(action&&parent&&context?.watchReview&&selected.length&&!selected.every(w=>w.id===context.watchReview)){
  return {text:'这段说明提到了另一项计划。请在单独一条消息中带上要补充的 P 编号和原话。',entryIds:[]};
 }
 if(!selected.length&&context?.watchReview&&(parent||referCue.test(text)||action||source)){
  selected=rows.filter(w=>w.id===context.watchReview);
 }
 if(!selected.length){
  if(!strategy)return null;
  if(!/我(?:的|之前|以前|上次|最近)|哪(?:个|项|些)|历史(?:策略|计划)|^(?:回顾|复盘)(?:一下)?(?:策略|计划)[？?。！!\s]*$/.test(text))return empty;
  if(action)return rows.length?choices(rows):empty;
  selected=rows;
 }
 if(!selected.length)return empty;
 if(selected.length!==1)return choices(selected);
 const watch=selected[0];
 const before=readWatchReview(s,watch.id);
 if(!before)return empty;
 if(!action)return {text:source?(watchReviewSources(s,watch.id)||before):before,entryIds:[],watchReview:watch.id,watchReviewHash:fingerprint(s,watch.id,before)};
 const mentionedNote=text.match(/\bF-(\d+)\b/i);
 const note=mentionedNote?Number(mentionedNote[1]):context?.watchReview===watch.id?context.watchNoteId:undefined;
 if(action!=='delete'&&text.replace(/\b[PF]-[\da-f]+\b|请|帮我|补充|更正|纠正|[：:，。\s]/gi,'').length<2){
  return {text:'你想补充或更正的原话是什么？',entryIds:[],watchReview:watch.id,watchReviewHash:fingerprint(s,watch.id,before)};
 }
 const result=writeWatchFeedback(s,watch.id,action,action==='delete'?'':text,note);
 const after=readWatchReview(s,watch.id)!;
 return {text:result,entryIds:[],watchReview:watch.id,watchReviewHash:fingerprint(s,watch.id,after),watchNoteId:Number(/^已保存(?:本人说明|更正) F-(\d+)/.exec(result)?.[1])||undefined};
}
