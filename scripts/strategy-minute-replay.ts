// --probe reads only public market data, without opening the owner's database.
const args=process.argv.slice(2);
if(args[0]==='--probe'&&args.length===2){
 const {historicalMinutes}=await import('../server/personal-watch/feed');
 const stocks=[{symbol:'sh600000',name:'浦发银行'},{symbol:'sz000001',name:'平安银行'},{symbol:'sh600036',name:'招商银行'}];
 for(const stock of stocks){
  try{
   const s=await historicalMinutes(stock,args[1]);
   console.log(stock.symbol,s.date,s.bars.length+' 根一分钟线，前收参考价 '+s.prev);
  }catch(e){console.log(stock.symbol,e instanceof Error?e.message:'本日不可用');}
 }
}else if(args[0]?.startsWith('V-')&&args.length===2){
 const {runVersionReplay}=await import('../server/personal-watch/replay');
 const s=await runVersionReplay(args[0],args[1]);console.log(JSON.stringify(s,null,2));
}else{
 console.error('公开数据核验：npx tsx scripts/strategy-minute-replay.ts --probe YYYY-MM-DD\n已启用版本回放：npx tsx scripts/strategy-minute-replay.ts V-版本编号 YYYY-MM-DD');process.exitCode=1;
}
export {};
