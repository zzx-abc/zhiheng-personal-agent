import type {StockView, ThemeReport} from './theme-types';

function names(values:string[],unit:string){
 const limit=3,unique=[...new Set(values)];
 const shown=unique.slice(0,limit).join('、');
 return unique.length>limit?shown+'等'+unique.length+unit:shown;
}

export function periodicBrief(report:ThemeReport){
 const clock=new Date(report.observedAt).toLocaleString('zh-CN',{
  timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false
 });
 const changes=report.events.filter(event=>event.notify);
 const lines=['知衡｜策略观察',clock+' 定时检查 · '+report.phase];
 if(report.baseline)lines.push('本轮建立基线。');
 else if(changes.length){
  lines.push('本轮新增 '+changes.length+' 项变化。');
  const ordered=[...changes].sort((a,b)=>Number(b.kind==='risk')-Number(a.kind==='risk'));
  for(const event of ordered.slice(0,3)){
   const themes=report.themes.filter(theme=>event.themeIds.includes(theme.id)).map(theme=>theme.name);
   const change=event.names.length===1?event.change:(event.kind==='risk'?'出现弱化或风险条件':'连续满足观察条件');
   lines.push(names(event.names,'项')+'（'+themes.join('、')+'） '+change);
  }
 }else if(!report.unique.valid)lines.push('本轮历史比较数据不足，暂无可核验的新变化。');
 else if(!report.events.length)lines.push('可核验范围内没有新增条件变化。');
 else lines.push('本轮没有启用提醒的新增变化。');
 lines.push('可比较3日和5日相对沪深300表现的股票 '+report.unique.valid+'/'+report.unique.configured+' 只。');

 const stocks=new Map<string,StockView>(),affectedThemes:string[]=[];
 for(const theme of report.themes){
  if(theme.valid<theme.configured)affectedThemes.push(theme.name);
  for(const s of theme.stocks)if(s.role!=='pending'&&s.verifiedMember!==false)stocks.set(s.symbol,s);
 }
 const tracked=[...stocks.values()];
 const missingHistory=tracked.filter(s=>s.relative3===null||s.relative5===null);
 if(missingHistory.length)lines.push(names(missingHistory.map(s=>s.name),'只')+'的历史比较待核验。'
  +(affectedThemes.length?names(affectedThemes,'个主题')+'的组合强弱暂缓比较。':''));
 const missingPrice=tracked.filter(s=>!s.fresh);
 if(missingPrice.length)lines.push(names(missingPrice.map(s=>s.name),'只')+'的'+(report.mode?.basisMode==='after_close'?'收盘价':'最新报价')+'待核验。');
 const unaligned=tracked.filter(s=>s.fresh&&report.mode?.basisMode==='intraday'&&s.intradayRelative===null);
 if(unaligned.length)lines.push(names(unaligned.map(s=>s.name),'只')+'的盘中涨跌与沪深300尚无法对齐。');
 return lines.join('\n');
}
