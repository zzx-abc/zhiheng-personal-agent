import {NextRequest, NextResponse} from 'next/server';
import {z} from 'zod';
import {guard} from '../../../server/security';
import {one,transaction} from '../../../server/db';
import {privateWatch,queueMarketDraft,runStrategyAction,signalEvidence,strategyDetail,strategyWorkspace,webStrategyScope} from '../../../server/personal-watch/workspace';
import {queuePersonalDraft,personalDraftStatus} from '../../../server/personal-draft-jobs';
import {listPersonalInputs} from '../../../server/personal-watch/personal-input';
import {listStrategyMaterials,materialDrafts,queueMaterialDraft} from '../../../server/personal-watch/material-drafts';
import {weeklyStrategies} from '../../../server/personal-watch/weekly';
import {importSimReceipt,signalForWatch} from '../../../server/personal-watch/sim-receipts';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const watch=z.string().regex(/^P-[a-f\d]{8}$/i);
const version=z.string().regex(/^V-[a-f\d-]{36}$/i);
const day=z.iso.date();
const actions=z.discriminatedUnion('action',[
 z.object({action:z.literal('generate')}).strict(),
 z.object({action:z.literal('generate_material'),entryIds:z.array(z.uuid()).min(1).max(5),note:z.string().trim().max(2000).optional(),requestId:z.uuid().optional()}).strict(),
 z.object({action:z.literal('generate_personal'),text:z.string().trim().min(1).max(4000).optional(),recordId:z.uuid().optional()}).strict(),
 z.object({action:z.literal('activate'),id:watch,date:day,capital:z.number().positive().finite().max(1000000000000).multipleOf(.01).optional()}),
 z.object({action:z.literal('pause'),id:watch}),
 z.object({action:z.literal('replay'),id:version,date:day}),
 z.object({action:z.literal('paper'),id:version,enabled:z.boolean()}),
 z.object({action:z.literal('sim_receipt'),id:watch,signal:z.string().min(5).max(95),simulationConfirmed:z.literal(true),table:z.string().max(8192)})
]);
const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'no-store'}});
function privateScope(){const binding=webStrategyScope();if(!binding)throw Error('请先在已授权的知衡飞书私聊发送一条消息。');return binding.scope;}
export async function GET(req:NextRequest){
 try{
  guard(req);
  const query=req.nextUrl.searchParams;
  if(query.has('materials'))return json({materials:listStrategyMaterials(privateScope())});
  if(query.has('ideas'))return json({ideas:listPersonalInputs(privateScope())});
  if(query.has('week')){
   const reviewId=query.get('week');
   const period=reviewId==='recent'?{period_start:new Date(Date.now()-7*86400000).toISOString(),period_end:new Date().toISOString()}:
    one<{period_start:string;period_end:string}>('SELECT period_start,period_end FROM weekly_reviews WHERE id=?',z.uuid().parse(reviewId));
   if(!period)throw Error('这一期回顾不存在。');
   const s=webStrategyScope();
   return json({period,items:s?weeklyStrategies(s.scope,period.period_start,period.period_end):[]});
  }
  if(query.has('signal'))return json(signalEvidence(privateScope(),watch.parse(query.get('watch')),z.string().min(5).max(95).parse(query.get('signal'))));
  if(query.has('watch'))return json(await strategyDetail(privateScope(),watch.parse(query.get('watch'))));
  const binding=webStrategyScope();
  return json({...strategyWorkspace(),materialDrafts:binding?materialDrafts(binding.scope):[],personalJob:binding?personalDraftStatus(binding.scope):null});
 }catch(e){return json({error:e instanceof Error?e.message:'读取策略失败。'},400);}
}
export async function POST(req:NextRequest){
 try{
  guard(req);
  if(!req.headers.get('content-type')?.includes('application/json'))return json({error:'仅接收 JSON 操作'},415);
  const body=await req.text();if(body.length>12000)throw Error('提交内容过长，请缩短后重试。');
  const a=actions.parse(JSON.parse(body));
  if(a.action==='generate_material')return json({runId:queueMaterialDraft(a.entryIds,a.note,a.requestId)},202);
  if(a.action==='generate')return json({runId:queueMarketDraft()},202);
  if(a.action==='generate_personal'){
   if(!a.text&&!a.recordId)throw Error('请写下想法或选择一条原话。');
   return json({runId:queuePersonalDraft(a)},202);
  }
  const s=privateScope();
  if(a.action==='sim_receipt'){
   privateWatch(s,a.id);const signal=signalForWatch(a.id,a.signal);
   if(!signal)throw Error('这个策略没有对应信号。');
   return json({message:transaction(()=>importSimReceipt(signal,a.table))});
  }
  return json(await runStrategyAction(s,a));
 }catch(e){return json({error:e instanceof Error?e.message:'策略操作失败。'},400);}
}
