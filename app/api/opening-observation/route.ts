import {NextRequest,NextResponse} from 'next/server';
import {z} from 'zod';
import {guard} from '../../../server/security';
import {webStrategyScope} from '../../../server/personal-watch/workspace';
import {openingRules} from '../../../server/personal-watch/opening-rules';
import {currentOpeningObservation,pauseOpeningObservation,previewOpeningObjects,startOpeningObservation} from '../../../server/personal-watch/opening-observation';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const request=z.discriminatedUnion('action',[
 z.object({action:z.literal('verify'),draft:z.uuid(),terms:z.array(z.string().trim().min(2).max(12)).length(3)}).strict(),
 z.object({action:z.literal('start'),draft:z.uuid(),confirmed:z.literal(true),untilDay:z.iso.date(),rules:openingRules}).strict(),
 z.object({action:z.literal('pause'),draft:z.uuid()}).strict(),
]);
const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'no-store'}});
function scope(req:NextRequest){
 guard(req);const binding=webStrategyScope();
 if(!binding)throw Error('请先连接已授权的本人私聊。');
 return binding.scope;
}
export async function GET(req:NextRequest){
 try{return json({observation:currentOpeningObservation(scope(req),z.uuid().parse(req.nextUrl.searchParams.get('draft')))});}
 catch(e){return json({error:e instanceof Error?e.message:'读取开盘观察失败。'},400);}
}
export async function POST(req:NextRequest){
 try{
  const s=scope(req);
  if(!req.headers.get('content-type')?.includes('application/json'))return json({error:'仅接收 JSON 操作'},415);
  const raw=await req.text();if(raw.length>4096)throw Error('参数过长。');
  const action=request.parse(JSON.parse(raw));
  if(action.action==='verify')return json({stocks:await previewOpeningObjects(s,action.draft,action.terms)});
  if(action.action==='pause')pauseOpeningObservation(s,action.draft);
  else await startOpeningObservation(s,action.draft,action.rules,action.untilDay,action.confirmed);
  return json({observation:currentOpeningObservation(s,action.draft)});
 }catch(e){return json({error:e instanceof z.ZodError?'请核对对象、正数幅度和截止时间。':e instanceof Error?e.message:'设置开盘观察失败。'},400);}
}
