import {authorized,connection} from '../feishu/config';
import {claimDisclosureNotice,currentDisclosureNotice,finishDisclosureNotice} from './service';

type SendText = (chat:string,text:string,id:string)=>Promise<{code:number;messageId?:string}>;

// One durable receipt per finding. After an ambiguous transport failure, the
// user can still ask for the evidence in the private conversation.
export async function deliverDisclosureNotice(send:SendText,at=new Date()){
 const claimed=claimDisclosureNotice(at);
 if(!claimed)return;
 const notice=currentDisclosureNotice(claimed.id);
 const config=connection();
 if(!notice||!config||config.appId!==notice.scope.app||config.generation!==notice.scope.generation||
    !authorized(config,notice.scope.sender,notice.scope.chat)){
  finishDisclosureNotice(claimed.id,'cancelled');
  return;
 }
 try{
  const response=await send(notice.scope.chat,notice.text,notice.id);
  if(response.code===0&&response.messageId){
   finishDisclosureNotice(notice.id,'sent',response.messageId);
  }else{
   finishDisclosureNotice(notice.id,response.code>0?'failed':'unknown');
  }
 }catch{
  finishDisclosureNotice(notice.id,'unknown');
 }
}
