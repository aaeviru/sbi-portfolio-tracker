const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const request = require('./helpers/request-app');
const { login, formToken, postForm } = require('./helpers/forms');

const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tracker-ui-'));
process.env.SBI_PORTFOLIO_DB_PATH = path.join(dir, 'test.sqlite');
process.env.SBI_LOCAL_ONLY = 'true';
process.env.SBI_AUTH_PASSWORD = randomUUID();
process.env.SBI_CALENDAR_MODE = 'local';
const { withDb } = require('../lib/db');
const { app } = require('../app');
const display = require('../lib/display');

const symbol = 'FUND:海外 A&B + growth';
const fund = {
  source: 'SBI', symbol, assetType: 'FUND', assetName: '海外 A&B + growth',
  side: 'BUY', price: 15321, priceUnit: 'PER_10000_UNITS', quantity: 10000,
  currency: 'JPY', settlementCurrency: 'JPY', settlementAmount: 15321
};

async function seed() {
  const { db, close } = await new Promise((resolve, reject) => withDb((err, db, close) =>
    err ? reject(err) : resolve({ db, close })));
  try {
    const rows = Array.from({ length: 31 }, (_, i) => ({
      ...fund, sourceHash: 'fund-' + i, tradeDateTime: '2026/1/' + (i + 1) + 'T09:00:00'
    }));
    rows.push({
      ...fund, sourceHash: 'other', symbol: 'MSFT', code: 'MSFT', assetType: 'US_STOCK',
      assetName: 'Microsoft', tradeDateTime: '2026-01-21T09:00:00', quantity: 1,
      price: 408.1, currency: 'USD', settlementAmount: 61215, priceUnit: 'PER_SHARE'
    });
    await db.saveImport('domestic', rows);
  } finally {
    close();
  }
}

async function verify() {
  assert.equal(display.money(null), '—');
  assert.equal(display.money(0), '¥0');
  assert.equal(display.money(-105, 'JPY', true), '−¥105');
  assert.equal(display.money(0.0012, 'USD', false, true), '$0.0012');
  assert.equal(display.percentage(null), '—');
  assert.equal(display.percentage(0), '0.0%');

  const session = await login(app, process.env.SBI_AUTH_PASSWORD);
  const cookie = session.headers['set-cookie'][0].split(';')[0];
  const get = url => request(app, url, { headers: { Cookie: cookie } });
  const empty = await get('/summary');
  assert.match(empty.body, /to see your holdings/);
  const refresh = await postForm(app, '/prices/refresh', cookie, {
    _csrf: formToken(empty), returnTo: 'summary'
  });
  assert.equal(refresh.status, 303);
  assert.equal(refresh.headers.location, '/summary');
  for (let i = 0; i < 100; i++) {
    const status = JSON.parse((await get('/prices/status')).body);
    if (status.status === 'COMPLETED') break;
    assert.equal(status.status, 'RUNNING');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(JSON.parse((await get('/prices/status')).body).status, 'COMPLETED');

  await seed();
  const summary = await get('/summary');
  assert.equal(summary.status, 200);
  const query = '?symbol=' + encodeURIComponent(symbol);
  assert(summary.body.includes('href="/transactions' + query + '"'));
  assert(summary.body.includes('href="/trade-chart' + query + '"'));
  assert.match(summary.body, /Priced 0\/2/);
  assert.match(summary.body, /action="\/assets\/mapping"/);
  assert.match(summary.body, /aria-current="page">Summary/);
  formToken(summary);

  const transactions = await get('/transactions' + query);
  assert.match(transactions.body, /Showing 1-30 of 31/);
  assert.match(transactions.body, /2026-01-31/);
  assert.doesNotMatch(transactions.body, /Microsoft|09:00:00/);
  const next = transactions.body.match(/href="([^"]+)">Next<\/a>/)[1].replaceAll('&amp;', '&');
  assert.equal(new URL(next, 'https://tracker.test').searchParams.get('symbol'), symbol);
  const last = await get(next);
  assert.match(last.body, /Showing 31-31 of 31/);
  assert.match(last.body, /2026-01-01/);
  const redirect = await get('/transactions' + query + '&page=12');
  assert.equal(redirect.headers.location, next);
  assert.match((await get('/transactions?symbol=unknown')).body, /No transactions found/);
  const stock = await get('/transactions?symbol=MSFT');
  assert.match(stock.body, /¥61,215/);
  assert.match(stock.body, /\$408\.1/);
  assert.match((await get('/transactions')).body, /Showing 1-30 of 32/);
  assert.equal((await get('/trade-chart' + query)).status, 200);
  console.log('Portfolio UI tests passed');
}

verify().catch(err => {
  console.error(err.stack);
  process.exitCode = 1;
}).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
