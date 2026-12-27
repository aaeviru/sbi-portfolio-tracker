const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const request = require('./helpers/request-app');
const { login } = require('./helpers/forms');

const folder = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sbi-parity-'));
Object.assign(process.env, {
  SBI_PORTFOLIO_DB_PATH: path.join(folder, 'test.sqlite'), SBI_AUTH_PASSWORD: randomUUID(),
  SBI_JWT_SECRET: randomUUID(), SBI_LOCAL_ONLY: 'true', SBI_CALENDAR_MODE: 'local'
});
const seed = require('./helpers/portfolio-fixture');
const { withDb } = require('../lib/db');
const settings = require('../lib/settings');
const { app } = require('../app');

async function updateFixture(update) {
  const { db, close } = await new Promise((resolve, reject) => withDb((err, db, close) =>
    err ? reject(err) : resolve({ db, close })));
  try {
    await update(db);
  } finally {
    close();
  }
}

async function addManualGoldAndPrices(db) {
  const save = (name, key, row) => {
    const table = db.collection(name);
    return promisify(table.updateOne.bind(table))(key, { $set: { ...key, ...row } }, { upsert: true });
  };
  await save('goldHoldings', { _id: 'gold' }, { grams: 12, buyAmount: 120000, importedAt: '2024-02-01' });
  await save('assets', { symbol: 'GOLD_JPY' }, { assetType: 'GOLD', latestPrice: 11000, latestPriceDate: '2024-12-05' });
  await save('priceHistory', { symbol: '1234.T', priceDate: '2024-12-04', source: 'JQUANTS' }, { close: 75 });
}

function addGoldTrades(db) {
  return db.saveImport('gold', [6, 4].map((quantity, i) => ({
    source: 'SBI_GOLD', sourceHash: 'gold-' + i, symbol: 'GOLD_JPY', assetType: 'GOLD', assetName: 'Gold',
    side: 'BUY', quantity, settlementAmount: quantity * 10000, settlementCurrency: 'JPY',
    tradeDateTime: '2024-02-0' + (i + 1) + 'T09:00:00'
  })));
}

async function summary(cookie) {
  const render = app.render;
  let model;
  app.render = function (view, options, done) {
    if (view === 'summary.ejs') model = options;
    return render.call(this, view, options, done);
  };
  try {
    const response = await request(app, '/summary', { headers: { Cookie: cookie } });
    assert.equal(response.status, 200, response.body);
    return model;
  } finally {
    app.render = render;
  }
}

async function main() {
  await seed();
  await settings.initialize();
  const token = await settings.save('SBI_READ_TOKEN', 'save', null, null, settings.revision());
  const cookie = (await login(app, process.env.SBI_AUTH_PASSWORD)).headers['set-cookie'][0].split(';')[0];
  const holdings = async (query = '') => {
    const response = await request(app, '/api/v1/holdings' + query, { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(response.status, 200, response.body);
    return JSON.parse(response.body);
  };

  for (const [update, grams] of [[addManualGoldAndPrices, 12], [addGoldTrades, 10]]) {
    await updateFixture(update);
    const page = await summary(cookie);
    const api = await holdings();
    for (const [symbol, quantity, value] of [
      ['GOLD_JPY', grams, grams * 11000], ['1234.T', 30, 2400], ['FUND:毎月', 10000, 12000]
    ]) {
      const web = page.listitem.find(row => row.symbol === symbol);
      const holding = api.rows.find(row => row.instrumentId === symbol);
      assert.deepEqual([web.netQty, web.marketValue], [quantity, value], symbol);
      assert.deepEqual([holding.quantity, holding.marketValueJpy], [quantity, value], symbol);
    }
    assert.equal(page.totals.marketValue, api.pricedValueJpy);
    assert.equal(page.fxSummary.totals.totalPl, 500);
    const stock = page.listitem.find(row => row.symbol === '1234.T');
    assert.equal(stock.dayPl, (80 - 75) * 30);
    const usd = page.listitem.find(row => row.symbol === 'EX');
    assert.equal(usd.incompletePosition, true);
    assert.deepEqual([usd.netQty, usd.marketValue], [0, 0]);
    const missing = api.rows.find(row => row.instrumentId === 'EX');
    assert.deepEqual([missing.quantity, missing.marketValueJpy, api.unpricedCount], [null, null, 1]);
  }

  const accounts = await holdings('?instrumentId=1234.T&groupBy=account');
  assert.deepEqual(Object.fromEntries(accounts.rows.map(row =>
    [row.accountCategory, [row.quantity, row.marketValueJpy]])), { NISA: [20, 1600], '特定': [10, 800] });
  console.log('Summary and holdings API parity tests passed');
}

main().finally(() => fs.rmSync(folder, { recursive: true, force: true }));
