import {db,one,type Run} from '../db';
import type {ModelCall} from '../model';
import {generatePersonalDraft} from '../personal-watch/proposal';
import {personalInputValid,resolvePersonalInput} from '../personal-watch/personal-input';
import {agentCall} from '../runtime';
import {requireScope,type Scope} from './unified-store';

db.exec(`CREATE TRIGGER IF NOT EXISTS remove_personal_draft_reply_source AFTER DELETE ON records BEGIN
 UPDATE runs SET status='stale',result=NULL,error='个人草案引用的原话已删除。'
 WHERE json_extract(result,'$.feishu.personalDraftSource.recordId')=OLD.id;
END;`);

type RecordRef={recordId:string;recordHash:string};
export function personalDraftSourceVisible(s:Scope,ref:RecordRef){
 return personalInputValid(s,{kind:'personal',...ref});
}
export async function personalDraftCommand(s:Scope,run:Run,command:string,parent:string|null,call?:ModelCall){
 const match=command.match(/^(?:根据|按)(?:我的|本人)(?:想法|信息|原话|计划)(?:来)?生成(?:策略草案|策略|草案)(?:[：:\s]+([\s\S]+)|[。！!？?：:]?)$/);
 if(!match)return null;
 requireScope(s,true);
 const text=match[1]?.trim();
 if(text&&text.length>4000)return {text:'想法超过 4000 字，请截取这次制定策略所需的部分。',entryIds:[]};
 const original=parent?one<{record_id:string}>(`SELECT j.record_id FROM judgment_turns j JOIN feishu_scopes h ON j.run_id=h.run_id
  WHERE h.message_id=? AND h.app=? AND h.tenant=? AND h.sender=? AND h.chat=? AND h.generation=? AND h.scene='p2p'`,
  parent,s.app,s.tenant,s.sender,s.chat,s.generation):undefined;
 if(parent&&!original)return {text:'这条引用无法对应到你已保存的原话。请将想法接在「根据我的想法生成草案：」后重新发送。',entryIds:[]};
 if(!original&&!text)return {text:'发「根据我的想法生成草案：」并接上你的想法，或引用本私聊中已保存的一条本人原话再发这句话。',entryIds:[]};
 const input={...(original?{recordId:original.record_id}:{}),...(text?{text}:{})};
 let ref:RecordRef|undefined;
 if(original){
  try{
   const selected=resolvePersonalInput(s,input,run.id);
   if(!selected.recordHash)throw Error();
   ref={recordId:original.record_id,recordHash:selected.recordHash};
  }catch{return {text:'这段原话已更新或不可用。请引用当前原话，或直接写下此次想法。',entryIds:[]};}
 }
 const result=await generatePersonalDraft(s,run.id,input,call||agentCall(run.id,AbortSignal.timeout(150000)));
 if(ref&&!personalDraftSourceVisible(s,ref))return {text:'生成期间选定的原话发生了变化，请使用最新想法重试。',entryIds:[]};
 return {text:result.text,entryIds:[],marketProposal:result.watchId||undefined,personalDraftSource:ref};
}
