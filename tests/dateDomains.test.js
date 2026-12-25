var assert = require('assert');
var dates = require('../lib/dateDomains');

assert.strictEqual(dates.getReportDate(new Date('2026-08-03T15:30:00.000Z')), '2026-08-04');
assert.strictEqual(dates.getReportDate(new Date('2026-08-04T00:30:00.000Z')), '2026-08-04');

var jpStock = { assetType: 'STOCK' };
assert.strictEqual(dates.getLatestCompletedMarketDate(jpStock, new Date('2026-08-04T05:59:00.000Z')), '2026-08-03');
assert.strictEqual(dates.getLatestCompletedMarketDate(jpStock, new Date('2026-08-04T06:30:00.000Z')), '2026-08-04');
assert.strictEqual(dates.getLatestCompletedMarketDate(jpStock, new Date('2026-08-03T02:00:00.000Z')), '2026-07-31');

var usStock = { assetType: 'US_STOCK' };
assert.strictEqual(dates.getLatestCompletedMarketDate(usStock, new Date('2026-07-15T19:59:00.000Z')), '2026-07-14');
assert.strictEqual(dates.getLatestCompletedMarketDate(usStock, new Date('2026-07-15T20:01:00.000Z')), '2026-07-15');
assert.strictEqual(dates.getLatestCompletedMarketDate(usStock, new Date('2026-01-15T20:59:00.000Z')), '2026-01-14');
assert.strictEqual(dates.getLatestCompletedMarketDate(usStock, new Date('2026-01-15T21:01:00.000Z')), '2026-01-15');

var yahooMeta = {
  exchangeTimezoneName: 'America/New_York',
  currentTradingPeriod: { regular: { end: Date.parse('2026-07-15T20:00:00.000Z') / 1000 } }
};
assert.strictEqual(dates.getLatestCompletedMarketDate(usStock, new Date('2026-07-15T19:59:00.000Z'), yahooMeta), '2026-07-14');
assert.strictEqual(dates.getLatestCompletedMarketDate(usStock, new Date('2026-07-15T20:01:00.000Z'), yahooMeta), '2026-07-15');

assert.strictEqual(dates.getProviderDate(Date.parse('2026-07-16T00:30:00.000Z') / 1000, 'America/New_York'), '2026-07-15');
assert.strictEqual(dates.getProviderDate(Date.parse('2026-07-15T15:30:00.000Z') / 1000, 'Asia/Tokyo'), '2026-07-16');
assert.strictEqual(dates.getAssetTimeZone({ assetType: 'US_STOCK' }, { exchangeTimezoneName: 'Not/A_Timezone' }), 'America/New_York');
assert.strictEqual(dates.getLatestCompletedMarketDate({ assetType: 'FUND' }, new Date('2026-08-03T15:30:00.000Z')), '2026-08-04');
assert.strictEqual(dates.getLatestCompletedMarketDate({ assetType: 'FUND', latestPriceDate: '2026-08-01' }, new Date('2026-08-03T15:30:00.000Z')), '2026-08-01');

// Same calendar as history coverage, including holidays adjacent to weekends.
assert.strictEqual(dates.getLatestCompletedMarketDate(jpStock, '2026-02-11T08:00Z'), '2026-02-10');
assert.strictEqual(dates.getLatestCompletedMarketDate(jpStock, '2026-02-12T06:29Z', null), '2026-02-10');
assert.strictEqual(dates.getLatestCompletedMarketDate(jpStock, '2026-02-12T06:30Z', null), '2026-02-12');
assert.strictEqual(dates.getLatestCompletedMarketDate(usStock, '2026-04-06T14:00Z'), '2026-04-02');
assert.strictEqual(dates.getLatestCompletedMarketDate({ assetType: 'FX' }, '2026-04-06T14:00Z'), '2026-04-03');
for (const [instant, expected] of [
  ['2026-03-09T19:59Z', '2026-03-06'], ['2026-03-09T20:00Z', '2026-03-09'],
  ['2026-11-02T20:59Z', '2026-10-30'], ['2026-11-02T21:00Z', '2026-11-02']
]) assert.strictEqual(dates.getLatestCompletedMarketDate(usStock, instant), expected);
function sessionEnd(end) {
  return { currentTradingPeriod: { regular: { end } } };
}
assert.strictEqual(dates.getLatestCompletedMarketDate(usStock, '2026-04-06T14:00Z',
  sessionEnd(Date.parse('2026-04-06T20:00Z') / 1000)), '2026-04-02');
assert.strictEqual(dates.getLatestCompletedMarketDate(usStock, '2026-11-27T18:01Z',
  sessionEnd(Date.parse('2026-11-27T18:00Z') / 1000)), '2026-11-27');
assert.strictEqual(dates.getLatestCompletedMarketDate(usStock, '2026-11-27T18:01Z', sessionEnd(null)), '2026-11-25');
assert.strictEqual(dates.getLatestCompletedMarketDate(usStock, '2026-11-27T18:01Z', yahooMeta), '2026-11-25');
assert.strictEqual(dates.getLatestCompletedMarketDate({ assetType: 'FUND', latestPriceDate: '2026-2-9' },
  '2026-02-12T00:00Z'), '2026-02-09');
assert.strictEqual(dates.dateOnlyKey('2025/2/29'), '');
assert.strictEqual(dates.dateOnlyKey('2024/2/29 23:00:00'), '2024-02-29');

console.log('dateDomains tests passed');
