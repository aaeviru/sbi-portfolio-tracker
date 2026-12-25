const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createSync } = require('../lib/calendarSync');
const { parse } = require('../lib/calendarSources');
const calendars = require('../lib/marketCalendars');
const { getLatestCompletedMarketDate } = require('../lib/dateDomains');

function table(rows) {
  return '<table>' + rows.map(row => '<tr>' + row.map(cell => '<td>' + cell + '</td>').join('') + '</tr>').join('') + '</table>';
}

const jpDates = '01-01 01-02 01-03 01-12 02-11 02-23 03-20 04-29 05-03 05-04 05-05 05-06 07-20 08-11 09-21 09-22 09-23 10-12 11-03 11-23 12-31'.split(' ');
const usDates = '01-01 01-19 02-16 04-03 05-25 06-19 07-03 09-07 11-26 12-25'.split(' ');
const day = suffix => new Date('2026-' + suffix + 'T12:00Z');
const en = (date, options) => day(date).toLocaleDateString('en-US', { timeZone:'UTC', month:'long', day:'numeric', ...options });
const jpx = table([['日付', '名称'], ...jpDates.map(d => [
  '2026/' + d.replace('-', '/') + '（' + '日月火水木金土'[day(d).getUTCDay()] + '）', '休日'
])]).replace('12/31（木）</td>', '12/31（木）</td">');
const nyse = table([['Holiday 1','2026'], ...usDates.map(d => ['Holiday', en(d, { weekday:'long' })])]) +
  'Each market will close early at 1:00 p.m. (1:15 p.m. for eligible options) on Friday, November 27, 2026. ' +
  'Each market will close early at 1:00 p.m. on Thursday, December 24, 2026.';
const nasdaq = table([['Holiday','Date','Market Status'], ...usDates.map(d => ['Holiday', en(d, { year:'numeric' }), 'Closed']),
  ['Early Close','November 27, 2026','1:00 p.m. ET'], ['Early Close','December 24, 2026','1:00 p.m.']]);
const pages = { JPX: jpx, NYSE: nyse, Nasdaq: nasdaq };

function verifyCoverageSwitch() {
  const coverage = require('../lib/historyCoverage');
  const asset = { assetType: 'US_STOCK', symbol: 'DEMO' };
  const source = 'YAHOO_CHART';
  const startDate = '2027-12-30', endDate = '2028-01-03';
  const range = { source, startDate, endDate };
  const pending = intervals => coverage.buildPendingWindows({ asset, sourceRanges: [range], intervals })
    .flatMap(window => window.expectedDates);
  const legacy = [{ ...range, status: 'COMPLETE' }];
  const dates = () => calendars.getExpectedDates(asset, source, startDate, endDate);
  assert.deepEqual(dates(), [startDate, endDate]);
  calendars.setSessionResolver((id, date) => date === '2027-12-31' ? 'Regular' : null);
  assert.deepEqual(pending(legacy), ['2027-12-31']);
  const complete = coverage.makeIntervalsForDates(asset, source, asset.symbol, dates());
  assert.deepEqual(pending(coverage.normalizeIntervals(asset, source, complete)), []);
  calendars.setSessionResolver((id, date) => date === '2027-12-30' ? 'Closed' : null);
  const skipped = coverage.makeIntervalsForDates(asset, source, asset.symbol, ['2027-12-29', endDate]);
  calendars.setSessionResolver(() => null);
  assert.deepEqual(pending(skipped), [startDate]);
}

async function main() {
  verifyCoverageSwitch();
  assert.equal(parse('JPX', jpx).days['2026-12-31'], 'Closed');
  assert.throws(() => parse('Nasdaq', nasdaq.replace('Market Status', 'New format')));
  assert.throws(() => parse('NYSE', nyse.split('</table>')[0] + '</table>'));
  assert.throws(() => parse('NYSE', nyse.split('Each market will close early at 1:00 p.m. on Thursday')[0]));
  assert.throws(() => parse('JPX', jpx.replace('2026/01/01', '2026/02/31')));
  let mode = 'local';
  const dayMs = 86400000;
  let now = Date.parse('2026-12-18T00:00Z');
  let requests = 0, cache;
  const fake = { ...pages };
  const options = {
    mode: () => mode, now: () => now, read: async () => cache,
    write: async data => { cache = structuredClone(data); },
    fetchPage: async name => {
      requests++;
      if (!fake[name]) throw Error('offline');
      return fake[name];
    }
  };
  const service = createSync(options);
  calendars.setSessionResolver(service.resolve);
  const us = { assetType: 'US_STOCK' };
  const cutoff = () => getLatestCompletedMarketDate(us, '2026-12-24T18:00Z');
  await service.refresh(true);
  assert.equal(requests, 0);
  mode = 'compare';
  const interrupted = createSync({ ...options, fetchPage: async name => {
    await new Promise(resolve => setImmediate(resolve));
    return pages[name];
  } });
  await interrupted.initialize();
  const job = interrupted.refresh();
  await new Promise(resolve => setImmediate(resolve));
  interrupted.cancel();
  await job;
  assert.equal(cache, undefined);
  await Promise.all([service.refresh(), service.refresh(true)]);
  await service.refresh();
  assert.equal(requests, 3);
  assert.equal(cutoff(), '2026-12-23');
  assert.equal(service.status(calendars).sources[1].differences.length, 2);
  mode = 'official';
  assert.equal(cutoff(), '2026-12-24');
  assert.equal(getLatestCompletedMarketDate(us, '2026-12-24T17:59Z'), '2026-12-23');
  assert.equal(service.resolve('US_EQUITY','2027-01-04'), null);
  const partial = createSync({ ...options, read: async () => ({ NYSE: cache.NYSE }) });
  await partial.initialize();
  assert.equal(partial.resolve('US_EQUITY', '2026-12-24'), null);
  assert.equal(service.resolve('US_EQUITY','2026-12-26'), null);
  assert.equal(calendars.sessionOverride({assetType:'GOLD'}, '2026-12-24'), null);
  assert.equal(calendars.sessionOverride({assetType:'FX'}, '2026-12-24'), null);
  assert.equal(calendars.sessionOverride({assetType:'FUND'}, '2026-12-24'), null);
  now += 7 * dayMs;
  fake.Nasdaq = null;
  fake.JPX = '<table></table>';
  await service.refresh();
  assert.equal(requests, 6);
  assert.equal(cache.NYSE.successes, 2);
  assert.equal(cache.Nasdaq.failures, 1);
  assert.equal(cache.JPX.days['2026-12-31'], 'Closed');
  assert.equal(cutoff(), '2026-12-24');
  now += dayMs;
  await service.refresh();
  assert.equal(requests, 8);
  assert.equal(cache.Nasdaq.failures, 2);
  now += 6 * dayMs;
  assert.equal(cutoff(), '2026-12-23');
  assert.equal(service.status(calendars).us.length, 0);
  now = Date.parse('2026-12-31T12:00Z');
  fake.Nasdaq = nasdaq.replace('Early Close</td><td>December 24, 2026</td><td>1:00 p.m.', 'Holiday</td><td>December 24, 2026</td><td>Closed');
  fake.JPX = jpx.replace('</table>', '<tr><td>2026/12/28（月）</td><td>休日</td></tr></table>');
  await service.refresh(true);
  assert.equal(service.status(calendars).conflicts[0].date, '2026-12-24');
  assert.equal(service.resolve('US_EQUITY','2026-12-24'), null);
  assert.equal(calendars.isExpectedSession({assetType:'STOCK'}, '', '2026-12-28'), false);
  assert.equal(calendars.isExpectedSession({assetType:'FUND'}, '', '2026-12-28'), true);
  assert.equal(cache.JPX.failures, 0);
  assert.equal(cache.JPX.successes, 1);
  mode = 'local';
  assert.equal(calendars.isExpectedSession({assetType:'STOCK'}, '', '2026-12-28'), true);
  mode = 'official';
  now += dayMs;
  await service.refresh(true);
  assert.equal(cache.JPX.error, 'Coverage missing');
  assert.equal(cache.JPX.years[0], '2026');
}

async function integration(dir) {
  const password = randomUUID();
  Object.assign(process.env, { SBI_PORTFOLIO_DB_PATH: path.join(dir, 'test.sqlite'),
    SBI_CALENDAR_MODE: 'compare', SBI_AUTH_PASSWORD: password, SBI_JWT_SECRET: randomUUID() });
  const request = require('./helpers/request-app');
  const { login, postForm, formToken } = require('./helpers/forms');
  const { app } = require('../app');
  const settings = require('../lib/settings');
  assert.equal((await request(app, '/calendar')).status, 302);
  const cookie = (await login(app, password)).headers['set-cookie'][0].split(';')[0];
  const get = () => request(app, '/calendar', { headers: { Cookie: cookie } });
  const token = formToken(await get());
  const set = (value, action='save') => postForm(app, '/settings', cookie, {
    _csrf:token, name:'SBI_CALENDAR_MODE', action, value
  });
  const refresh = _csrf => postForm(app, '/calendar/refresh', cookie, { _csrf });
  assert.equal((await refresh('bad')).status, 403);
  assert.equal((await set('bad')).status, 400);
  assert.equal((await set('local')).status, 303);
  assert.equal((await refresh(token)).status, 409);
  assert.doesNotMatch((await get()).body, /Refresh calendars/);
  assert.equal((await set('official')).status, 303);
  assert.match((await get()).body, /Local fallback/);
  const originalFetch = global.fetch;
  const originalNow = Date.now;
  const { urls } = require('../lib/calendarSources');
  global.fetch = async url => new Response(pages[Object.keys(urls).find(k => urls[k] === url)]);
  try {
    const service = require('../lib/trackerCalendar');
    // Use a fixed schedule year regardless of when the test runs.
    Date.now = () => Date.parse('2026-06-10T00:00Z');
    await service.refresh(true);
    delete require.cache[require.resolve('../lib/trackerCalendar')];
    const restored = require('../lib/trackerCalendar');
    await restored.initialize();
    assert.equal(restored.resolve('US_EQUITY', '2026-12-24'), '13:00');
  } finally {
    global.fetch = originalFetch;
    Date.now = originalNow;
  }
  assert.match((await get()).body, /2026-12-24/);
  assert.equal((await set('', 'reset')).status, 303);
  assert.equal(settings.get('SBI_CALENDAR_MODE'), 'compare');
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-calendar-'));
main().then(() => integration(dir)).then(() => console.log('Calendar sync tests passed'))
  .catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(dir, { recursive:true, force:true }));
