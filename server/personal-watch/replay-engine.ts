import {canSell,continuousMinute,entryVerdict,holdingVerdict,signalValidUntil,stableSignalId,thirdSession,type Frame,type Minute,type Rules} from './rules';
import type {MinuteSession} from './feed';

export const paperCosts={initialCash:100000,slippageBps:5,commissionBps:3,minCommission:5,transferBps:0.1,sellLevyBps:5};
export type PaperBook={cash:number;shares:number;basis:number;buyDay:string|null;reduced:boolean;thirdClose:number|null;holdingKinds:string[]};
export const emptyBook=():PaperBook=>({cash:paperCosts.initialCash,shares:0,basis:0,buyDay:null,reduced:false,thirdClose:null,holdingKinds:[]});
export type PaperFill={signalId:string;at:string;side:'buy'|'sell';price:number;shares:number;fee:number};
export type PaperSignal={id:string;kind:string;at:string;validUntil:string;reason:string;outcome:string;frames:{symbol:string;at:string;price:number;prev:number;dayLow:number;bars:number}[]};
export type PaperDay={state:string;reason:string;observedAt:string;book:PaperBook;gaps?:string[];signals:PaperSignal[];fills:PaperFill[]};
type Frozen={id:string;rules:Rules;untilDay:string};
export const timeAt=(date:string,min:number)=>date+'T'+String(Math.floor(min/60)).padStart(2,'0')+':'+String(min%60).padStart(2,'0')+':00+08:00';
const cents=(n:number)=>Math.round(n*100)/100;
function fees(value:number,side:'buy'|'sell'){
 const c=paperCosts;
 return cents(Math.max(c.minCommission,value*c.commissionBps/10000)+value*(c.transferBps+(side==='sell'?c.sellLevyBps:0))/10000);
}
function visible(session:MinuteSession|undefined,date:string,end:number):Frame|null{
 if(!session||session.date!==date)return null;
 const bars=session.bars.filter(b=>b.end<=end);
 if(!bars.length||bars.at(-1)!.end!==end)return null;
 return {bars,prev:session.prev,low:Math.min(...bars.map(b=>b.low)),price:bars.at(-1)!.close,at:timeAt(date,end)};
}
function simulateOrder(s:PaperSignal,b:Minute,date:string,r:Rules,book:PaperBook):PaperFill|null{
 const side=s.kind==='entry'?'buy':'sell';
 if(side==='sell'&&(!book.buyDay||!canSell(book.buyDay,date)))return null;
 // Next continuous minute only. A one-price bar gives no evidence of queue priority.
 if(b.end>=897||b.high===b.low||b.lots<=0||Date.parse(timeAt(date,b.end))>Date.parse(s.validUntil))return null;
 const slip=paperCosts.slippageBps/10000;
 const price=side==='buy'?Math.ceil((b.open*(1+slip)-1e-8)*100)/100:Math.floor((b.open*(1-slip)+1e-8)*100)/100;
 if(price>b.high||price<b.low||side==='buy'&&price>r.cap||s.kind==='trim'&&price<r.trimLow)return null;
 let shares=book.shares;
 if(side==='buy'){
  const budget=book.cash*r.percent/100;
  shares=Math.floor(budget/(100*r.cap))*100;
  while(shares>0&&price*shares+fees(price*shares,side)>budget)shares-=100;
 }else if(s.kind==='trim')shares=Math.floor(book.shares/200)*100;
 if(shares<=0||shares>b.lots*100)return null;
 const fee=fees(shares*price,side);
 if(side==='buy'){
  book.cash=cents(book.cash-price*shares-fee);book.buyDay=date;book.basis=price;book.shares=shares;
 }else{
  book.cash=cents(book.cash+price*shares-fee);book.shares-=shares;
  if(s.kind==='trim')book.reduced=true;
 }
 return {signalId:s.id,at:timeAt(date,b.end),side,price,shares,fee};
}
export function replaySession(v:Frozen,date:string,sessions:MinuteSession[],prior=emptyBook()):PaperDay{
 const r=v.rules, book={...prior,holdingKinds:[...(prior.holdingKinds||[])]},signals:PaperSignal[]=[],fills:PaperFill[]=[];
 const main=sessions.find(x=>x.symbol===r.stock.symbol);
 if(!main||main.date!==date||!main.bars.length)throw Error('主股当日分钟线缺失');
 const others=r.peers.map(stock=>sessions.find(s=>s.symbol===stock.symbol));
 let state='未触发',reason='尚未达到入场条件',pending:PaperSignal|null=null,invalid=false;
 for(const b of main.bars){
  if(b.end>=897)break;
  if(pending){
   const fill=simulateOrder(pending,b,date,r,book);
   if(fill){fills.push(fill);pending.outcome='模拟成交';state='模拟成交';reason=pending.reason;}
   else {pending.outcome='模拟未成交';state='模拟未成交';reason='下一根连续竞价分钟线不支持按限价、滑点及数量假设成交';}
   pending=null;
  }
  if(!continuousMinute(b.end)||invalid||!book.buyDay&&date>v.untilDay||book.buyDay&&!book.shares)continue;
  const stock=visible(main,date,b.end)!;
  const peers=others.map(s=>visible(s,date,b.end)).filter((x):x is Frame=>!!x);
  let kind='',why='';
  if(book.buyDay){
   const h=holdingVerdict(r,stock,{buyDay:book.buyDay,basis:book.basis,reduced:book.reduced},date,book.thirdClose??undefined);
   kind=h.kind;why=h.reason;
  }else{
   const d=entryVerdict(r,stock,peers,b.end);
   if(!signals.length){state=d.state==='unknown'?'观望':'未触发';reason=d.reason;}
   if(d.state==='entry'||d.state==='invalid'){kind=d.state;why=d.reason;}
  }
  if(!kind||signals.some(s=>s.kind===kind)||book.holdingKinds.includes(kind))continue;
  if(book.buyDay)book.holdingKinds.push(kind);
  const at=stock.at;
  const sig:PaperSignal={id:stableSignalId(v.id,date,kind),kind,at,validUntil:signalValidUntil(at),reason:why,outcome:'待下一分钟核对',frames:[{key:r.stock.symbol,f:stock},...others.flatMap(s=>{const f=visible(s,date,b.end);return f?[{key:s!.symbol,f}]:[]})].map(({key,f})=>({symbol:key,at:f.at,price:f.price,prev:f.prev,dayLow:f.low,bars:f.bars.length}))};
  signals.push(sig);
  if(kind==='invalid'){invalid=true;state='已失效';reason=why;sig.outcome='无委托';}
  else if(kind.endsWith('-locked')){state='当日不可卖';reason=why;sig.outcome='T+1，无模拟委托';}
  else {pending=sig;state='已触发';reason=why;}
 }
 const last=main.bars.at(-1)!;
 if(pending&&last.end>=897){pending.outcome='模拟未成交';state='模拟未成交';reason='连续竞价结束，委托过期';}
 if(book.buyDay&&thirdSession(book.buyDay)===date&&last.end===900)book.thirdClose=last.close;
 if(!signals.length&&book.buyDay){state=book.shares?'模拟持仓':'已模拟退出';reason=book.buyDay===date?'当日模拟买入，T+1 才可卖出':'继续按已冻结的持仓条件观察';}
 return {state,reason,observedAt:timeAt(date,last.end),book,signals,fills};
}
