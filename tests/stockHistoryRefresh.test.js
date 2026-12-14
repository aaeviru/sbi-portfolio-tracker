var assert = require('assert');
var EventEmitter = require('events').EventEmitter;
var fs = require('fs');
var https = require('https');
var os = require('os');
var path = require('path');

var tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbi-stock-history-refresh-'));
process.env.SBI_PORTFOLIO_DB_PATH = path.join(tmpDir, 'test.sqlite');

var app = require('../app');
var withDb = require('../lib/db').withDb;

function openDb() {
  return new Promise(function (resolve, reject) {
    withDb(function (err, db, close) {
      if (err) reject(err);
      else resolve({ db: db, close: close });
    });
  });
}

function refreshHistory(db, asset, options) {
  return new Promise(function (resolve, reject) {
    app.refreshAssetPriceHistory(db, asset, options, function (err, result) {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

function updateOne(collection, filter, update, options) {
  return new Promise(function (resolve, reject) {
    collection.updateOne(filter, update, options || {}, function (err, result) {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

function fetchHistory(asset, startDate, endDate, options) {
  return new Promise(function (resolve, reject) {
    app.fetchYahooChartDailyPriceHistory(asset, startDate, endDate, options, function (err, rows) {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

function makeYahooBoundaryAdapter() {
  return {
    fetchText: function (url, callback) {
      var parsed = new URL(url);
      var requestedStart = new Date(Number(parsed.searchParams.get('period1')) * 1000);
      var includesLookback = requestedStart.toISOString() == '2026-08-27T00:00:00.000Z';
      var timestamp = Date.parse('2026-08-28T13:30:00.000Z') / 1000;
      var result = {
        meta: {
          exchangeTimezoneName: 'America/New_York',
          currentTradingPeriod: {
            regular: { end: Date.parse('2026-08-31T20:00:00.000Z') / 1000 }
          }
        },
        timestamp: includesLookback ? [timestamp] : [],
        indicators: {
          quote: [{ close: includesLookback ? [164.25] : [] }]
        }
      };
      callback(null, JSON.stringify({ chart: { result: [result] } }));
    }
  };
}

function testJapaneseDailyClose() {
  var japanDailyChart = {
    chart: {
      result: [{
        meta: {
          exchangeTimezoneName: 'Asia/Tokyo',
          regularMarketTime: Date.parse('2026-12-14T06:30:00Z') / 1000,
          regularMarketPrice: 3450
        },
        timestamp: ['2026-12-10', '2026-12-11', '2026-12-14'].map(function (date) {
          return Date.parse(date + 'T00:00:00Z') / 1000;
        }),
        indicators: {
          quote: [{
            open: [3400, 3430, 3420],
            high: [3440, 3449, 3469],
            low: [3380, 3405, 3399],
            close: [null, 3435, null],
            volume: [10000000, 11000000, 15701900]
          }]
        }
      }]
    }
  };
  var japaneseStock = { symbol: '7203.T', assetType: 'STOCK' };
  var japanDailyPrices = app.parseYahooChartDailyPriceHistory(japanDailyChart, japaneseStock);
  assert.deepStrictEqual(japanDailyPrices.map(function (row) { return [row.priceDate, row.close]; }), [
    ['2026-12-11', 3435],
    ['2026-12-14', 3450]
  ]);
  assert.strictEqual(japanDailyPrices[1].volume, 15701900);

  var japanMeta = japanDailyChart.chart.result[0].meta;
  [
    { time: '2026-12-14T06:29:59Z', price: 3450 },
    { time: '2026-12-11T06:30:00Z', price: 3450 },
    { time: '2026-12-14T06:30:00Z', price: 3470 },
    { time: '2026-12-14T06:30:00Z', price: null }
  ].forEach(function (quote) {
    japanMeta.regularMarketTime = Date.parse(quote.time) / 1000;
    japanMeta.regularMarketPrice = quote.price;
    var rows = app.parseYahooChartDailyPriceHistory(japanDailyChart, japaneseStock);
    assert.deepStrictEqual(rows.map(function (row) { return row.priceDate; }), ['2026-12-11']);
  });
}

async function testMissingStockQuote(db) {
  var stock = { symbol: '7203.T', assetType: 'STOCK', latestPrice: 3450, latestPriceDate: '2026-12-14' };
  await updateOne(db.collection('assets'), { symbol: stock.symbol }, { $set: stock }, { upsert: true });
  var originalGet = https.get;
  https.get = function (url, options, callback) {
    var request = new EventEmitter();
    process.nextTick(function () {
      var response = new EventEmitter();
      response.statusCode = 200;
      response.headers = {};
      callback(response);
      var body = new URL(url).hostname == 'query1.finance.yahoo.com'
        ? JSON.stringify({ chart: { result: [{ meta: { regularMarketPrice: null, regularMarketTime: null } }] } })
        : '<html><body>Price unavailable</body></html>';
      response.emit('data', body);
      response.emit('end');
    });
    return request;
  };
  try {
    var result = await new Promise(function (resolve, reject) {
      app.refreshAssetPrice(db, stock, function (err, result) {
        if (err) reject(err);
        else resolve(result);
      });
    });
    var saved = await new Promise(function (resolve, reject) {
      db.collection('assets').findOne({ symbol: stock.symbol }, function (err, asset) {
        if (err) reject(err);
        else resolve(asset);
      });
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(saved.latestPrice, 3450);
    assert.strictEqual(saved.latestPriceDate, '2026-12-14');
    assert.strictEqual(saved.priceFetchStatus, 'ERROR');
  } finally {
    https.get = originalGet;
  }
}

async function main() {
  testJapaneseDailyClose();

  var rows = await fetchHistory(
    { symbol: 'AMD', assetType: 'US_STOCK' },
    '2026-08-28',
    '2026-08-28',
    makeYahooBoundaryAdapter()
  );

  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].priceDate, '2026-08-28');
  assert.strictEqual(rows[0].close, 164.25);

  var opened = await openDb();
  await testMissingStockQuote(opened.db);
  var emptyFetchCount = 0;
  var fundAsset = {
    symbol: 'FUND:empty-retry',
    name: 'Empty retry fund',
    assetType: 'FUND',
    assetSubType: '',
    latestPriceDate: '2026-08-25',
    latestPriceDateBasis: 'PROVIDER_DATE',
    priceHistoryStartDate: '2026-08-24',
    priceHistoryCoverageVersion: 1
  };
  await updateOne(opened.db.collection('assets'), { symbol: fundAsset.symbol }, { $set: fundAsset }, { upsert: true });

  var budget = {
    remaining: 5,
    deadline: Date.parse('2026-08-25T16:00:00.000Z'),
    requests: 0,
    forceRetry: true
  };
  var emptyResult = await refreshHistory(opened.db, fundAsset, {
    now: new Date('2026-08-25T15:41:00.000Z'),
    budget: budget,
    yahooFundProvider: {
      fetchPriceHistory: function (asset, startDate, endDate, callback) {
        emptyFetchCount++;
        callback(null, [{
          symbol: asset.symbol,
          assetType: 'FUND',
          priceDate: '2026-08-24',
          currency: 'JPY',
          open: 100000,
          high: 100000,
          low: 100000,
          close: 100000,
          volume: null,
          netAssetsBalance: 1,
          source: 'YAHOO_FUND_HISTORY',
          sessionStatus: 'COMPLETED',
          status: 'OK',
          error: ''
        }]);
      }
    }
  });
  opened.close();

  assert.strictEqual(emptyFetchCount, 1);
  assert.strictEqual(budget.requests, 1);
  assert.strictEqual(emptyResult.reason, 'RETRY_SCHEDULED');

  console.log('stockHistoryRefresh tests passed');
}

main().catch(function (err) {
  console.error(err);
  process.exitCode = 1;
});
