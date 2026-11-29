import {NextRequest,NextResponse} from 'next/server';
import {z} from 'zod';
import {guard} from '../../../server/security';
import {webStrategyScope} from '../../../server/personal-watch/workspace';
import {rotationRules} from '../../../server/personal-watch/rotation-rules';
import {configureRotationWatch,listRotationWatches,pauseRotationWatch} from '../../../server/personal-watch/rotation-watch';

export const runtime='nodejs';
export const dynamic='force-dynamic';

const actionSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('start'),draft:z.uuid(),rules:rotationRules,confirmed:z.literal(true)}).strict(),
 z.object({action:z.literal('pause'),draft:z.uuid(),id:z.uuid()}).strict(),
]);
const json=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'no-store'}});

function scope(req:NextRequest){
 guard(req);
 const binding=webStrategyScope();
 if(!binding)throw Error('请先连接已授权的本人飞书私聊。');
 return binding.scope;
}

export async function GET(req:NextRequest){
 try{
  const owner=scope(req);
  const draft=z.uuid().optional().parse(req.nextUrl.searchParams.get('draft')??undefined);
  return json({watches:listRotationWatches(owner,draft)});
 }catch(e){return json({error:e instanceof z.ZodError?'找不到对应草案。':e instanceof Error?e.message:'读取观察状态失败。'},400);}
}

export async function POST(req:NextRequest){
 try{
  const owner=scope(req);
  if(!req.headers.get('content-type')?.includes('application/json'))return json({error:'此操作需要 JSON 参数。'},415);
  const raw=await req.text();
  if(raw.length>4096)return json({error:'观察参数过长。'},413);
  const action=actionSchema.parse(JSON.parse(raw));
  if(action.action==='start')await configureRotationWatch(owner,action.draft,action.rules,action.confirmed);
  else pauseRotationWatch(owner,action.draft,action.id);
  return json({watches:listRotationWatches(owner,action.draft)});
 }catch(e){return json({error:e instanceof z.ZodError?'请核对交易日、两组证券和对照指数。':e instanceof Error?e.message:'更新观察失败。'},400);}
}
