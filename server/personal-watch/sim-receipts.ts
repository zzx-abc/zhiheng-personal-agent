import {db, exec, now, one} from '../db';
import {localParts} from '../observation/calendar';
import type {Rules} from './rules';

db.exec(`CREATE TABLE IF NOT EXISTS personal_watch_sim_receipts(
 signal TEXT NOT NULL REFERENCES personal_watch_signals(id) ON DELETE CASCADE,
 deal TEXT NOT NULL, filled_at TEXT NOT NULL, price REAL NOT NULL, shares INTEGER NOT NULL, imported_at TEXT NOT NULL,
 PRIMARY KEY(signal,deal))`);

type Signal={id:string;kind:string;at:string;valid_until:string;day:string;snapshot:string;rules:string};
export function signalForWatch(watch:string,signalId:string){
 return one<Signal>(`SELECT s.id,s.kind,s.at,s.valid_until,s.day,s.snapshot,v.rules FROM personal_watch_signals s
 JOIN personal_watch_versions v ON v.id=s.version WHERE s.watch=? AND s.id=?`,watch,signalId);
}
// Import only the matching simulated fill cells. Account identifiers on a pasted statement are discarded.
export function importSimReceipt(signal:Signal,text:string){
 if(signal.kind!=='entry')throw Error('当前支持关联模拟买入回报。');
 const lines=text.trim().split(/\r?\n/).filter(Boolean);
 if(lines.length!==2)throw Error('请一起粘贴模拟成交表的表头和一条成交行（制表符分列）。');
 const heads=lines[0].split('\t').map(x=>x.trim()), cells=lines[1].split('\t').map(x=>x.trim());
 const field=(...names:string[])=>cells[heads.findIndex(x=>names.includes(x))]??'';
 const direction=field('买卖方向','买卖标志','操作','方向','成交类别');
 const code=field('证券代码','股票代码','代码').replace(/^=/,'').replace(/^"|"$/g,'');
 const r=JSON.parse(signal.rules) as Rules;
 const day=field('成交日期','日期').replaceAll('/','-').replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
 const time=field('成交时间','时间'), at=Date.parse(day+'T'+time+'+08:00');
 const price=Number(field('成交均价','成交价格','成交价')), shares=Number(field('成交数量','成交股数').replace(/,(?=\d{3}(?:,|$))/g,''));
 const deal=field('成交编号','成交序号','成交合同号');
 if(!/^(证券|股票|普通)?买入$/.test(direction)||code!==r.stock.symbol.slice(2)||day!==signal.day||
  !/^\d\d:\d\d:\d\d$/.test(time)||!Number.isFinite(at)||at<Date.parse(signal.at)||at>Date.now()||
  !Number.isFinite(price)||price<=0||price>r.cap||!Number.isSafeInteger(shares)||shares<=0||!/^[-A-Za-z0-9_]{1,48}$/.test(deal)){
  throw Error('回报的代码、买入方向、成交日期/时间、限价、股数或成交编号与本信号不符。');
 }
 if(localParts(new Date(at)).minute>=897)throw Error('这项模拟核对只接收连续竞价阶段的成交。');
 const orderTime=field('委托时间');
 if(orderTime||at>=Date.parse(signal.valid_until)){
  const submitted=Date.parse(day+'T'+orderTime+'+08:00');
  if(!/^\d\d:\d\d:\d\d$/.test(orderTime)||!Number.isFinite(submitted)||submitted<Date.parse(signal.at)||submitted>=Date.parse(signal.valid_until)||submitted>at)
   throw Error('成交已超出信号时段或委托时间不匹配。请在该行提供可核对的「委托时间」。');
 }
 const existing=one<{signal:string;price:number;shares:number;filled_at:string}>(`SELECT r.* FROM personal_watch_sim_receipts r JOIN personal_watch_signals a ON a.id=r.signal
  JOIN personal_watches w ON w.id=a.watch WHERE r.deal=? AND a.day=? AND w.owner=(SELECT p.owner FROM personal_watches p JOIN personal_watch_signals s ON s.watch=p.id WHERE s.id=?)`,deal,day,signal.id);
 const filledAt=new Date(at).toISOString();
 if(existing){
  if(existing.signal===signal.id&&existing.price===price&&existing.shares===shares&&existing.filled_at===filledAt)return '这笔模拟回报已核对，无需重复登记。';
  throw Error('该成交编号已绑定其他回报，请核对原始成交表。');
 }
 const order=JSON.parse(signal.snapshot).order;
 if(order?.shares!=null){
  const recorded=one<{n:number}>('SELECT coalesce(sum(shares),0) n FROM personal_watch_sim_receipts WHERE signal=?',signal.id)!.n;
  if(recorded+shares>order.shares)throw Error('累计模拟成交数量超过信号的委托数量。');
 }
 exec('INSERT INTO personal_watch_sim_receipts VALUES(?,?,?,?,?,?)',signal.id,deal,filledAt,price,shares,now());
 return '已关联手动导入的同花顺模拟成交回报。';
}
