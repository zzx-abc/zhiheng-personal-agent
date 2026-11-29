// Labelled synthetic inputs and model responses. No broker, market feed or model provider is contacted.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import type {Run} from '../server/db';

process.env.AGENT_DATA_DIR=mkdtempSync(path.join(tmpdir(),'zh-material-strategy-'));
process.env.AGENT_TEST_MODE='1';
await import('../server/notifications');
const d=await import('../server/db'),f=await import('../server/feishu/config'),u=await import('../server/feishu/unified-store');
const lib=await import('../server/library/service'),m=await import('../server/personal-watch/material-drafts');
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
const profile={appId:'cli_fixture',tenantKey:'test',ownerOpenId:'ou_fixture',botOpenId:'ou_fixturebot',radarChatId:'oc_group',taskIds:[d.id()],environment:'test',enabled:true};
f.saveConnection({appId:profile.appId,appSecret:'synthetic-fixture-only',enabled:true,allowedUsers:[profile.ownerOpenId],allowedChats:[],collectionMode:false});
writeFileSync(u.profilePath,JSON.stringify(profile));
const msg=d.id(),binding=d.id();
d.exec("INSERT INTO runs(id,mode,status,revision,created_at) VALUES(?,'feishu_ingest','succeeded',0,?)",binding,d.now());
d.exec("INSERT INTO feishu_scopes VALUES(?,?,?,?,?,'p2p','',?,?,?)",binding,profile.appId,profile.tenantKey,profile.ownerOpenId,'oc_dm',f.connection()!.generation,d.id(),msg);
d.exec("INSERT INTO feishu_inbox VALUES(?,?,?,?,NULL,'text',?,?,?,?)",d.id(),msg,profile.ownerOpenId,'oc_dm','{}',binding,f.connection()!.generation,d.now());
const scope=u.scopeFor(binding)!;
function collect(text:string){return lib.ingest({text,intent:'collect',eventKey:d.id()}).entryIds[0];}
function ready(key:string,text:string){
 const asset=lib.entry(key).asset_id!;
 d.exec("INSERT OR IGNORE INTO library_chunks VALUES(?,?,0,'合成原文一',?)",d.id(),asset,text);
 d.exec("UPDATE library_entries SET parse_state='ready' WHERE id=?",key);
}
function run(key:string){
 d.exec("UPDATE runs SET status='running' WHERE id=? AND status='queued'",key);
 return d.one<Run>('SELECT * FROM runs WHERE id=?',key)!;
}
const first='合成观察：样例甲走强后，才观察样例乙跟随。',second='合成背景：作者仅推测扩产，未取得数据。',third='合成假设：再对照上涨家数及融资余额。';
const selected={title:'合成主题联动',steps:[{text:'先观察两者先后。',evidenceIds:['M1E1']},{text:'再观察市场指标。',evidenceIds:['M3E1']}],
 background:[{text:'作者的扩产假设仍待验证。',evidenceIds:['M2E1']}],opening:{anchors:['样例甲'],follower:'样例乙'},question:'两只都要先走强吗？'};
test('fresh sources wait for parsing, combine three originals, and purge the entire derived strategy when a source changes',async()=>{
 const ids=[first,second,third].map(collect),request=d.id(),job=m.queueMaterialDraft(ids,'合成批注',request);
 assert.equal(m.queueMaterialDraft(ids,'合成批注',request),job);
 assert.throws(()=>m.queueMaterialDraft(ids,'另一个问题',request));
 assert.equal(m.queueMaterialDraft(ids,'合成批注'),job);
 let calls=0;
 await m.processMaterialDraft(run(job),async()=>{calls++;return selected;});
 assert.equal(calls,0);
 m.wakeMaterialDrafts();
 assert.equal(d.one<Run>('SELECT * FROM runs WHERE id=?',job)?.status,'waiting_materials');
 assert.equal(m.readMaterialDraft(scope,job)?.status,'queued');
 ids.forEach((entry,i)=>ready(entry,[first,second,third][i]));
 m.wakeMaterialDrafts();
 await m.processMaterialDraft(run(job),async(_system,prompt)=>{
  calls++;const input=JSON.parse(prompt);
  assert.equal(input.personalNote,'合成批注');
  assert.deepEqual(input.sources.map((s:{evidence:{text:string}[]})=>s.evidence[0].text),[first,second,third]);
  return selected;
 });
 assert.equal(calls,1);
 const view=m.readMaterialDraft(scope,job)!;
 assert.equal(view.status,'succeeded');assert.equal(view.sources.length,3);
 assert.deepEqual(view.body?.opening,selected.opening);
 assert.deepEqual(view.body?.steps.map(p=>p.citations[0].quote),[first,third]);
 assert.equal(view.body?.background[0].citations[0].entryId,ids[1]);
 assert.equal(m.listStrategyMaterials(scope).find(x=>x.id===ids[0])?.parseState,'ready');
 assert.throws(()=>m.readMaterialDraft({...scope,chat:'oc_group',scene:'group'},job));
 lib.annotate(ids[1],'合成纠正：日期错误','correction');
 const stale=m.materialDrafts(scope).find(p=>p.id===job);
 assert.equal(stale?.status,'stale');assert.equal(stale?.body,null);assert.equal(stale?.note,'');
 assert.equal(d.one<{body:string}>('SELECT body FROM material_strategy_drafts WHERE run_id=?',job)?.body,null);
 assert.throws(()=>m.queueMaterialDraft(ids));
});
test('invented citations, skipped materials, and OCR failures cannot produce an actionable result',async()=>{
 const keys=[first,second,third].map(collect);keys.forEach((key,i)=>ready(key,[first,second,third][i]));
 for(const invalid of [{...selected,background:[]},{...selected,steps:[{text:'合成无效出处',evidenceIds:['M9E4']}]}]){
  const key=m.queueMaterialDraft(keys);await m.processMaterialDraft(run(key),async()=>invalid);
  const stored=m.readMaterialDraft(scope,key)!;assert.equal(stored.status,'failed');assert.equal(stored.body,null);
 }
 const failed=collect('合成 OCR 无字');d.exec("UPDATE library_entries SET parse_state='unsupported' WHERE id=?",failed);
 const job=m.queueMaterialDraft([failed]);let requested=false;
 await m.processMaterialDraft(run(job),async()=>{requested=true;return selected;});
 assert.equal(requested,false);assert.match(m.readMaterialDraft(scope,job)?.error||'',/未读到/);
 const unbound=m.queueMaterialDraft(keys);
 await m.processMaterialDraft(run(unbound),async()=>({...selected,opening:{anchors:['样例甲'],follower:'合成假标的'}}));
 assert.equal(m.readMaterialDraft(scope,unbound)?.body?.opening,null);
 lib.deleteEntry(keys[0],1);
 assert.equal(m.readMaterialDraft(scope,unbound)?.status,'stale');
 assert.equal(d.one<{body:string}>('SELECT body FROM material_strategy_drafts WHERE run_id=?',unbound)?.body,null);
});
test('source deletion during a model call and unauthorized material receipts cannot yield a draft',async()=>{
 const key=collect(first);ready(key,first);const job=m.queueMaterialDraft([key]);
 await m.processMaterialDraft(run(job),async()=>{
  lib.deleteEntry(key,1);return {...selected,background:[],steps:[selected.steps[0]]};
 });
 assert.equal(m.readMaterialDraft(scope,job)?.status,'stale');
 const hidden=lib.ingest({text:'合成外部会话材料',channel:'feishu',sender:'ou_other',conversation:'oc_other',messageId:d.id(),intent:'collect',eventKey:d.id()}).entryIds[0];
 assert.ok(!m.listStrategyMaterials(scope).some(e=>e.id===hidden));
 assert.throws(()=>m.queueMaterialDraft([hidden]));
});
