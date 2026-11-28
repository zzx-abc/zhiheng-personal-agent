import {all} from '../db';
import {issuerByCode} from '../disclosure-follow/source';
import {requireScope,type Scope} from '../feishu/unified-store';
import {themeCatalog} from '../observation/themes';
import {rulesSchema} from './rules';
import type {Candidate,Pool} from './proposal-sources';

type Security=Pick<Candidate,'symbol'|'name'>;

function publicCodes(text:string){
 const symbols=new Set<string>();
 for(const token of text.matchAll(/(?<![a-z0-9])(?:(sh|sz)\s*)?((?:00|30|60|68)\d{4})(?:\.(sz|sh))?(?![a-z0-9])/gi)){
  const [,prefix,code,suffix]=token;
  const exchange=code.startsWith('6')?'sh':'sz';
  if([prefix,suffix].every(value=>!value||value.toLowerCase()===exchange))symbols.add(exchange+code);
 }
 return symbols;
}
function ownConfirmedStocks(s:Scope):Security[]{
 requireScope(s,true);
 const owner=JSON.stringify([s.app,s.tenant,s.sender,s.chat,s.generation]);
 const rows=all<{rules:string}>(`SELECT DISTINCT v.rules FROM personal_watch_versions v
  JOIN personal_watches w ON w.id=v.watch WHERE w.owner=?`,owner);
 return rows.flatMap(row=>{
  const rules=rulesSchema.safeParse(JSON.parse(row.rules)).data;
  return rules?[rules.stock,...rules.peers]:[];
 });
}
export async function personalPools(text:string,s?:Scope):Promise<Pool[]>{
 if(s)requireScope(s,true);
 const symbols=publicCodes(text),explicit=new Map<string,Candidate>();
 const pools:Pool[]=[];
 for(const theme of themeCatalog()){
  const stocks:Candidate[]=[];
  let named=false;
  for(const m of theme.members){
   if(!m.verified||m.role==='pending'||!m.sources.length)continue;
   const candidate:Candidate={symbol:m.symbol,name:m.name,segments:m.segments,role:m.role,sources:m.sources,relative3:null,relative5:null};
   if(symbols.has(m.symbol)||text.includes(m.name)||m.aliases.some(alias=>alias.length>=2&&text.includes(alias))){
    named=true;explicit.set(m.symbol,candidate);
   }
   stocks.push(candidate);
  }
  if(stocks.length>=3&&(named||text.includes(theme.name)))pools.push({id:theme.id,name:theme.name,scope:theme.scope,stocks});
 }
 function addSpecified(stock:Security){
  if(!explicit.has(stock.symbol))explicit.set(stock.symbol,{...stock,segments:[],role:'本人点名',relative3:null,relative5:null,sources:[]});
 }
 if(s)for(const stock of ownConfirmedStocks(s)){
  if(symbols.has(stock.symbol)||text.includes(stock.name))addSpecified(stock);
 }
 const missing=[...symbols].filter(symbol=>!explicit.has(symbol));
 if(missing.length>3)return [];
 if(missing.length){
  const signal=AbortSignal.timeout(10000);
  const checked=await Promise.all(missing.map(symbol=>issuerByCode(symbol,signal).catch(()=>null)));
  if(checked.some(stock=>stock===null))return [];
  for(const stock of checked)if(stock)addSpecified(stock);
 }
 if(explicit.size===3){
  return [{id:'personal-selection',name:'本人指定的三只证券',scope:'三只证券来自本次原话。参照关系是本人的观察假设。',stocks:[...explicit.values()]}];
 }
 // A theme can supply missing peers only when it covers all explicitly identified securities.
 return pools.filter(pool=>[...explicit.keys()].every(symbol=>pool.stocks.some(stock=>stock.symbol===symbol)));
}
