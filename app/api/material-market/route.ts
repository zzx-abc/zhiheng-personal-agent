import {NextRequest,NextResponse} from 'next/server';
import {z} from 'zod';
import {guard} from '../../../server/security';
import {webStrategyScope} from '../../../server/personal-watch/workspace';
import {checkMarket,configureMarket,marketView} from '../../../server/personal-watch/market-environment';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const result=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{'Cache-Control':'no-store'}});
function scope(req:NextRequest){guard(req);const s=webStrategyScope()?.scope;if(!s)throw Error('本人私聊授权未就绪。');return s;}
const actions=z.discriminatedUnion('action',[
 z.object({action:z.literal('check'),draft:z.uuid()}).strict(),
 z.object({action:z.literal('configure'),draft:z.uuid(),enabled:z.boolean(),firstDay:z.iso.date().nullable()}).strict()
]);
export async function GET(req:NextRequest){
 try{return result(marketView(scope(req),z.uuid().parse(req.nextUrl.searchParams.get('draft'))));}
 catch(e){return result({error:e instanceof Error?e.message:'读取失败'},400);}
}
export async function POST(req:NextRequest){
 try{
  const s=scope(req),a=actions.parse(await req.json());
  return result(a.action==='check'?await checkMarket(s,a.draft):configureMarket(s,a.draft,a.enabled,a.firstDay));
 }catch(e){return result({error:e instanceof Error?e.message:'核对失败'},400);}
}
