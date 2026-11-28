// Synthetic diagnostics and a loopback-only SDK handshake. No platform credentials or messages.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import type {Duplex} from 'node:stream';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.AGENT_DATA_DIR=mkdtempSync(path.join(os.tmpdir(),'zhiheng-ws-health-'));
process.env.AGENT_TEST_MODE='1';
const d=await import('../server/db');
const {recordWsHealth,wsTimeouts}=await import('../server/feishu/runtime');
after(()=>{d.db.close();rmSync(process.env.AGENT_DATA_DIR!,{recursive:true,force:true});});
const now=Date.parse('2026-11-13T01:00:00Z');
type Health={state:string;phase:string;attempts:number;last_attempt_ms:number|null;next_attempt_ms:number|null;changed_at:string};
const read=()=>d.one<Health>('SELECT * FROM feishu_ws_health WHERE id=1')!;
test('diagnostics distinguish backoff, a bounded handshake, no progress and recovery; polling only advances heartbeat',()=>{
 const status={state:'reconnecting' as const,reconnectAttempts:2,lastConnectTime:now-120_000,nextConnectTime:now+20_000,secretCanary:'synthetic-private-data'};
 recordWsHealth(status,new Date(now));
 assert.equal(read().phase,'waiting_retry');assert.equal(read().attempts,2);assert.doesNotMatch(JSON.stringify(read()),/secretCanary|synthetic-private-data/);
 recordWsHealth(status,new Date(now+5_000));assert.equal(read().changed_at,new Date(now).toISOString());
 assert.equal(d.one<{heartbeat:string}>('SELECT heartbeat FROM feishu_runtime')!.heartbeat,new Date(now+5_000).toISOString());
 recordWsHealth({...status,lastConnectTime:now+20_000},new Date(now+25_000));assert.equal(read().phase,'attempting');
 recordWsHealth({...status,lastConnectTime:now+20_000},new Date(now+67_000));assert.equal(read().phase,'no_progress');
 recordWsHealth({state:'connected',reconnectAttempts:0,lastConnectTime:now+70_000},new Date(now+70_100));
 assert.equal(read().phase,'connected');assert.equal(read().attempts,0);
});
test('installed SDK times out a stuck loopback upgrade and reconnects with one client and one event handler',async()=>{
 const Lark=await import('@larksuiteoapi/node-sdk');
 const sockets=new Set<Duplex>();
 const server=createServer();
 let upgrades=0,discovery=0,opened=0,events=0;
 server.on('upgrade',(req,socket)=>{
  sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));
  if(++upgrades===1)return; // The first server socket intentionally never acknowledges the handshake.
  const accept=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();assert.ok(address&&typeof address==='object');
 const httpInstance=Object.assign(Object.create(Lark.defaultHttpInstance),{request:async()=>{
  discovery++;
  return {code:0,data:{URL:'ws://127.0.0.1:'+address.port+'/ws?device_id=test&service_id=1',ClientConfig:{PingInterval:120,ReconnectCount:4,ReconnectInterval:1,ReconnectNonce:0}}};
 }});
 const quiet={trace:()=>{},debug:()=>{},info:()=>{},warn:()=>{},error:()=>{}};
 const ready=Promise.withResolvers<void>();
 const onReady=()=>{opened++;ready.resolve();};
 const ws=new Lark.WSClient({appId:'cli_0123456789abcdef',appSecret:'synthetic-only',logger:quiet,httpInstance,
  ...wsTimeouts,handshakeTimeoutMs:100,onReady,onReconnected:onReady});
 let deadline:ReturnType<typeof setTimeout>|undefined;
 try{
  assert.equal(wsTimeouts.handshakeTimeoutMs,15_000);assert.equal(wsTimeouts.wsConfig.pingTimeout,20);
  await ws.start({eventDispatcher:new Lark.EventDispatcher({logger:quiet}).register({'im.message.receive_v1':async()=>{events++;}})});
  await Promise.race([ready.promise,new Promise<never>((_,reject)=>{deadline=setTimeout(()=>reject(Error('SDK did not recover on loopback')),4_000);})]);
  assert.equal(ws.getConnectionStatus().state,'connected');assert.equal(discovery,2);assert.equal(upgrades,2);assert.equal(opened,1);assert.equal(events,0);
 }finally{
  clearTimeout(deadline);ws.close({force:true});for(const socket of sockets)socket.destroy();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
 }
});
