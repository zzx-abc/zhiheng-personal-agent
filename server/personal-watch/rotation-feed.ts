import {issuerByCode} from '../disclosure-follow/source';
import {fetchMarketData, indexNames} from '../market-data';
import {openingSymbol, type OpeningStock} from './opening-rules';

// Activation verifies the configured roles. The worker reads dated minute bars with openingFrame.
export async function verifyRotationIdentities(
  stocks: OpeningStock[],
  benchmarks: OpeningStock[],
  signal = AbortSignal.timeout(12000),
  transport: typeof fetch = fetch,
): Promise<void> {
  if (stocks.length !== 4 || benchmarks.length !== 2 ||
      new Set(stocks.map(s => s.symbol)).size !== 4 ||
      stocks.some(s => !openingSymbol.safeParse(s.symbol).success) ||
      benchmarks.some(s => !Object.hasOwn(indexNames, s.symbol) || indexNames[s.symbol] !== s.name)) {
    throw Error('分化观察需要四只不同股票，每个方向都需核对基准指数的名称和代码。');
  }
  const issuerChecks = stocks.map(async stock => {
    const issuer = await issuerByCode(stock.symbol, signal, transport);
    if (issuer?.symbol !== stock.symbol || issuer.name !== stock.name) {
      throw Error(stock.name + ' 与公开发行人名录不符，请核对名称和代码。');
    }
  });
  const quoteChecks = benchmarks.map(async (benchmark, i) => {
    const group = [...stocks.slice(i * 2, i * 2 + 2), benchmark];
    const instruments = group.map(s => ({
      ...s, role: s.symbol === benchmark.symbol ? 'benchmark' as const : 'subject' as const,
    }));
    const result = await fetchMarketData({instruments, observation: 'quote', sessions: 5}, signal, transport);
    for (const security of group) {
      const quote = result.data.instruments.find(x => x.symbol === security.symbol)?.quote;
      if (quote?.name !== security.name || quote.kind !== (security === benchmark ? 'index' : 'stock')) {
        throw Error(security.name + ' 的腾讯报价身份无法核实。');
      }
    }
  });
  await Promise.all([...issuerChecks, ...quoteChecks]);
}
