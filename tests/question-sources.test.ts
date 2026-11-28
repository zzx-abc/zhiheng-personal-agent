// These synthetic fixtures never send messages, call market services, or invoke a model.
import test,{beforeEach,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type {Scope} from '../server/feishu/unified-store';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(os.tmpdir(),'zhiheng-question-sources-'));
process.env.AGENT_TEST_MODE='1';
const d=await import('../server/db');
await import('../server/notifications');
const cfg=await import('../server/feishu/config'),u=await import('../server/feishu/unified-store');
await import('../server/feishu/judgment-chat');
const library=await import('../server/library/service'),watch=await import('../server/personal-watch/service');
const {readQuestionSources}=await import('../server/library/question-sources');
const profile={appId:'cli_fixture',tenantKey:'test',ownerOpenId:'ou_fixture',botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[d.id()],environment:'test',enabled:true};
const then='2026-11-01T10:00:00Z',later='2026-11-25T10:00:00Z';
let s:Scope,bytes:Buffer;
beforeEach(()=>{
 d.exec('DELETE FROM library_entries');d.exec('DELETE FROM records');
 cfg.saveConnection({appId:profile.appId,appSecret:'synthetic-only',enabled:true,allowedUsers:[profile.ownerOpenId],allowedChats:[],collectionMode:false});
 writeFileSync(u.profilePath,JSON.stringify(profile));
 s={app:profile.appId,tenant:profile.tenantKey,sender:profile.ownerOpenId,scene:'p2p',chat:'oc_dm',generation:cfg.connection()!.generation,thread:'',eventId:'',messageId:''};
 bytes=Buffer.from('%PDF-1.7\nsynthetic '+d.id());
});
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
function dm(scope:Scope,text:string){
 const key=d.id(),messageId='om_'+key,at=then;
 d.exec("INSERT INTO runs(id,mode,status,revision,created_at) VALUES(?,'feishu_ingest','succeeded',0,?)",key,at);
 d.exec('INSERT INTO feishu_scopes VALUES(?,?,?,?,?,?,?,?,?,?)',key,scope.app,scope.tenant,scope.sender,scope.chat,scope.scene,'',scope.generation,d.id(),messageId);
 d.exec("INSERT INTO feishu_inbox VALUES(?,?,?,?,NULL,'text',?,?,?,?)",d.id(),messageId,scope.sender,scope.chat,JSON.stringify({text}),key,scope.generation,at);
 return {key,messageId};
}
function question(text:string,scope?:Scope){
 const key=scope?dm(scope,text).key:d.id();
 d.exec("INSERT INTO records VALUES(?,NULL,'user','message',?,?,?)",key,text,then,scope?key:null);
 d.exec('INSERT INTO record_context VALUES(?,NULL,?)',key,key);
 if(scope)d.exec('INSERT INTO judgment_turns VALUES(?,?)',key,key);
 return key;
}
function material(title:string,scope?:Scope,at=later,instruction=''){
 const message=scope?dm(scope,'合成资料').messageId:null;
 const x=library.ingest({files:[{name:title,mime:'application/pdf',bytes}],intent:'collect',instruction,
  ...(scope?{channel:'feishu',sender:scope.sender,conversation:scope.chat,messageId:message!} as const:{}),
  eventKey:scope?JSON.stringify([scope.app,scope.tenant,message]):d.id()});
 const id=x.entryIds[0],asset=library.entry(id).asset_id;
 d.exec("UPDATE library_entries SET created_at=?,parse_state='ready' WHERE id=?",at,id);
 d.exec('UPDATE library_ingestions SET created_at=? WHERE id=?',at,x.operationId);
 d.exec('INSERT OR IGNORE INTO library_chunks VALUES(?,?,?,?,?)',d.id(),asset,1,'第2页','江丰电子三季度订单增长12%。');
 return {id,ing:x.operationId};
}
test('Web and owner DM receive only personally attributable earlier questions; material authors do not become the user',()=>{
 const local=question('我想核实江丰电子的订单。'),mine=question('我还在等江丰电子订单。',s);
 const excluded=[{...s,generation:s.generation-1},{...s,sender:'ou_other'},{...s,tenant:'foreign'},{...s,chat:'oc_foreign'},{...s,chat:profile.radarChatId,scene:'group' as const}]
  .map(scope=>question('我想核实江丰电子的订单。',scope));
 const submit=material('早先合成附件',s,then,'我还想核实江丰电子的订单日期。');
 const web=material('本机资料'),priv=material('本次私聊资料',s),group=material('群资料',{...s,chat:profile.radarChatId,scene:'group'});
 assert.deepEqual(readQuestionSources(web.id)!.questions.map(q=>q.id),[local]);
 const visible=readQuestionSources(web.id,s)!.questions.map(q=>q.id);
 assert.ok(visible.includes(mine)&&visible.includes(local)&&visible.includes('submission:'+submit.ing));
 assert.ok(!excluded.some(id=>visible.includes(id)));
 assert.equal(readQuestionSources(priv.id),null);assert.equal(readQuestionSources(group.id,s),null);
 assert.equal(readQuestionSources(priv.id,s)!.material.title,'本次私聊资料');
 assert.ok(!readQuestionSources(web.id,s)!.questions.some(q=>q.text.includes('增长12%')));
 d.exec('INSERT INTO library_submissions VALUES(?,?)',group.ing,web.id);
 assert.equal(readQuestionSources(web.id,s),null);assert.equal(readQuestionSources(web.id),null);
});
test('newer, deleted, explicitly withdrawn, and targeted corrected questions are omitted on the next read',()=>{
 const keep=question('我想知道江丰电子订单是否兑现？'),deleted=question('我想核对江丰电子订单为何减少。'),withdrawn=question('我想核对江丰电子订单来源。'),corrected=question('江丰电子的订单能兑现吗？',s);
 const laterId=question('我还想看江丰电子的订单。');d.exec('UPDATE records SET created_at=? WHERE id=?',later,laterId);
 const e=material('本机文章');
 assert.ok(readQuestionSources(e.id,s)!.questions.some(q=>q.id===deleted));
 d.exec('DELETE FROM records WHERE id=?',deleted);
 d.exec("INSERT INTO memories VALUES(?,NULL,'view','合成','withdrawn',?,'',?,?,NULL)",d.id(),withdrawn,then,then);
 const correction=d.id();d.exec("INSERT INTO records VALUES(?,NULL,'user','correction','那是别人问的',?,NULL)",correction,later);
 d.exec('INSERT INTO record_context VALUES(?,?,?)',correction,corrected,corrected);
 const ids=readQuestionSources(e.id,s)!.questions.map(q=>q.id);
 assert.deepEqual(ids,[keep]);
 library.annotate(e.id,'纠正合成资料','correction');assert.equal(readQuestionSources(e.id,s),null);
});
test('confirmed private plan subjects are available only in the owner DM, for both stock and reference company',()=>{
 const primary=question('我在等汉威科技的订单兑现。'),peer=question('我想核实利亚德的营收。'),e=material('合成样本');
 const id=watch.draft(s,'合成测试策略',{stock:{name:'汉威科技',symbol:'sz300007'},peers:[{name:'利亚德',symbol:'sz300296'},{name:'福莱新材',symbol:'sh605488'}],
  floor:10,zoneTop:11,repairLow:11,cap:12,stop:9,trimLow:13,trimHigh:14,target:15,timeLevel:12,percent:5});
 assert.ok(!readQuestionSources(e.id,s)!.questions.some(q=>q.id===primary));
 d.exec("UPDATE personal_watches SET state='active' WHERE id=?",id);
 assert.deepEqual(new Set(readQuestionSources(e.id,s)!.questions.map(q=>q.id)),new Set([primary,peer]));
 assert.deepEqual(readQuestionSources(e.id)!.questions,[]);
 writeFileSync(u.profilePath,JSON.stringify({...profile,enabled:false}));assert.equal(readQuestionSources(e.id,s),null);
});
test('a forwarded text used for both the asset and instruction never becomes its recipient’s question; independent captions remain useful',()=>{
 const article='我想知道江丰电子的在手订单是否增加？';
 function oldText(text:string,instruction:string,scope?:Scope){
  const prior=scope?dm(scope,text):null;
  const sub=library.ingest({text,instruction,intent:'collect',eventKey:prior?JSON.stringify([s.app,s.tenant,prior.messageId]):d.id(),
   ...(prior?{channel:'feishu',sender:s.sender,conversation:s.chat,messageId:prior.messageId} as const:{})});
  d.exec('UPDATE library_entries SET created_at=? WHERE id=?',then,sub.entryIds[0]);
  d.exec('UPDATE library_ingestions SET created_at=? WHERE id=?',then,sub.operationId);
  return 'submission:'+sub.operationId;
 }
 const copied=oldText(article,article,s),padded=oldText('  '+article+'\n',article,s);
 // Plain Feishu text may be stored as an article URL if the pasted block itself contained a URL.
 const withUrl=oldText(article+' https://example.invalid/research',article+' https://example.invalid/research',s);
 d.exec('UPDATE library_entries SET original_url=?,asset_id=NULL WHERE id IN (SELECT entry_id FROM library_submissions WHERE ingestion_id=?)','https://example.invalid/research',withUrl.slice('submission:'.length));
 const webCopy=oldText(article,article),webPurpose=oldText('合成外部材料正文，此处只包含作者论述。','我想知道江丰电子的回款是否改善？');
 const separate=material('合成PDF收件',s,then,'本人想核实江丰电子的订单变化。');
 const forwards=['转发一篇研报。\n'+article,'以下是我摘录的文章原文：\n'+article,'我转发群里的材料：\n\n'+article,'只作收藏。\n摘录自群聊：\n'+article].map(t=>question(t,s));
 const combined=question('我在等江丰电子的回款。\n以下是研报原文：\n'+article,s);
 const target=material('新材料');
 const rows=readQuestionSources(target.id,s)!.questions;
 for(const key of [copied,padded,withUrl,webCopy,...forwards])assert.ok(!rows.some(q=>q.id===key),key);
 assert.ok(rows.some(q=>q.id===webPurpose)&&rows.some(q=>q.id==='submission:'+separate.ing));
 assert.equal(rows.find(q=>q.id===combined)?.text,'我在等江丰电子的回款。');
});

test('personal strategy keeps the selected text and supplement distinct, rechecks old records outside the list and rejects later corrections',async()=>{
 const inputs=await import('../server/personal-watch/personal-input');
 const key=question('合成原话，观察回落后的修复。');
 const other=question('合成的另一私聊原话',{...s,chat:'oc_other'});
 const forwarded=question('转发研报：我认为该股能修复。');
 assert.ok(!inputs.listPersonalInputs(s).some(r=>r.id===forwarded));
 assert.throws(()=>inputs.resolvePersonalInput(s,{recordId:forwarded},d.id()));
 const source=inputs.resolvePersonalInput(s,{recordId:key,text:'这次也要看尾盘。'},d.id());
 assert.match(source.text,/合成原话，观察回落后的修复。\n\n本次补充/);
 assert.match(source.text,/这次也要看尾盘。$/);
 assert.equal(source.asOf,then);
 assert.ok(!inputs.listPersonalInputs(s).some(r=>r.id===other));
 assert.throws(()=>inputs.resolvePersonalInput(s,{recordId:other},d.id()));
 for(let i=0;i<151;i++)question('合成新记录 '+i);
 assert.ok(!inputs.listPersonalInputs(s).some(r=>r.id===key));
 assert.ok(inputs.personalInputValid(s,source));
 d.exec('UPDATE records SET content=? WHERE id=?','合成的修订后原话',key);
 assert.ok(!inputs.personalInputValid(s,source));
 d.exec('DELETE FROM records WHERE id=?',key);
 assert.throws(()=>inputs.resolvePersonalInput(s,{recordId:key},d.id()));
});

test('a personal candidate pool follows one named issuer, an explicit trio, or a named theme with no radar run',async()=>{
 const {personalPools}=await import('../server/personal-watch/personal-candidates');
 const pools=await personalPools('合成想法：我想看江丰电子的尾盘修复。',s);
 assert.ok(pools.length>0);
 assert.ok(pools.every(p=>p.stocks.some(st=>st.symbol==='sz300666')));
 assert.ok(pools[0].stocks.every(st=>st.relative3===null&&st.sources.length>0));
 const specified=await personalPools('合成想法：主股江丰电子，参照安集科技和鼎龙股份。',s);
 assert.equal(specified.length,1);
 assert.equal(specified[0].id,'personal-selection');
 assert.deepEqual(specified[0].stocks.map(st=>st.name).sort(),['江丰电子','安集科技','鼎龙股份'].sort());
 assert.ok((await personalPools('合成想法：观察半导体国产替代。',s)).length);
 assert.deepEqual(await personalPools('合成想法：想观察一个尚未确定的方向。',s),[]);
});
