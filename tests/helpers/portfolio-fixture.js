const { promisify } = require('node:util');
const { withDb } = require('../../lib/db');

async function seed() {
  const { db, close } = await new Promise((resolve, reject) => withDb((err, db, close) =>
    err ? reject(err) : resolve({ db, close })));
  const save = (name, key, row) => {
    const table = db.collection(name);
    return promisify(table.updateOne.bind(table))(key, { $set: row }, { upsert: true });
  };
  const symbol = '1234.T';
  const stock = { symbol, code: '1234', assetName: 'Example', assetType: 'STOCK', account: 'NISA' };
  const purchase = { side: 'BUY', quantity: 10, price: 100, unitPrice: 100, settlementAmount: 1000, settlementCurrency: 'JPY' };
  try {
    const records = [
      { ...stock, ...purchase, tradeDate: '2024-9-2' },
      { ...stock, ...purchase, tradeDate: '2024-12-02', account: '特定' },
      { ...stock, tradeDate: '2024-12-09', side: 'DIVIDEND', distributionAmountJpy: 50 },
      { ...purchase, assetType: 'FUND', symbol: 'FUND:毎月', assetName: '毎月', quantity: 10000, tradeDate: '2024-01-01' },
      { ...purchase, assetType: 'US_STOCK', symbol: 'EX', code: 'EX', tradeDate: '2024-06-03', settlementCurrency: 'USD' }
    ];
    const closed = { ...purchase, assetType: 'STOCK', code: '4567', symbol: '4567.T', assetName: 'Closed' };
    records.push({ ...closed, tradeDate: '2024-9-1' }, { ...closed, tradeDate: '2024-12-01', side: 'SELL' });
    await db.saveImport('domestic', records.map((tx, i) => ({
      ...tx, source: 'SBI', sourceHash: 'hidden-' + i, raw: { note: 'hidden' },
      tradeDateTime: tx.tradeDate + 'T09:00:00'
    })));
    await db.saveImport('fx', [{ source: 'SBI_FX', sourceHash: 'hidden', orderId: 'hidden', positionId: 'hidden',
      pair: 'USD/JPY', action: '決済売', quantity: 100, totalPl: 500, tradeDateTime: '2024-11-20 12:00:00' }]);
    await save('stockSplits', { id: 'split' }, {
      id: 'split', symbol, exDate: '2024-11-01', ratio: 2, status: 'CONFIRMED'
    });
    await save('assets', { symbol }, { ...stock, latestPrice: 80, latestPriceDate: '2024-12-05' });
    await save('assets', { symbol: 'FUND:毎月' }, {
      symbol: 'FUND:毎月', assetType: 'FUND', latestPrice: 1.2, latestPriceDate: '2024-12-05'
    });
    await save('assets', { symbol: 'EX' }, { symbol: 'EX', assetType: 'US_STOCK', latestPrice: 50 });
    for (let i = 0; i < 60; i++) {
      const priceDate = new Date(Date.UTC(2024, 5, 1 + i)).toISOString().slice(0, 10);
      const key = { symbol, priceDate: i === 59 ? '2024-7-30' : priceDate, source: 'JQUANTS' };
      await save('priceHistory', key, { ...key, assetType: 'STOCK', currency: 'JPY', close: 100 + 2 * i, volume: 150 });
    }
    const snapshot = { symbol, priceDate: '2024-07-31', source: 'YAHOO_CHART_SNAPSHOT' };
    const sameDay = { ...snapshot, priceDate: '2024-07-30' };
    await save('priceHistory', sameDay, { ...sameDay, close: 990, sessionStatus: 'SNAPSHOT' });
    await save('priceHistory', snapshot, { ...snapshot, close: 1000, sessionStatus: 'SNAPSHOT' });
  } finally { close(); }
}

module.exports = seed;
