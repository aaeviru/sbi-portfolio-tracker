const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const request = require('./helpers/request-app');
const { formToken, login, postForm } = require('./helpers/forms');
const folder = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sbi-query-'));
const file = path.join(folder, 'test.sqlite');
Object.assign(process.env, {
  SBI_PORTFOLIO_DB_PATH: file, SBI_AUTH_PASSWORD: crypto.randomUUID(), SBI_JWT_SECRET: crypto.randomUUID(),
  SBI_CALENDAR_MODE: 'local', SBI_LOCAL_ONLY: 'true'
});
const { app } = require('../app');
const seed = require('./helpers/portfolio-fixture');

async function main() {
  await seed();
  const route = '/api/v1/';
  const cookie = (await login(app, process.env.SBI_AUTH_PASSWORD)).headers['set-cookie'][0].split(';')[0];
  const settings = () => request(app, '/settings', { headers: { Cookie: cookie } });
  const csrf = formToken(await settings());
  const manage = (action, _csrf = csrf) => postForm(app, '/settings', cookie, { _csrf, action, name: 'SBI_READ_TOKEN' });
  const create = async () => {
    const result = await manage('save');
    assert.equal(result.status, 200);
    return result.body.match(/readonly autocomplete="off" value="([^"]+)"/)[1];
  };
  assert.equal((await manage('save', 'wrong')).status, 403);
  assert.equal((await request(app, route + 'holdings', { headers: { Cookie: cookie } })).status, 401);
  const token = await create();
  const call = (url, method = 'GET', value = token) =>
    request(app, route + url, { method, headers: { Authorization: 'Bearer ' + value } });
  const get = async url => {
    const response = await call(url);
    assert.equal(response.status, 200, response.body);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert(!response.body.includes('hidden'));
    return JSON.parse(response.body);
  };
  assert(!(await settings()).body.includes(token));
  const before = fs.readFileSync(file);
  assert(!before.includes(token));
  assert.equal((await call('holdings', 'GET', 'a'.repeat(43))).status, 401);
  assert.equal((await call('holdings', 'POST')).status, 405);
  assert.equal((await call('settings')).status, 404);
  for (const query of ['price-history', 'transactions?from=2024-02-30', 'transactions?limit=-1',
    'holdings?groupBy=source', 'transactions?from=2024-01-01&to=2023-01-01', 'holdings?instrumentId=x&instrumentId=y']) {
    assert.equal((await call(query)).status, 400, query);
  }

  const holdings = await get('holdings');
  assert.equal(holdings.pricedValueJpy, 14400);
  assert.equal(holdings.rows.find(row => row.instrumentId === 'FUND:毎月').marketValueJpy, 12000);
  assert(!holdings.rows.some(row => row.instrumentId === '4567.T'));
  assert.deepEqual((await get('transactions?instrumentId=4567.T')).rows.map(row => row.side), ['BUY', 'SELL']);
  assert.equal(holdings.unpricedCount, 1);
  assert.equal(holdings.rows.find(row => row.instrumentId === 'EX').marketValueJpy, null);
  const stock = holdings.rows.find(row => row.instrumentId === '1234.T');
  assert.equal(stock.quantity, 30);
  assert.equal((await get('holdings?groupBy=account&instrumentId=1234.T')).rows.length, 2);
  assert.equal((await get('holdings?accountCategory=NISA')).rows[0].quantity, 20);
  assert.equal((await get('transactions?instrumentId=' + encodeURIComponent('FUND:毎月'))).total, 1);
  const trades = await get('transactions?instrumentId=' + stock.instrumentId + '&from=2024-09-02&to=2024-12-02&limit=1');
  assert.equal(trades.total, 2);
  assert.equal(trades.rows[0].date, '2024-09-02');
  assert.equal(trades.rows[0].quantity, 10);
  assert.equal(trades.nextOffset, 1);
  assert.equal((await get('transactions?instrumentId=1234.T&offset=1')).rows[0].date, '2024-12-02');
  assert.equal((await get('transactions?accountCategory=NISA')).rows[1].distributionAmountJpy, 50);
  assert.equal((await get('transactions?instrumentId=USD%2FJPY')).rows[0].totalPl, 500);
  const url = 'price-history?instrumentId=1234.T&to=2024-07-31&from=';
  const full = await get(url + '2024-06-01&indicators=macd');
  const short = await get(url + '2024-07-30&indicators=macd');
  assert.equal(full.total, 60);
  assert.equal(full.rows[0].macd, null);
  assert.equal(full.rows[0].close, 50);
  assert.equal(short.calculationStart, '2024-06-01');
  assert.deepEqual(short.rows, full.rows.slice(-1));
  assert.deepEqual(short.rows[0].macd, { line: 7, signal: 7, histogram: 0 });
  assert.equal(short.rows[0].volume, 150);
  assert.equal(short.rows[0].source, 'JQUANTS');
  assert.deepEqual(short.missingDates, ['2024-07-31']);
  assert.equal((await get('price-history?instrumentId=1234.T&from=2000-01-01&to=2024-07-31')).missingDates, null);
  assert.equal((await get(url + '2024-07-30')).rows[0].macd, undefined);
  assert.equal((await get(url + '2024-07-30&indicators=all')).rows[0].indicators.sma20, 99.5);
  assert.deepEqual(fs.readFileSync(file), before);
  const replacement = await create();
  assert.equal((await call('holdings')).status, 401);
  assert.equal((await call('holdings', 'GET', replacement)).status, 200);
  assert.equal((await manage('reset')).status, 303);
  assert.equal((await call('holdings', 'GET', replacement)).status, 401);
  console.log('Portfolio API tests passed');
}

main().finally(() => fs.rmSync(folder, { recursive: true, force: true }));
