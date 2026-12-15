var assert = require('assert');
var ejs = require('ejs');
var path = require('path');
var buildPriceUpdateRows = require('../app').buildPriceUpdateRows;

var summaryRows = [{
  symbol: 'FUND:pending',
  code: 'TEST1234',
  name: 'Pending publication fund',
  assetType: 'FUND',
  assetSubType: '',
  netQty: 1
}, {
  symbol: 'FUND:failed',
  code: 'TEST5678',
  name: 'Failed fund',
  assetType: 'FUND',
  assetSubType: '',
  netQty: 1
}, {
  symbol: 'FUND:gap',
  code: 'TEST5679',
  name: 'Fund with a history gap',
  assetType: 'FUND',
  netQty: 1
}, {
  symbol: '7203.T',
  code: '7203',
  name: 'Toyota',
  assetType: 'STOCK',
  netQty: 1
}];
var assets = {
  'FUND:pending': {
    symbol: 'FUND:pending',
    assetType: 'FUND',
    latestPrice: 12.3456,
    latestPriceDate: '2026-08-25',
    latestPriceDateBasis: 'PROVIDER_DATE',
    priceHistoryFetchStatus: 'PENDING_PUBLICATION',
    priceHistoryFetchError: ''
  },
  'FUND:failed': {
    symbol: 'FUND:failed',
    assetType: 'FUND',
    latestPrice: 23.4567,
    latestPriceDate: '2026-08-25',
    latestPriceDateBasis: 'PROVIDER_DATE',
    priceHistoryFetchStatus: 'ERROR',
    priceHistoryFetchError: 'Yahoo fund token not found'
  },
  'FUND:gap': {
    assetType: 'FUND',
    latestPriceDate: '2026-08-25',
    latestPriceDateBasis: 'PROVIDER_DATE'
  }
};
var fundHistoryRows = [{
  symbol: 'FUND:pending',
  source: 'YAHOO_FUND_HISTORY',
  priceDate: '2026-08-25',
  close: 123456,
  netAssetsBalance: 999999,
  sessionStatus: 'COMPLETED'
}, {
  symbol: 'FUND:failed',
  source: 'YAHOO_FUND_HISTORY',
  priceDate: '2026-08-24',
  close: 234567,
  netAssetsBalance: 999999,
  sessionStatus: 'COMPLETED'
}];
var fundCoverageRows = [{
  symbol: 'FUND:pending',
  source: 'YAHOO_FUND_HISTORY',
  startDate: '2024-08-26',
  endDate: '2026-08-25',
  status: 'COMPLETE',
  retryAfter: ''
}, {
  symbol: 'FUND:failed',
  source: 'YAHOO_FUND_HISTORY',
  startDate: '2024-08-26',
  endDate: '2026-08-24',
  status: 'COMPLETE',
  retryAfter: ''
}, {
  symbol: 'FUND:failed',
  source: 'YAHOO_FUND_HISTORY',
  startDate: '2026-08-25',
  endDate: '2026-08-25',
  status: 'FAILED',
  reason: 'FETCH_ERROR',
  error: 'Yahoo fund token not found',
  retryAfter: '2026-08-25T16:41:00.000Z'
}];
var now = new Date('2026-08-25T15:41:00.000Z');
var rows = buildPriceUpdateRows(
  summaryRows,
  assets,
  fundHistoryRows,
  fundCoverageRows,
  [],
  now
);
var pendingFundRow = rows.find(function (row) { return row.symbol == 'FUND:pending'; });
var failedFundRow = rows.find(function (row) { return row.symbol == 'FUND:failed'; });
var gapFundRow = rows.find(function (row) { return row.symbol == 'FUND:gap'; });
var stockRow = rows.find(function (row) { return row.symbol == '7203.T'; });
assert.strictEqual(pendingFundRow.status, 'PENDING_PUBLICATION');
assert.strictEqual(pendingFundRow.pendingCount, 1);
assert.strictEqual(pendingFundRow.nextRetryAt, '');
assert.strictEqual(pendingFundRow.historyError, '');
assert.strictEqual(failedFundRow.status, 'FAILED');
assert.strictEqual(failedFundRow.pendingCount, 1);
assert.strictEqual(failedFundRow.deferredCount, 1);
assert.strictEqual(failedFundRow.nextRetryAt, '2026-08-25T16:41:00.000Z');
assert.strictEqual(failedFundRow.historyError, 'Yahoo fund token not found');
assert.strictEqual(gapFundRow.status, 'NEEDS_UPDATE');
assert.strictEqual(stockRow.status, 'NEEDS_UPDATE');

var quoteFailure = Object.assign({}, assets['FUND:pending'], {
  priceFetchStatus: 'ERROR',
  priceFetchError: 'HTTP 503'
});
var quoteFailureRow = buildPriceUpdateRows(
  [summaryRows[0]],
  { 'FUND:pending': quoteFailure },
  fundHistoryRows,
  fundCoverageRows,
  [],
  now
)[0];
assert.strictEqual(quoteFailureRow.status, 'FAILED');
assert.strictEqual(quoteFailureRow.priceError, 'HTTP 503');

ejs.renderFile(path.join(__dirname, '..', 'views', 'prices.ejs'), {
  csrfToken: 'test-token',
  appVersion: '0.1.2',
  cspNonce: 'test-nonce',
  reportDate: '2026-08-05',
  message: '',
  stockSplitCandidates: [],
  confirmedSplits: [],
  splitScanAlerts: [],
  refreshStatus: {
    status: 'COMPLETED',
    totalAssets: 1,
    processedAssets: 1,
    currentSymbol: '',
    ok: 1,
    failed: 0,
    historyRequests: 2
  },
  rows: rows
}, function (err, html) {
  if (err) {
    throw err;
  }
  assert.ok(html.indexOf('Price Update') >= 0);
  assert.ok(html.indexOf('/prices/7203.T/refresh') >= 0);
  assert.ok(html.indexOf('/prices/FUND%3Afailed/refresh') >= 0);
  assert.match(html, /<tr data-status="PENDING_PUBLICATION">\s*<td><span[^>]*>PENDING PUBLICATION<\/span><\/td>\s*<td[^>]*>Pending publication fund<\/td>/);
  assert.match(html, /<tr data-status="NEEDS_UPDATE">\s*<td><span[^>]*>NEEDS UPDATE<\/span><\/td>\s*<td[^>]*>Toyota<\/td>/);
  assert.ok(html.indexOf('JQUANTS') >= 0);
  console.log('pricesPage tests passed');
});
