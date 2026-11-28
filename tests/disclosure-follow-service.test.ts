// Synthetic inbound identities, files, dates and filing catalog. No real messages or network calls.
import test,{after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {Scope} from '../server/feishu/unified-store';
import type {Disclosure,Inspection} from '../server/disclosure-follow/source';
process.env.AGENT_TEST_MODE='1';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(os.tmpdir(),'zh-follow-service-'));
const db=await import('../server/db'),config=await import('../server/feishu/config'),scope=await import('../server/feishu/unified-store');
await import('../server/notifications');
const service=await import('../server/disclosure-follow/service');
const stock={name:'青砚样例',symbol:'sz002999'},question='我想核实青砚样例的订单有没有改善？';
const profile={environment:'test',enabled:true,appId:'cli_fixture',tenantKey:'test',ownerOpenId:'ou_fixture',botOpenId:'ou_bot',radarChatId:'oc_group',taskIds:[db.id()]};
const first=new Date('2026-10-01T04:00:00Z'),second=new Date('2026-10-02T11:31:00Z'),later=new Date('2026-10-03T11:31:00Z');
let s:Scope,run:string;
function message(text:string,created:Date){
 const run=db.id(),messageId='om_'+db.id(),event=db.id(),at=created.toISOString();
 db.exec("INSERT INTO runs(id,mode,status,revision,created_at) VALUES(?,'feishu_ingest','succeeded',0,?)",run,at);
 db.exec("INSERT INTO feishu_scopes VALUES(?,?,?,?,?,'p2p','',?,?,?)",run,profile.appId,profile.tenantKey,profile.ownerOpenId,'oc_private',config.connection()!.generation,event,messageId);
 db.exec("INSERT INTO feishu_inbox VALUES(?,?,?,?,NULL,'text',?,?,?,?)",db.id(),messageId,profile.ownerOpenId,'oc_private',JSON.stringify({text}),run,config.connection()!.generation,at);
 return run;
}
beforeEach(()=>{
 db.exec('DELETE FROM disclosure_follows');db.exec('DELETE FROM records');
 config.saveConnection({enabled:true,appId:profile.appId,appSecret:'test-synthetic-only',allowedUsers:[profile.ownerOpenId],allowedChats:[],collectionMode:false});
 writeFileSync(scope.profilePath,JSON.stringify(profile));
 run=message('以后查公告请接着看，'+question,first);s=scope.scopeFor(run)!;
});
after(()=>{db.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
const doc=(id:string,date='2026-10-02'):Disclosure=>({id,date,title:'合成文档 '+id,url:'https://static.cninfo.com.cn/finalpage/'+date+'/'+id+'.PDF'});
const proof=(id:string):Inspection=>({status:'matched',quote:'合成引文 '+id,excerpt:'合成上下文 '+id,locator:'第2页',finding:'合成原文显示订单规模发生变化。'});
const inputs=(items:Disclosure[],inspect=async({item}:{item:Disclosure}):Promise<Inspection>=>proof(item.id),complete=true)=>({
 list:async({from,to}:{from:string;to:string})=>({items:items.filter(i=>i.date>=from&&i.date<=to),complete}),inspect
});
const create=()=>service.createFollow(s,{stock,question},run);
test('snapshot is quiet, repeated creation and delivery are idempotent and quoting an older sent finding is exact',async()=>{
 const mandate=create();assert.equal(create().id,mandate.id);
 const old=doc('old','2026-10-01');await service.tickDisclosureFollows(first,inputs([old]));
 assert.equal(service.getFollow(s,mandate.id)?.lastCheck?.status,'baseline');assert.equal(service.claimDisclosureNotice(),null);
 await service.tickDisclosureFollows(second,inputs([old,doc('one')]));
 const notice=service.claimDisclosureNotice();assert.ok(notice?.text.includes('/one.PDF')&&notice.text.includes('合成原文显示订单规模发生变化'));assert.equal(service.claimDisclosureNotice(),null);
 service.finishDisclosureNotice(notice!.id,'sent','m1');
 await service.tickDisclosureFollows(later,inputs([doc('one'),doc('two','2026-10-03')]));
 const recent=service.claimDisclosureNotice();assert.ok(recent);service.finishDisclosureNotice(recent.id,'sent','m2');
 assert.equal(service.followForMessage(s,'m1')?.lastFinding?.quote,'合成引文 one');
 assert.equal(service.getFollow(s,mandate.id)?.lastFinding?.quote,'合成引文 two');
 assert.equal(service.getFollow({...s,chat:'oc_other'},mandate.id),null);
 assert.equal(service.followForMessage({...s,chat:'oc_other'},'m1'),null);
 const dump=JSON.stringify(service.exportDisclosureFollows());assert.ok(!dump.includes(s.chat)&&!dump.includes(s.sender)&&!dump.includes(run));
 assert.ok(service.deleteFollow(s,mandate.id));assert.equal(service.followForMessage(s,'m1'),null);
 assert.deepEqual(service.exportDisclosureFollows(),{follows:[],checks:[],documents:[]});
});
test('an incomplete baseline is observable and a delayed preexisting ID cannot trigger a false fresh finding',async()=>{
 const mandat=create();await service.tickDisclosureFollows(first,inputs([doc('a','2026-10-01')],undefined,false));
 const partial=service.getFollow(s,mandat.id)!;assert.equal(partial.baselineReady,false);assert.equal(partial.lastCheck?.status,'partial');
 await service.tickDisclosureFollows(second,inputs([doc('a','2026-10-01'),doc('missed','2026-10-01'),doc('real')]));
 assert.equal(service.getFollow(s,mandat.id)?.baselineReady,true);
 const n=service.claimDisclosureNotice()!;assert.ok(n.text.includes('/real.PDF'));assert.equal(service.claimDisclosureNotice(),null);
});
test('failure, unreadable and pending files remain distinct; unreadable items do not starve new filings',async()=>{
 const mandate=create();await service.tickDisclosureFollows(first,{...inputs([]),list:async()=>{throw Error('synthetic outage');}});
 assert.equal(service.getFollow(s,mandate.id)?.lastCheck?.status,'failed');assert.equal(service.claimDisclosureNotice(),null);
 service.requestFollowCheck(s,mandate.id,first);await service.tickDisclosureFollows(first,inputs([]));
 const docs=['one','two','three','four'].map(k=>doc(k));
 const source=inputs(docs,async({item})=>item.id==='one'?{status:'unreadable',reason:'合成扫描无文字'}:proof(item.id));
 await service.tickDisclosureFollows(second,source);
 let result=service.getFollow(s,mandate.id)!;assert.match(result.lastCheck!.summary,/1 份待查/);assert.match(result.lastCheck!.summary,/1 份正文暂未核实/);
 await service.tickDisclosureFollows(new Date(+second+11*60000),source);
 result=service.getFollow(s,mandate.id)!;assert.equal(result.lastCheck?.status,'partial');assert.doesNotMatch(result.lastCheck!.summary,/份待查/);
 assert.equal((service.exportDisclosureFollows().documents as {state:string}[]).filter(v=>v.state==='matched').length,3);
});
test('an in-flight result after pause cannot be stored, and resume creates a fresh baseline',async()=>{
 const mandat=create();await service.tickDisclosureFollows(first,inputs([]));
 await service.tickDisclosureFollows(second,inputs([doc('race')],async()=>{
  assert.equal(await service.tickDisclosureFollows(second,inputs([])),false);
  service.changeFollow(s,mandat.id,'paused',second);return proof('race');
 }));
 assert.equal(service.claimDisclosureNotice(),null);assert.equal(service.getFollow(s,mandat.id)?.lastCheck?.status,'interrupted');
 service.changeFollow(s,mandat.id,'active',later);await service.tickDisclosureFollows(later,inputs([doc('paused','2026-10-03')]));
 assert.equal(service.claimDisclosureNotice(),null);assert.equal(service.getFollow(s,mandat.id)?.lastCheck?.status,'baseline');
});
test('after interruption a claimed transport is unknown and never blindly sent again',async()=>{
 const mandate=create();await service.tickDisclosureFollows(first,inputs([]));await service.tickDisclosureFollows(second,inputs([doc('one')]));
 assert.ok(service.claimDisclosureNotice());service.recoverDisclosureFollows(second);
 assert.equal(service.getFollow(s,mandate.id)?.lastFinding?.delivery,'unknown');
 assert.equal(service.claimDisclosureNotice(),null);
});
test('a quoted original cannot authorize continued use after correction or deletion, including in flight',async()=>{
 const rid=db.id();db.exec("INSERT INTO records VALUES(?,NULL,'user','note',?,?,NULL)",rid,question,first.toISOString());
 db.exec('INSERT INTO record_context VALUES(?,NULL,?)',rid,rid);
 const mandate=service.createFollow(s,{stock,question,origin:{recordId:rid,quote:question}},run);
 await service.tickDisclosureFollows(first,inputs([]));
 await service.tickDisclosureFollows(second,inputs([doc('race')],async()=>{
  const changed=db.id();db.exec("INSERT INTO records VALUES(?,NULL,'user','correction','合成更正',?,NULL)",changed,second.toISOString());
  db.exec('INSERT INTO record_context VALUES(?,?,?)',changed,rid,rid);return proof('race');
 }));
 assert.equal(service.claimDisclosureNotice(),null);assert.equal(service.getFollow(s,mandate.id),null);
 assert.ok(!JSON.stringify(service.exportDisclosureFollows()).includes(question));
 db.exec('DELETE FROM records WHERE id=?',rid);
 assert.equal(db.one('SELECT 1 FROM disclosure_follows WHERE id=?',mandate.id),undefined);
});
test('invalid identity, unbound question and revoked scope cannot produce delivery',async()=>{
 assert.throws(()=>service.createFollow({...s,sender:'ou_other'},{stock,question},run));
 assert.throws(()=>service.createFollow(s,{stock,question:'不是本人原话'},run));
 const mandate=create();await service.tickDisclosureFollows(first,inputs([]));await service.tickDisclosureFollows(second,inputs([doc('one')]));
 const n=service.claimDisclosureNotice();assert.ok(n);writeFileSync(scope.profilePath,JSON.stringify({...profile,enabled:false}));
 assert.equal(service.currentDisclosureNotice(n.id),null);assert.throws(()=>service.getFollow(s,mandate.id));service.finishDisclosureNotice(n.id,'cancelled');
});

test('persistently unreadable PDFs remain visible without refetching every day; a manual check can recover them',async()=>{
 const mandate=create();await service.tickDisclosureFollows(first,inputs([]));
 let reads=0;
 const source=inputs([doc('unreadable')],async()=>{reads++;return {status:'unreadable',reason:'合成正文无法读取'};});
 await service.tickDisclosureFollows(second,source);
 await service.tickDisclosureFollows(new Date(+second+61*60000),source);
 await service.tickDisclosureFollows(new Date(+second+25*3600_000+60000),source);
 await service.tickDisclosureFollows(new Date(+second+4*86400_000),source);
 assert.equal(reads,3);assert.match(service.getFollow(s,mandate.id)!.lastCheck!.summary,/可手动重查/);
 const at=new Date(+second+4*86400_000+5000);service.requestFollowCheck(s,mandate.id,at);
 await service.tickDisclosureFollows(at,inputs([]));assert.ok(service.claimDisclosureNotice()!.text.includes('/unreadable.PDF'));
});

test('a late platform acknowledgment resolves an in-flight pause without allowing another transmission',async()=>{
 const mandate=create();await service.tickDisclosureFollows(first,inputs([]));await service.tickDisclosureFollows(second,inputs([doc('one')]));
 const n=service.claimDisclosureNotice()!;
 service.changeFollow(s,mandate.id,'paused',second);assert.equal(service.currentDisclosureNotice(n.id),null);
 assert.equal(service.getFollow(s,mandate.id)?.lastFinding?.delivery,'unknown');
 service.finishDisclosureNotice(n.id,'sent','confirmed_late');assert.equal(service.getFollow(s,mandate.id)?.lastFinding?.delivery,'sent');
 assert.equal(service.claimDisclosureNotice(),null);
 service.changeFollow(s,mandate.id,'stopped',second);assert.throws(()=>service.changeFollow(s,mandate.id,'paused',later));
});

test('deleting a mandate or its quoted source scrubs exact derived replies, blocked deliveries and late writes',async()=>{
 const f=await import('../server/feishu/receiver');
 const transport={reply:async():Promise<never>=>{throw Error('deleted reply reached transport')},download:async():Promise<never>=>{throw Error('unexpected download')}};
 const otherQ='合成的独立问题，想了解营业收入是否增长？';
 const keepRun=message(otherQ,first),keep=service.createFollow(scope.scopeFor(keepRun)!,{stock,question:otherQ},keepRun);
 const note=db.id();db.exec("INSERT INTO records VALUES(?,NULL,'user','note',?,?,NULL)",note,'合成的独立原文',first.toISOString());
 for(const removeOriginal of [false,true]){
  const command=message('受托的合成原话：'+question,first),ownerScope=scope.scopeFor(command)!;
  const raw=db.id();db.exec("INSERT INTO records VALUES(?,NULL,'user','note',?,?,NULL)",raw,question,first.toISOString());
  db.exec('INSERT INTO record_context VALUES(?,NULL,?)',raw,raw);
  const target=service.createFollow(ownerScope,{stock,question,origin:{recordId:raw,quote:question}},command);
  const rendered='派生证据仅应随目标存在 '+db.id();
  const e=message('看依据',second),list=message('我的委托',second),unrelated=message('另一项委托的进度',second);
  const result=(text:string,ids:string[])=>JSON.stringify({feishu:{text,entryIds:[],disclosureView:ids.map(id=>({id,mode:'evidence',hash:'fixture'}))}});
  const evidence=result(rendered,[target.id]);
  db.exec('UPDATE runs SET result=? WHERE id=?',evidence,e);db.exec('UPDATE runs SET result=? WHERE id=?',result(rendered,[keep.id,target.id]),list);
  const retained=result('独立回执提到形似编号的文字 '+target.id,[keep.id]);db.exec('UPDATE runs SET result=? WHERE id=?',retained,unrelated);
  db.exec('INSERT INTO feishu_replies VALUES(?,?,?,?,?)','om_'+e,s.chat,'[]',e,second.toISOString());
  const pending=db.one<import('../server/db').Run>('SELECT * FROM runs WHERE id=?',e)!;
  if(removeOriginal)(await import('../server/store')).deleteRecord(raw);else assert.ok(service.deleteFollow(ownerScope,target.id));
  assert.equal(db.one('SELECT 1 FROM runs WHERE instr(result,?)>0',rendered),undefined);
  assert.equal(db.one('SELECT 1 FROM feishu_replies WHERE run_id=?',e),undefined);
  assert.equal(db.one<{result:string}>('SELECT result FROM runs WHERE id=?',unrelated)?.result,retained);
  assert.equal(db.one<{content:string}>('SELECT content FROM records WHERE id=?',note)?.content,'合成的独立原文');
  if(!removeOriginal)assert.equal(db.one<{content:string}>('SELECT content FROM records WHERE id=?',raw)?.content,question);
  assert.ok(service.getFollow(scope.scopeFor(keepRun)!,keep.id));assert.equal(f.feishuResult(pending),null);
  assert.equal((await f.sendFeishu(pending,db.id(),transport)).status,'cancelled');
  // A later completion which already held old JSON cannot resurrect a deleted mandate in an export.
  db.exec("UPDATE runs SET status='succeeded',result=? WHERE id=?",evidence,e);
  const reclaimed=db.one<{status:string;result:string|null}>('SELECT status,result FROM runs WHERE id=?',e);
  assert.equal(reclaimed?.status,'stale');assert.equal(reclaimed?.result,null);
 }
});
