// Synthetic sources, owner and feed. Tests never call a market website or send a notification.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import type {EnvironmentFacts} from '../server/personal-watch/market-environment-feed';

process.env.AGENT_DATA_DIR=mkdtempSync(path.join(tmpdir(),'zh-market-context-'));
process.env.AGENT_TEST_MODE='1';
await import('../server/notifications');
const d=await import('../server/db'),cfg=await import('../server/feishu/config'),u=await import('../server/feishu/unified-store');
const mat=await import('../server/personal-watch/material-drafts'),lib=await import('../server/library/service'),ctx=await import('../server/personal-watch/market-environment');
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
const source=d.id(),msg=d.id();
const profile={appId:'cli_fixture',tenantKey:'test',ownerOpenId:'ou_fixture',botOpenId:'ou_testbot',radarChatId:'oc_group',taskIds:[d.id()],environment:'test',enabled:true};
cfg.saveConnection({appId:profile.appId,appSecret:'synthetic-fixture-only',enabled:true,allowedUsers:[profile.ownerOpenId],allowedChats:[],collectionMode:false});
writeFileSync(u.profilePath,JSON.stringify(profile));
d.exec("INSERT INTO runs(id,mode,status,revision,created_at) VALUES(?,'feishu_ingest','succeeded',0,?)",source,d.now());
d.exec("INSERT INTO feishu_scopes VALUES(?,?,?,?,?,'p2p','',?,?,?)",source,profile.appId,profile.tenantKey,profile.ownerOpenId,'oc_dm',cfg.connection()!.generation,d.id(),msg);
d.exec("INSERT INTO feishu_inbox VALUES(?,?,?,?,NULL,'text',?,?,?,?)",d.id(),msg,profile.ownerOpenId,'oc_dm','{}',source,cfg.connection()!.generation,d.now());
const scope=u.scopeFor(source)!;
const at=new Date('2026-11-26T18:00:00+08:00'),later=new Date('2026-11-27T18:00:00+08:00'),tomorrow=new Date('2026-11-30T19:00:00+08:00');
const quote='合成来源：成交额能不能守住 1.5 万亿以上；两融余额是否抬升；涨停家数是否回落？';
function draft(text=quote,summary='待核对'){
 const entry=lib.ingest({text,intent:'collect',eventKey:d.id()}).entryIds[0];
 const key=mat.queueMaterialDraft([entry]),asset=lib.entry(entry).asset_id;
 const chunk=d.one<{id:string}>('SELECT id FROM library_chunks WHERE asset_id=? AND ordinal=0',asset)?.id??d.id();
 d.exec('INSERT OR IGNORE INTO library_chunks VALUES(?,?,0,?,?)',chunk,asset,'合成原文',text);
 d.exec("UPDATE library_entries SET parse_state='ready' WHERE id=?",entry);
 const body={title:'合成草案',steps:[{text:summary,citations:[{entryId:entry,chunkId:chunk,locator:'合成原文',quote:text}]}],background:[],question:null,opening:null,limitation:'假设'};
 d.exec('UPDATE material_strategy_drafts SET body=? WHERE run_id=?',JSON.stringify(body),key);
 d.exec("UPDATE runs SET status='succeeded' WHERE id=?",key);
 return {key,entry};
}
function facts(day:string):EnvironmentFacts{
 return {turnover:{day,shYi:8200,szYi:8100,urls:['https://example.com/sh','https://example.com/sz']},
  margin:{points:[{day,yuan:2.1e12}],url:'https://example.com/margin'},
  breadth:{day,at:day+'T15:00:00+08:00',up:1250,down:1500,limitUp:19,url:'https://example.com/breadth'}};
}
test('first close comparison is discovered automatically, requires source support, and stands independently of recurring consent',async()=>{
 const {key}=draft(),other=draft('合成材料只讨论单一公司。','市场广度上涨家数和成交额').key;
 let n=0;
 const fetcher=async(day:string)=>{n++;return facts(day);};
 assert.equal(ctx.marketView(scope,key).pending,true);
 await ctx.tickMarketContexts(at,fetcher);
 await ctx.tickMarketContexts(at,fetcher);
 assert.equal(n,1);
 assert.equal(ctx.marketView(scope,other).available,false);
 const v=ctx.marketView(scope,key);
 assert.equal(v.enabled,false);assert.equal(v.pending,false);assert.equal(v.checks.length,1);assert.equal(v.checks[0].session,null);
 const lines=v.checks[0].lines;
 assert.match(lines[0].meaning,/达到.*1.5 万亿元/);
 assert.deepEqual(lines.map(l=>l.label),['沪深 A 股成交额','融资融券余额','涨停家数']);
 assert.equal(lines[2].value,'19 家');assert.match(lines[2].meaning,/缺少上一交易日/);
 await ctx.tickMarketContexts(later,fetcher);assert.equal(n,1);
 ctx.configureMarket(scope,key,true,'2026-11-25');
 await ctx.tickMarketContexts(later,fetcher);await ctx.tickMarketContexts(later,fetcher);
 assert.equal(n,2);
 const next=ctx.marketView(scope,key);assert.equal(next.checks[0].session,3);
 assert.match(next.checks[0].lines[2].meaning,/持平/);
 ctx.configureMarket(scope,key,false,'2026-11-25');
 await ctx.tickMarketContexts(tomorrow,fetcher);assert.equal(n,2);
});
test('manual check races with initial work, pausing or editing the source fences a late response',async()=>{
 let calls=0,finish!:()=>void;
 const slow=async(day:string)=>{calls++;await new Promise<void>(done=>{finish=done;});return facts(day);};
 const {key}=draft();
 const manual=ctx.checkMarket(scope,key,at,slow);
 await ctx.tickMarketContexts(at,slow);
 const pending=await ctx.checkMarket(scope,key,at,slow);assert.ok(pending.pending);assert.equal(calls,1);
 finish();await manual;
 ctx.configureMarket(scope,key,true,null);
 const daily=ctx.tickMarketContexts(later,slow);
 ctx.configureMarket(scope,key,false,null);
 finish();await daily;
 assert.equal(ctx.marketView(scope,key).checks.length,1);
 const editing=draft();const update=ctx.checkMarket(scope,editing.key,at,slow);
 lib.annotate(editing.entry,'合成纠正：条件已经变化','correction');finish();await assert.rejects(update);
 assert.equal(d.one('SELECT 1 FROM material_market_checks WHERE draft=?',editing.key),undefined);
});
test('worker recovers an expired lease, keeps the earlier timestamp after partial failure, and skips withdrawn access',async()=>{
 const {key}=draft('合成：核对上涨家数和涨停家数。');
 d.exec('INSERT INTO material_market_leases VALUES(?,?,?,?)',key,'2026-11-27',d.id(),'2020-01-01T00:00:00.000Z');
 await ctx.tickMarketContexts(later,async day=>facts(day));
 const old=ctx.marketView(scope,key).checks[0];
 assert.deepEqual(old.lines.map(l=>[l.label,l.value]),[['上涨家数','1250 家'],['涨停家数','19 家']]);
 const missing=await ctx.checkMarket(scope,key,new Date(+later+60000),async()=>({turnover:null,breadth:null,margin:null}));
 assert.equal(missing.checks[0].checked,old.checked);
 ctx.configureMarket(scope,key,true,null);
 writeFileSync(u.profilePath,JSON.stringify({...profile,enabled:false}));
 let calls=0;await ctx.tickMarketContexts(tomorrow,async day=>{calls++;return facts(day);});
 assert.equal(calls,0);assert.throws(()=>ctx.marketView(scope,key));
 writeFileSync(u.profilePath,JSON.stringify(profile));
 assert.equal(ctx.marketView(scope,key).enabled,false);
});
test('dates and market thresholds preserve their source context',()=>{
 assert.equal(ctx.closedMarketDay(new Date('2026-11-30T09:30:00+08:00')),'2026-11-27');
 assert.equal(ctx.sessionNumber(null,'2026-11-30'),null);assert.equal(ctx.sessionNumber('2026-11-27','2026-11-30'),2);
 const view=mat.readMaterialDraft(scope,draft().key)!;
 assert.equal(ctx.marketQuestions({...view,note:'合成想法：成交额若达到2万亿。'}).floor,null);
 const narrow=mat.readMaterialDraft(scope,draft('合成：该股成交额达到1万亿。半导体板块涨停家数。').key)!;
 const w=ctx.marketQuestions(narrow);assert.equal(w.turnover,false);assert.equal(w.limitUp,false);
});
