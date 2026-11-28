import {createHash} from 'node:crypto';
import {now,one} from '../db';
import {permitted,requireScope,type Scope} from '../feishu/unified-store';
import {authoredPrefix,authoredRecords} from '../library/question-sources';

export type PersonalInput={text?:string;recordId?:string};
export type PersonalSource={
 id:'P1';kind:'personal';title:string;asOf:string;text:string;url:null;
 recordId?:string;recordHash?:string;
};

function recordHash(row:{id:string;text:string;createdAt:string}){
 return createHash('sha256').update(JSON.stringify([row.id,row.createdAt,row.text])).digest('hex');
}
export function listPersonalInputs(s:Scope){
 requireScope(s,true);
 return authoredRecords(s).map(row=>({...row,text:authoredPrefix(row.text)})).filter(row=>row.text);
}
export function resolvePersonalInput(s:Scope,input:PersonalInput,runId:string):PersonalSource{
 requireScope(s,true);
 const text=input.text?.trim()||'';
 if(text.length>4000)throw Error('本次想法最多可写 4000 字。');
 const submittedAt=one<{created_at:string}>('SELECT created_at FROM runs WHERE id=?',runId)?.created_at??now();
 if(input.recordId){
  const row=authoredRecords(s,{recordId:input.recordId})[0];
  if(!row)throw Error('所选原话已更正、删除或无法访问，请重新选一条。');
  const original=authoredPrefix(row.text);
  if(!original)throw Error('这条记录只有转发材料，请补写你想验证的判断。');
  const combined=text?original+'\n\n本次补充（'+submittedAt+'）\n'+text:original;
  return {id:'P1',kind:'personal',title:'我选的原话',text:combined,asOf:row.createdAt,url:null,
   recordId:row.id,recordHash:recordHash(row)};
 }
 if(!text)throw Error('写下这次想验证的想法，或选择一条自己的原话。');
 return {id:'P1',kind:'personal',title:'我这次的想法',text,asOf:submittedAt,url:null};
}
export function personalInputValid(s:Scope,source:{kind:string;recordId?:string;recordHash?:string}){
 if(source.kind!=='personal'||!permitted(s,true))return false;
 if(!source.recordId)return !source.recordHash;
 const row=authoredRecords(s,{recordId:source.recordId})[0];
 return !!row&&recordHash(row)===source.recordHash;
}
