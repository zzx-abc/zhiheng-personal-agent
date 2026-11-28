import {strategyCard} from './strategy-card';
import {connection} from './config';
import {db,exec,transaction} from '../db';
import type {WSClient} from '@larksuiteoapi/node-sdk';
import {receiveMessage,type Transport} from './receiver';
import {MAX_BYTES} from '../library/types';
let client:any,ws:WSClient|null=null,generation=0,starting=false,retryAt=0;
export function platformText(text:string){let out='',size=0;for(const ch of text.replace(/[<>]/g,'')){size+=Buffer.byteLength(ch);if(size>23000)return out+'\n内容较长，已截断；可凭事件编号在私聊查询。';out+=ch;}return out;}
const quiet={error:()=>{},warn:()=>{},info:()=>{},debug:()=>{},trace:()=>{}};
export const wsTimeouts={handshakeTimeoutMs:15_000,wsConfig:{pingTimeout:20}};
type Status=ReturnType<WSClient['getConnectionStatus']>;
db.exec(`CREATE TABLE IF NOT EXISTS feishu_ws_health(
 id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL, phase TEXT NOT NULL, attempts INTEGER NOT NULL,
 last_attempt_ms INTEGER, next_attempt_ms INTEGER, changed_at TEXT NOT NULL)`);

// The SDK may log a signed endpoint URL. Allow only enumerated states, counters and times into diagnostics.
export function recordWsHealth(status:Status,at=new Date()){
 const state=['idle','connecting','connected','reconnecting','failed'].includes(status.state)?status.state:'failed';
 const validMs=(n:number|undefined)=>n!==undefined&&Number.isSafeInteger(n)&&n>0?n:null;
 const last=validMs(status.lastConnectTime),next=validMs(status.nextConnectTime);
 const attempts=Number.isSafeInteger(status.reconnectAttempts)&&status.reconnectAttempts>=0?status.reconnectAttempts:0;
 let phase:string=state;
 if(state==='reconnecting'||state==='connecting'){
  if(next!==null&&next>+at)phase='waiting_retry';
  // Endpoint discovery and WSS upgrade each have a 15-second deadline. Respect time intentionally spent in SDK backoff.
  else if(last!==null&&+at-Math.max(last,next||0)>45_000)phase='no_progress';
  else phase='attempting';
 }
 const observed=at.toISOString();
 transaction(()=>{
  exec('INSERT OR REPLACE INTO feishu_runtime(id,state,heartbeat) VALUES(1,?,?)',state,observed);
  exec(`INSERT INTO feishu_ws_health VALUES(1,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
   state=excluded.state,phase=excluded.phase,attempts=excluded.attempts,last_attempt_ms=excluded.last_attempt_ms,
   next_attempt_ms=excluded.next_attempt_ms,changed_at=excluded.changed_at
   WHERE (state,phase,attempts,last_attempt_ms,next_attempt_ms) IS NOT
   (excluded.state,excluded.phase,excluded.attempts,excluded.last_attempt_ms,excluded.next_attempt_ms)`,state,phase,attempts,last,next,observed);
 });
}

function closeWs(){
 ws?.close({force:true});
 ws=null;client=null;generation=0;
}
export async function syncFeishu(){
 if(starting||Date.now()<retryAt)return;
 const c=connection();
 if(!c?.enabled||process.env.AGENT_TEST_MODE==='1'){
  if(ws){closeWs();recordWsHealth({state:'idle',reconnectAttempts:0});}
  return;
 }
 if(generation===c.generation&&ws){
  recordWsHealth(ws.getConnectionStatus());
  return;
 }
 starting=true;
 try{
  closeWs();
  const Lark=await import('@larksuiteoapi/node-sdk');
  Lark.defaultHttpInstance.defaults.timeout=15_000;
  client=new Lark.Client({appId:c.appId,appSecret:c.appSecret,logger:quiet});
  const socket=new Lark.WSClient({appId:c.appId,appSecret:c.appSecret,logger:quiet,...wsTimeouts});
  ws=socket;generation=c.generation;
  await socket.start({eventDispatcher:new Lark.EventDispatcher({logger:quiet}).register({
   'im.message.receive_v1':async data=>{if(ws===socket)receiveMessage(data);}
  })});
  recordWsHealth(socket.getConnectionStatus());
 }catch{
  closeWs();retryAt=Date.now()+60_000;
  recordWsHealth({state:'failed',reconnectAttempts:0});
 }finally{starting=false;}
}
export function privateDeliveryReady(){
 const config=connection();
 return !!client&&!!config?.enabled&&config.generation===generation&&ws?.getConnectionStatus().state==='connected';
}
export async function sendFeishuText(chat:string,text:string,uuid:string){
 if(!client)throw Error('飞书应用未连接');
 const result=await client.im.message.create({params:{receive_id_type:'chat_id'},
  data:{receive_id:chat,msg_type:'text',content:JSON.stringify({text}),uuid}});
 return {code:typeof result.code==='number'?result.code:-1,messageId:result.data?.message_id};
}
export const feishuTransport:Transport={
 async send(chat,text,uuid){
  if(!text.includes('知衡｜策略观察'))return sendFeishuText(chat,platformText(text),uuid);
  if(!client)throw Error('飞书应用未连接');
  const result=await client.im.message.create({params:{receive_id_type:'chat_id'},
   data:{receive_id:chat,msg_type:'interactive',content:JSON.stringify(strategyCard(platformText(text))),uuid}});
  return {code:typeof result.code==='number'?result.code:-1,messageId:result.data?.message_id};
 },
 async download(messageId,key,type){if(!client)throw Error('飞书应用未连接');const resource=await client.im.messageResource.get({path:{message_id:messageId,file_key:key},params:{type:type==='image'?'image':'file'}});const stream=resource.getReadableStream();const parts:Buffer[]=[];let size=0;const timer=setTimeout(()=>stream.destroy(Error('附件下载超时')),20000);try{for await(const part of stream){const bytes=Buffer.from(part);size+=bytes.length;if(size>MAX_BYTES){stream.destroy();throw Error('附件超过15MB');}parts.push(bytes);}return Buffer.concat(parts);}finally{clearTimeout(timer);stream.destroy();}},
 async reply(messageId,text,uuid){if(!client)throw Error('飞书应用未连接');const card=text.includes('知衡｜策略观察')?strategyCard(platformText(text)):{config:{wide_screen_mode:true},header:{title:{tag:'plain_text',content:'知衡'}},elements:[{tag:'div',text:{tag:'plain_text',content:text}}]};const result=await client.im.message.reply({path:{message_id:messageId},data:{msg_type:'interactive',content:JSON.stringify(card),uuid}});return {code:typeof result.code==='number'?result.code:-1,messageId:result.data?.message_id};}
};
