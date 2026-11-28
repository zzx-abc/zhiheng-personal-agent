// Start the real worker with a fictional private recipient and a local, empty filing index.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {Run} from '../server/db';

test('a private filing mandate is picked up after the conversation closes and survives a worker restart',async()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'filing-worker-fixture-'));
 process.env.AGENT_DATA_DIR=dir;
 process.env.AGENT_TEST_MODE='1';
 const d=await import('../server/db');
 try{
  await import('../server/notifications');
  const cfg=await import('../server/feishu/config');
  const {profilePath}=await import('../server/feishu/unified-store');
  const {processFeishu,receiveMessage}=await import('../server/feishu/receiver');
  const app='cli_testworker',tenant='fixture',who='ou_fixtureworker',chat='oc_fixtureworker';
  cfg.saveConnection({appId:app,appSecret:'synthetic-only',enabled:true,collectionMode:false,allowedUsers:[who],allowedChats:[chat]});
  writeFileSync(profilePath,JSON.stringify({environment:'test',enabled:true,appId:app,tenantKey:tenant,ownerOpenId:who,botOpenId:'ou_testbot',radarChatId:'oc_fixturegroup',taskIds:[d.id()]}));
  const result=receiveMessage({app_id:app,tenant_key:tenant,event_id:d.id(),sender:{sender_type:'user',sender_id:{open_id:who}},
   message:{message_type:'text',message_id:d.id(),chat_id:chat,chat_type:'p2p',content:JSON.stringify({text:'以后帮我看北方华创的公告，有营收变化提醒我。'})}});
  assert.ok('runId' in result&&result.runId);
  const run=d.one<Run>('SELECT * FROM runs WHERE id=?',result.runId)!;
  const denied=async():Promise<never>=>{throw Error('no model or Feishu transmission in this fixture');};
  await processFeishu(run,{reply:denied,download:denied},denied);
  assert.ok(d.one("SELECT id FROM disclosure_follows WHERE state='active'"));
  const preload=path.join(dir,'fixture.mjs');
  writeFileSync(preload,`
   globalThis.fetch=async url=>{
    if(url==='https://www.cninfo.com.cn/new/information/topSearch/query'){
     return Response.json([{code:'002371',zwjc:'北方华创',orgId:'gsszfixture',category:'A股',delisted:'false'}]);
    }
    if(url==='https://www.cninfo.com.cn/new/hisAnnouncement/query'){
     return Response.json({totalAnnouncement:0,hasMore:false,announcements:[]});
    }
    throw Error('No external fetch allowed in fixture');
   };
  `);
  // On the second launch the next scheduled visit is still in the future.
  for(const expected of ['baseline','restart']){
   const proc=spawn(process.execPath,['--import',pathToFileURL(preload).href,'--import','tsx','server/worker.ts'],{
    env:{...process.env,MOONSHOT_API_KEY:''},stdio:'ignore'});
   const exited=once(proc,'exit');
   try{
    const started=Date.now(),deadline=started+20000;
    while(Date.now()<deadline&&proc.exitCode===null){
     const heartbeat=d.one<{value:string}>("SELECT value FROM meta WHERE key='worker_heartbeat'");
     if(Number(heartbeat?.value)>=started&&d.one("SELECT 1 FROM disclosure_checks WHERE status='baseline'"))break;
     await new Promise(r=>setTimeout(r,70));
    }
    assert.ok(Number(d.one<{value:string}>("SELECT value FROM meta WHERE key='worker_heartbeat'")?.value)>=started,expected);
    assert.equal(d.one<{n:number}>("SELECT count(*) n FROM disclosure_checks WHERE status='baseline'")?.n,1);
    assert.ok(d.one("SELECT 1 FROM disclosure_follows WHERE state='active' AND next_at IS NOT NULL"));
    assert.equal(d.one("SELECT receipt FROM disclosure_documents WHERE delivery IS NOT NULL"),undefined);
   }finally{proc.kill('SIGTERM');await exited;}
  }
 }finally{d.db.close();rmSync(dir,{recursive:true,force:true});}
});
