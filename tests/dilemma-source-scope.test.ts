// Synthetic submissions only, stored in an isolated database. No files or messages are sent.
import test,{beforeEach,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {Scope} from '../server/feishu/unified-store';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(os.tmpdir(),'zhiheng-decision-source-scope-'));
process.env.AGENT_TEST_MODE='1';
const d=await import('../server/db');
await import('../server/notifications');
const config=await import('../server/feishu/config');
const {profilePath}=await import('../server/feishu/unified-store');
const library=await import('../server/library/service');
const {decisionEvidence,decisionSourceVisible}=await import('../server/feishu/decision-evidence');
const profile={appId:'cli_fixture',tenantKey:'synthetic',ownerOpenId:'ou_fixture',botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[d.id()],environment:'test',enabled:true};
let scope:Scope,bytes:Buffer;
beforeEach(()=>{
 d.exec('DELETE FROM library_entries');
 config.saveConnection({appId:profile.appId,appSecret:'synthetic-only-key',allowedUsers:[profile.ownerOpenId],allowedChats:[],enabled:true,collectionMode:false});
 writeFileSync(profilePath,JSON.stringify(profile));
 scope={app:profile.appId,tenant:profile.tenantKey,sender:profile.ownerOpenId,chat:'oc_private',scene:'p2p',thread:'',eventId:'ev',messageId:'om',generation:config.connection()!.generation};
 bytes=Buffer.from('%PDF-1.7\nSynthetic test fixture '+d.id());
});
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
const ask=()=>decisionEvidence('我现在想换掉江丰电子，订单变化了吗？',scope,{quotes:async()=>[]});
function submit(title:string,origin:'web'|'feishu',overrides:Partial<Scope>={},legacy=false){
 const s={...scope,messageId:'om_'+d.id(),eventId:d.id(),...overrides};
 if(origin==='feishu'){
  const run=d.id();
  d.exec("INSERT INTO runs(id,mode,status,revision,created_at) VALUES(?,'feishu_ingest','succeeded',0,?)",run,d.now());
  d.exec('INSERT INTO feishu_scopes VALUES(?,?,?,?,?,?,?,?,?,?)',run,s.app,s.tenant,s.sender,s.chat,s.scene,s.thread,s.generation,s.eventId,s.messageId);
 }
 const submitted=library.ingest({files:[{name:title,mime:'application/pdf',bytes}],intent:'collect',
  ...(origin==='feishu'?{channel:origin,sender:s.sender,conversation:s.chat,messageId:s.messageId}:{}),
  eventKey:origin==='web'||legacy?d.id():JSON.stringify([s.app,s.tenant,s.messageId])});
 const id=submitted.entryIds[0],entry=library.entry(id);
 d.exec('INSERT OR IGNORE INTO library_chunks VALUES(?,?,?,?,?)',d.id(),entry.asset_id,1,'第1页','江丰电子今年订单增长12%。');
 return {id,asset:entry.asset_id,ingestion:submitted.operationId,s};
}
test('a local PDF and current owner DM are visible, group, old, other tenant/app/user/conversation, and unmapped receipts are not',async()=>{
 const disallowed=[
  {chat:profile.radarChatId,scene:'group' as const},{generation:scope.generation-1},{app:'cli_other'},
  {tenant:'other'},{sender:'ou_other'},{chat:'oc_other'}
 ];
 for(const change of disallowed){
  const x=submit('受限资料'+d.id(),'feishu',change);assert.equal(decisionSourceVisible(x.id,1,scope),false);
 }
 const old=submit('旧收件格式','feishu',{},true);assert.equal(decisionSourceVisible(old.id,1,scope),false);
 const missing=submit('未登记来源','web');d.exec('DELETE FROM library_submissions WHERE entry_id=?',missing.id);
 assert.deepEqual((await ask()).entries,[]);
 const good=submit('本次私聊提交','feishu');
 assert.deepEqual((await ask()).entries,[{id:good.id,version:1}]);
 assert.equal(decisionSourceVisible(good.id,1,{...scope,scene:'group',chat:profile.radarChatId}),false);
 d.exec('DELETE FROM feishu_scopes WHERE message_id=?',good.s.messageId);
 assert.equal(decisionSourceVisible(good.id,1,scope),false);
 const local=submit('本机网页上传','web');
 assert.deepEqual((await ask()).entries,[{id:local.id,version:1}]);
});
test('same PDF bytes are deduplicated, but a newer foreign title, version, or annotation never authorizes its entry',async()=>{
 const own=submit('本人版本','web'),other=submit('群资料的敏感标题','feishu',{chat:profile.radarChatId,scene:'group'});
 assert.equal(own.asset,other.asset);assert.notEqual(own.id,other.id);
 d.exec("UPDATE library_entries SET version=5,updated_at='2099-01-01' WHERE id=?",other.id);
 library.annotate(other.id,'群资料中的批注，只限群来源');
 const result=await ask();
 assert.deepEqual(result.entries,[{id:own.id,version:1}]);
 assert.match(result.sourceLine,/本人版本/);
 assert.doesNotMatch(JSON.stringify(result),/群资料/);
 // Historical imports may link multiple submissions to one entry. Mixing identities makes its title/version ambiguous.
 d.exec('INSERT INTO library_submissions VALUES(?,?)',other.ingestion,own.id);
 assert.equal(decisionSourceVisible(own.id,1,scope),false);
 assert.deepEqual((await ask()).entries,[]);
});
test('scope and version are checked again for outbound reuse; forged web metadata and withdrawn permissions fail closed',()=>{
 const local=submit('本机附件','web');
 assert.equal(decisionSourceVisible(local.id,1,scope),true);
 assert.equal(decisionSourceVisible(local.id,2,scope),false);
 d.exec("UPDATE library_ingestions SET sender='ou_other' WHERE id=?",local.ingestion);
 assert.equal(decisionSourceVisible(local.id,1,scope),false);
 const own=submit('本人私聊附件','feishu');
 d.exec('UPDATE library_ingestions SET event_key=? WHERE id=?',JSON.stringify(['cli_other',scope.tenant,own.s.messageId]),own.ingestion);
 assert.equal(decisionSourceVisible(own.id,1,scope),false);
 const last=submit('本人来源','web');
 writeFileSync(profilePath,JSON.stringify({...profile,enabled:false}));
 assert.equal(decisionSourceVisible(last.id,1,scope),false);
});
