// Synthetic quote rows and issuers. No external calls or personal observations.
import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyRotationIdentities} from '../server/personal-watch/rotation-feed';
import {parseOpeningFrame} from '../server/personal-watch/opening-feed';

const stocks = ['sh600001', 'sh600002', 'sz000003', 'sz000004'].map((symbol,i) => ({symbol, name: 'TEST' + i}));
const indices = [{symbol:'sh000001', name:'上证指数'}, {symbol:'sh000300', name:'沪深300'}];
const instruments = [...stocks, ...indices];
const encodedIndexNames: Record<string,string> = {sh000001:'c9cfd6a4d6b8cafd', sh000300:'bba6c9ee333030'};

function quotes(symbol: string, mismatch?: string) {
  const fields = Array<string>(50).fill('');
  Object.assign(fields, {2:symbol.slice(2), 3:'100', 4:'100', 5:'99', 30:'20201120093600', 32:'0', 33:'101', 34:'99'});
  const name = mismatch === symbol ? Buffer.from('OTHER') : encodedIndexNames[symbol]
    ? Buffer.from(encodedIndexNames[symbol],'hex') : Buffer.from(stocks.find(s => s.symbol === symbol)!.name);
  return Buffer.concat([Buffer.from('v_' + symbol + '="~'), name, Buffer.from('~'+fields.slice(2).join('~')+'";\n')]);
}
function mock(mismatch?: string): typeof fetch {
  return async (url, init) => {
    if (String(url).startsWith('https://www.cninfo.com.cn/')) {
      const code = (init?.body as URLSearchParams).get('keyWord');
      const name = stocks.find(s => s.symbol.slice(2) === code)?.name;
      return Response.json([{code, zwjc:mismatch === 'issuer' ? 'OTHER' : name, category:'A股', delisted:'false'}]);
    }
    assert.ok(String(url).startsWith('https://qt.gtimg.cn/q='));
    return new Response(Buffer.concat(String(url).split('=')[1].split(',').map(s => quotes(s, mismatch))));
  };
}
test('rotation requires matching issuer and quote identities for every instrument before activation', async () => {
  const signal = new AbortController().signal;
  await verifyRotationIdentities(stocks, indices, signal, mock());
  await verifyRotationIdentities(stocks, [indices[0], indices[0]], signal, mock());
  await assert.rejects(verifyRotationIdentities(stocks, indices, signal, mock('issuer')), /公开发行人名录/);
  for (const security of instruments) {
    await assert.rejects(verifyRotationIdentities(stocks, indices, signal, mock(security.symbol)), /腾讯报价身份/);
  }
  const offline = async () => { throw Error('invalid configuration contacted a source'); };
  await assert.rejects(verifyRotationIdentities([stocks[0], ...stocks.slice(0,3)], indices, signal, offline), /不同股票/);
  await assert.rejects(verifyRotationIdentities(stocks, [indices[0], {...indices[1], name: 'BAD'}], signal, offline), /基准指数/);
});
test('an index without its dated 09:30 baseline or an intervening minute cannot validate a window', () => {
  const s = indices[0], day='2020-11-20', at=new Date(day+'T09:36:00+08:00');
  const fields=Array<string>(50).fill('');
  Object.assign(fields,{1:s.name,2:s.symbol.slice(2),3:'100',4:'100',5:'99',30:'20201120093600',32:'0',33:'101',34:'99'});
  const rows=['0930 99 10 1000', '0931 100 12 1200', '0932 100 20 2000'];
  const read=(lines:string[],date=day) => parseOpeningFrame({code:0,data:{[s.symbol]:{data:{date:'20201120',data:lines},qt:{[s.symbol]:fields}}}},s,date,572,at);
  assert.deepEqual(read(rows).bars.map(b=>b.lots),[2,8]);
  assert.throws(()=>read(rows.slice(1)),/缺口/);
  assert.throws(()=>read([rows[0],rows[2]]),/缺口/);
  assert.throws(()=>read(rows,'2020-11-23'),/日期/);
});
