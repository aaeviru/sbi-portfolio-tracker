var assert = require('assert');
var fs = require('fs');
var path = require('path');
var priceParsers = require('../app');
var parseSbiCsv = priceParsers.parseSbiCsv;
var parseSbiDistributionCsv = priceParsers.parseSbiDistributionCsv;
var parseFxCsv = priceParsers.parseFxCsv;
var parseGoldCsv = priceParsers.parseGoldCsv;
var buildCombinedSummaryTotals = priceParsers.buildCombinedSummaryTotals;
var normalizeAssetType = priceParsers.normalizeAssetType;
var normalizeFundAssetName = priceParsers.normalizeFundAssetName;
var makeSymbol = priceParsers.makeSymbol;
var parseSbiMmfPrice = priceParsers.parseSbiMmfPrice;
var calculateGoldPricePerGramJpy = priceParsers.calculateGoldPricePerGramJpy;
var buildGoldPriceHistoryRows = priceParsers.buildGoldPriceHistoryRows;
var getGoldHoldingStartDate = priceParsers.getGoldHoldingStartDate;
var findLatestBuyDatesBySymbol = priceParsers.findLatestBuyDatesBySymbol;
var findOldestBuyDatesBySymbol = priceParsers.findOldestBuyDatesBySymbol;
var findActiveQuantitySymbols = priceParsers.findActiveQuantitySymbols;
var findRemainingLotStartDatesBySymbol = priceParsers.findRemainingLotStartDatesBySymbol;
var isPriceHistoryBoundsRow = priceParsers.isPriceHistoryBoundsRow;
var getHistoryEndLimitDate = priceParsers.getHistoryEndLimitDate;
var getPriceHistoryTargetStartDate = priceParsers.getPriceHistoryTargetStartDate;
var getPriceHistorySourceRanges = priceParsers.getPriceHistorySourceRanges;
var isPriceHistorySourceRangeCovered = priceParsers.isPriceHistorySourceRangeCovered;
var getUncoveredPriceHistorySourceRanges = priceParsers.getUncoveredPriceHistorySourceRanges;
var getMergedJQuantsCoverage = priceParsers.getMergedJQuantsCoverage;
var getNextPriceHistoryWindow = priceParsers.getNextPriceHistoryWindow;
var getNextPriceHistorySourceWindow = priceParsers.getNextPriceHistorySourceWindow;
var makeLatestPriceHistoryRow = priceParsers.makeLatestPriceHistoryRow;
var makeFundPriceHistoryRow = priceParsers.makeFundPriceHistoryRow;
var parseYahooFundPriceHistory = priceParsers.parseYahooFundPriceHistory;
var parseYahooFundPage = priceParsers.parseYahooFundPage;
var parseYahooChartDailyRates = priceParsers.parseYahooChartDailyRates;
var parseYahooChartDailyPriceHistory = priceParsers.parseYahooChartDailyPriceHistory;
var parseJQuantsDailyPriceHistory = priceParsers.parseJQuantsDailyPriceHistory;
var parseFundPriceFromHtml = priceParsers.parseFundPriceFromHtml;
var parseStockPriceFromHtml = priceParsers.parseStockPriceFromHtml;

var html = [
  '<html><body>',
  '<div>投資信託</div>',
  '<h1>野村 世界業種別投資シリーズ(半導体)</h1>',
  '<div>01313098</div>',
  '<span>NISA成長投資枠</span>',
  '<div>358,534</div>',
  '<div>前日比 +7,197(+2.05%)</div>',
  '<h2>基準価額・投資信託情報</h2>',
  '<div>トータルリターン（年率） 0%0%0%</div>',
  '</body></html>'
].join('');

assert.strictEqual(
  parseFundPriceFromHtml(html, 'https://finance.yahoo.co.jp/quote/01313098'),
  35.8534
);

var escapedFundPage = [
  '<div>投資信託</div><div>01313098</div><div>319,451</div><div>前日比 -7,675</div>',
  '<script>self.__next_f.push([1,"{\\"priceBoard\\":{\\"value\\":\\"319,451\\",\\"updateDate\\":\\"8/25\\"},\\"jwtToken\\":\\"synthetic.header.signature\\"}"])</script>'
].join('');
assert.deepStrictEqual(
  parseYahooFundPage(escapedFundPage, 'https://finance.yahoo.co.jp/quote/01313098', '2026-08-26'),
  {
    token: 'synthetic.header.signature',
    price: 31.9451,
    priceDate: '2026-08-25',
    dateBasis: 'PROVIDER_DATE'
  }
);

var fundHistoryRow = makeFundPriceHistoryRow(
  { symbol: 'FUND:semi', assetType: 'FUND' },
  { price: 35.8534, priceDate: '2026-06-15' }
);
assert.strictEqual(fundHistoryRow.symbol, 'FUND:semi');
assert.strictEqual(fundHistoryRow.close, 358534);
assert.strictEqual(fundHistoryRow.open, 358534);
assert.strictEqual(fundHistoryRow.source, 'YAHOO_FUND_SNAPSHOT');

var usStockHistoryRow = makeLatestPriceHistoryRow(
  { symbol: 'MCD', assetType: 'US_STOCK' },
  { price: 287, priceDate: '2026-06-12' }
);
assert.strictEqual(usStockHistoryRow.symbol, 'MCD');
assert.strictEqual(usStockHistoryRow.currency, 'USD');
assert.strictEqual(usStockHistoryRow.close, 287);
assert.strictEqual(usStockHistoryRow.source, 'YAHOO_CHART_SNAPSHOT');

var goldSnapshotRow = makeLatestPriceHistoryRow(
  { symbol: 'GOLD_JPY', assetType: 'GOLD' },
  { price: 21393.3, priceDate: '2026-06-12' }
);
assert.strictEqual(goldSnapshotRow.symbol, 'GOLD_JPY');
assert.strictEqual(goldSnapshotRow.currency, 'JPY');
assert.strictEqual(goldSnapshotRow.close, 21393.3);
assert.strictEqual(goldSnapshotRow.source, 'YAHOO_GOLD_SNAPSHOT');

var usdMoneyMarketFundRow = {
  assetName: 'ＳＢＩ岡三・ＵＳドル・マネー・マーケット・ファンド',
  code: 'X6587000',
  action: '買付',
  productCategory: ''
};
usdMoneyMarketFundRow.assetType = normalizeAssetType(usdMoneyMarketFundRow);
assert.strictEqual(usdMoneyMarketFundRow.assetType, 'FUND');
assert.strictEqual(makeSymbol(usdMoneyMarketFundRow), 'FUND:ＳＢＩ岡三・ＵＳドル・マネー・マーケット・ファンド');
assert.strictEqual(
  normalizeFundAssetName('ＳＢＩ岡三・ＵＳドル・マネー・マーケット・ファンド（米ドル）'),
  'ＳＢＩ岡三・ＵＳドル・マネー・マーケット・ファンド'
);
assert.strictEqual(makeSymbol({
  assetType: 'FUND',
  assetName: 'ＳＢＩ岡三・ＵＳドル・マネー・マーケット・ファンド（米ドル）'
}), 'FUND:ＳＢＩ岡三・ＵＳドル・マネー・マーケット・ファンド');
assert.deepStrictEqual(parseSbiMmfPrice('0.0100USD(161.87円)'), {
  usdUnitPrice: 0.01,
  fxRate: 161.87,
  jpyUnitPrice: 1.6187
});

assert.strictEqual(isPriceHistoryBoundsRow({ source: 'YAHOO_CHART_SNAPSHOT' }, { assetType: 'STOCK' }), false);
assert.strictEqual(isPriceHistoryBoundsRow({ source: 'YAHOO_CHART' }, { assetType: 'STOCK' }), true);
assert.strictEqual(isPriceHistoryBoundsRow({ assetType: 'FUND', source: 'YAHOO_FUND_HISTORY' }, { assetType: 'FUND' }), false);
assert.strictEqual(isPriceHistoryBoundsRow({ assetType: 'FUND', source: 'YAHOO_FUND_HISTORY', netAssetsBalance: 100 }, { assetType: 'FUND' }), true);
assert.strictEqual(getHistoryEndLimitDate({ assetType: 'GOLD' }, '2026-06-18'), '2026-06-17');
assert.strictEqual(getHistoryEndLimitDate({ assetType: 'STOCK' }, '2026-06-18'), '2026-06-17');
assert.strictEqual(getHistoryEndLimitDate({ assetType: 'STOCK' }, '2026-06-22'), '2026-06-19');
assert.strictEqual(
  getHistoryEndLimitDate({
    assetType: 'FUND',
    latestPriceDate: '2026-08-26',
    latestPriceDateBasis: 'FETCH_DATE_ESTIMATE'
  }, new Date('2026-08-25T15:41:00.000Z')),
  '2026-08-25'
);
assert.strictEqual(getPriceHistoryTargetStartDate('2026-01-15', '2026-06-18'), '2024-06-18');
assert.strictEqual(getPriceHistoryTargetStartDate('2023-01-15', '2026-06-18'), '2023-01-15');
assert.strictEqual(getPriceHistoryTargetStartDate('', '2026-06-18'), '2024-06-18');
assert.deepStrictEqual(
  getPriceHistorySourceRanges({ assetType: 'STOCK' }, '2026-06-18', '2026-01-01'),
  [
    { source: 'YAHOO_CHART', startDate: '2026-03-27', endDate: '2026-06-17' },
    { source: 'JQUANTS', startDate: '2026-01-01', endDate: '2026-03-26' }
  ]
);
assert.deepStrictEqual(
  getPriceHistorySourceRanges({ assetType: 'STOCK' }, '2026-06-18', '2026-04-01'),
  [{ source: 'YAHOO_CHART', startDate: '2026-04-01', endDate: '2026-06-17' }]
);
assert.deepStrictEqual(
  getPriceHistorySourceRanges({ assetType: 'STOCK' }, '2026-06-18', '2020-01-01'),
  [
    { source: 'YAHOO_CHART', startDate: '2026-03-27', endDate: '2026-06-17' },
    { source: 'JQUANTS', startDate: '2024-06-18', endDate: '2026-03-26' },
    { source: 'YAHOO_CHART_ARCHIVE', startDate: '2020-01-01', endDate: '2024-06-17' }
  ]
);
assert.deepStrictEqual(
  getPriceHistorySourceRanges({ assetType: 'US_STOCK' }, '2026-06-18', '2026-01-01'),
  [{ source: 'YAHOO_CHART', startDate: '2026-01-01', endDate: '2026-06-17' }]
);
assert.deepStrictEqual(
  getPriceHistorySourceRanges({ assetType: 'GOLD' }, '2026-06-18', '2026-01-01'),
  [{ source: 'YAHOO_GOLD_HISTORY', startDate: '2026-01-01', endDate: '2026-06-17' }]
);
var completedJQuantsAsset = {
  priceHistoryJQuantsStartDate: '2026-01-01',
  priceHistoryJQuantsEndDate: '2026-03-26'
};
assert.strictEqual(
  isPriceHistorySourceRangeCovered(
    completedJQuantsAsset,
    { source: 'JQUANTS', startDate: '2026-01-01', endDate: '2026-03-26' }
  ),
  true
);
assert.strictEqual(
  isPriceHistorySourceRangeCovered(
    completedJQuantsAsset,
    { source: 'JQUANTS', startDate: '2026-01-15', endDate: '2026-03-20' }
  ),
  true
);
assert.strictEqual(
  isPriceHistorySourceRangeCovered(
    completedJQuantsAsset,
    { source: 'JQUANTS', startDate: '2025-12-31', endDate: '2026-03-26' }
  ),
  false
);
assert.deepStrictEqual(
  getUncoveredPriceHistorySourceRanges(completedJQuantsAsset, [
    { source: 'JQUANTS', startDate: '2026-01-01', endDate: '2026-03-26' },
    { source: 'YAHOO_CHART', startDate: '2026-03-27', endDate: '2026-06-17' }
  ]),
  [{ source: 'YAHOO_CHART', startDate: '2026-03-27', endDate: '2026-06-17' }]
);
assert.deepStrictEqual(
  getUncoveredPriceHistorySourceRanges({
    priceHistoryJQuantsStartDate: '2024-07-26',
    priceHistoryJQuantsEndDate: '2026-03-24'
  }, [
    { source: 'JQUANTS', startDate: '2024-07-27', endDate: '2026-05-01' }
  ]),
  [{ source: 'JQUANTS', startDate: '2026-03-25', endDate: '2026-05-01' }]
);
assert.deepStrictEqual(
  getUncoveredPriceHistorySourceRanges({
    priceHistoryJQuantsStartDate: '2025-01-01',
    priceHistoryJQuantsEndDate: '2025-12-31'
  }, [
    { source: 'JQUANTS', startDate: '2024-07-27', endDate: '2026-05-01' }
  ]),
  [
    { source: 'JQUANTS', startDate: '2024-07-27', endDate: '2024-12-31' },
    { source: 'JQUANTS', startDate: '2026-01-01', endDate: '2026-05-01' }
  ]
);
assert.deepStrictEqual(
  getMergedJQuantsCoverage({
    priceHistoryJQuantsStartDate: '2024-07-29',
    priceHistoryJQuantsEndDate: '2026-05-08'
  }, '2026-05-09', '2026-05-11'),
  { startDate: '2024-07-29', endDate: '2026-05-11' }
);
assert.deepStrictEqual(
  getMergedJQuantsCoverage({}, '2024-07-29', '2026-05-11'),
  { startDate: '2024-07-29', endDate: '2026-05-11' }
);
assert.deepStrictEqual(
  getNextPriceHistoryWindow({ dates: ['2026-06-10', '2026-06-11'] }, '2026-06-01', '2026-06-18'),
  { startDate: '2026-06-12', endDate: '2026-06-18', reason: 'FORWARD' }
);
assert.deepStrictEqual(
  getNextPriceHistoryWindow({ dates: ['2026-06-10', '2026-06-11', '2026-06-12', '2026-06-16', '2026-06-18'] }, '2026-06-01', '2026-06-18'),
  { startDate: '2026-06-01', endDate: '2026-06-09', reason: 'BACKFILL' }
);
assert.deepStrictEqual(
  getNextPriceHistoryWindow({ dates: ['2026-06-01', '2026-06-02', '2026-06-18'] }, '2026-06-01', '2026-06-18'),
  { startDate: '2026-06-01', endDate: '2026-06-18', reason: 'GAP' }
);
assert.deepStrictEqual(
  getNextPriceHistoryWindow({ dates: ['2026-06-10', '2026-06-11', '2026-06-12'] }, '2026-06-01', '2026-06-12'),
  { startDate: '2026-06-01', endDate: '2026-06-09', reason: 'BACKFILL' }
);
assert.deepStrictEqual(
  getNextPriceHistoryWindow({ dates: ['2026-06-01', '2026-06-02', '2026-06-03'] }, '2026-06-01', '2026-06-03'),
  { startDate: '', endDate: '', reason: 'UP_TO_DATE' }
);
assert.deepStrictEqual(
  getNextPriceHistorySourceWindow(
    { dates: ['2026-06-16', '2026-06-17'] },
    [
      { source: 'JQUANTS', startDate: '2026-01-01', endDate: '2026-03-26' },
      { source: 'YAHOO_CHART', startDate: '2026-06-16', endDate: '2026-06-17' }
    ]
  ),
  { source: 'JQUANTS', startDate: '2026-01-01', endDate: '2026-03-26', reason: 'EMPTY' }
);
assert.deepStrictEqual(
  getNextPriceHistorySourceWindow(
    { dates: [] },
    [{ source: 'YAHOO_FUND_HISTORY', startDate: '2024-06-01', endDate: '2026-05-31' }]
  ),
  { source: 'YAHOO_FUND_HISTORY', startDate: '2024-06-01', endDate: '2026-05-31', reason: 'EMPTY' }
);

var jquantsRows = parseJQuantsDailyPriceHistory({
  data: [
    {
      Date: '20260612',
      Code: '79740',
      O: 12100,
      H: 12340,
      L: 12050,
      C: 12250,
      Vo: 345600,
      Va: 4230000000,
      AdjFactor: 1,
      AdjO: 12100,
      AdjH: 12340,
      AdjL: 12050,
      AdjC: 12250,
      AdjVo: 345600
    },
    { Date: 'invalid', Code: '79740', C: 100 }
  ]
}, { symbol: '7974.T', assetType: 'STOCK' });
assert.strictEqual(jquantsRows.length, 1);
assert.strictEqual(jquantsRows[0].symbol, '7974.T');
assert.strictEqual(jquantsRows[0].priceDate, '2026-06-12');
assert.strictEqual(jquantsRows[0].close, 12250);
assert.strictEqual(jquantsRows[0].volume, 345600);
assert.strictEqual(jquantsRows[0].tradingValue, 4230000000);
assert.strictEqual(jquantsRows[0].adjustedClose, 12250);
assert.strictEqual(jquantsRows[0].source, 'JQUANTS');

var yahooFundHistoryRows = parseYahooFundPriceHistory({
  histories: [
    { date: '2026年6月12日', price: '15,638', priceChange: '30', netAssetsBalance: '236,034' },
    { date: '2026年6月11日', price: '15,608', priceChange: '1', netAssetsBalance: '235,456' }
  ]
}, { symbol: 'FUND:bond', assetType: 'FUND' });
assert.strictEqual(yahooFundHistoryRows.length, 2);
assert.strictEqual(yahooFundHistoryRows[0].priceDate, '2026-06-12');
assert.strictEqual(yahooFundHistoryRows[0].close, 15638);
assert.strictEqual(yahooFundHistoryRows[0].netAssetsBalance, 236034);
assert.strictEqual(yahooFundHistoryRows[1].low, 15608);

var stockHtml = [
  '<html><body>',
  '<div>日本株</div>',
  '<h1>ジェイファーマ(株)</h1>',
  '<div>520A</div>',
  '<div>392</div>',
  '<div>前日比 -27(-6.44%)</div>',
  '</body></html>'
].join('');

assert.strictEqual(parseStockPriceFromHtml(stockHtml, '520A.T'), 392);

function readCsvFixture(type) {
  return fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic-' + type + '.csv'));
}

var foreignRows = parseSbiCsv(readCsvFixture('payment-records'), 'PaymentRecords.csv');
assert.strictEqual(foreignRows.length, 4);
var sampleNvdaRow = foreignRows.filter(function (row) {
  return row.code == 'NVDA' && row.quantity == 1 && row.price == 123.456;
})[0];
var usdSettlementRow = foreignRows.filter(function (row) {
  return row.code == 'MCD' && row.quantity == 3;
})[0];
assert.ok(sampleNvdaRow);
assert.ok(usdSettlementRow);
assert.strictEqual(sampleNvdaRow.assetType, 'US_STOCK');
assert.strictEqual(sampleNvdaRow.symbol, 'NVDA');
assert.strictEqual(sampleNvdaRow.side, 'BUY');
assert.strictEqual(sampleNvdaRow.settlementAmount, 19876);
assert.strictEqual(sampleNvdaRow.currency, 'USD');
assert.strictEqual(sampleNvdaRow.settlementCurrency, 'JPY');
assert.strictEqual(usdSettlementRow.settlementAmount, 602.35);
assert.strictEqual(usdSettlementRow.currency, 'USD');
assert.strictEqual(usdSettlementRow.settlementCurrency, 'USD');

var distributionFixture = readCsvFixture('distributions');
var distributionRows = parseSbiCsv(distributionFixture, 'DISTRIBUTION.csv');
assert.strictEqual(distributionRows.length, 4);
var directDistributionRows = parseSbiDistributionCsv(distributionFixture, 'DISTRIBUTION.csv');
assert.strictEqual(directDistributionRows.length, 4);
var nintendoDistribution = distributionRows.filter(function (row) {
  return row.symbol == '7974.T';
})[0];
var nvdaDistribution = distributionRows.filter(function (row) {
  return row.symbol == 'NVDA';
})[0];
var mmfDistribution = distributionRows.filter(function (row) {
  return row.assetSubType == 'MMF';
})[0];
assert.ok(nintendoDistribution);
assert.strictEqual(nintendoDistribution.source, 'SBI_DISTRIBUTION');
assert.strictEqual(nintendoDistribution.assetType, 'STOCK');
assert.strictEqual(nintendoDistribution.assetName, '任天堂');
assert.strictEqual(nintendoDistribution.side, 'DIVIDEND');
assert.strictEqual(nintendoDistribution.tradeDate, '2026-6-29');
assert.strictEqual(nintendoDistribution.quantity, 100);
assert.strictEqual(nintendoDistribution.settlementAmount, 12034);
assert.ok(nvdaDistribution);
assert.strictEqual(nvdaDistribution.assetType, 'US_STOCK');
assert.strictEqual(nvdaDistribution.code, 'NVDA');
assert.strictEqual(nvdaDistribution.side, 'DIVIDEND');
assert.strictEqual(nvdaDistribution.settlementAmount, 4.25);
assert.ok(mmfDistribution);
assert.strictEqual(mmfDistribution.assetType, 'FUND');
assert.strictEqual(mmfDistribution.side, 'DISTRIBUTION');
assert.strictEqual(mmfDistribution.symbol, 'FUND:ＳＢＩ岡三・ＵＳドル・マネー・マーケット・ファンド');
assert.strictEqual(mmfDistribution.settlementAmount, 12.34);

var fxRows = parseFxCsv(readCsvFixture('fx-settlements'), 'kessai.csv');
assert.strictEqual(fxRows.length, 1);
assert.strictEqual(fxRows[0].pair, '米ドル-円');
assert.strictEqual(fxRows[0].action, '新規買');
assert.strictEqual(fxRows[0].quantity, 1000);
assert.strictEqual(fxRows[0].rate, 150.125);

var goldHolding = parseGoldCsv(readCsvFixture('gold-orders'), 'OrderRefer.csv');
assert.strictEqual(goldHolding.source, 'SBI_GOLD');
assert.strictEqual(goldHolding.rowCount, 2);
assert.strictEqual(goldHolding.grams, 3.7345);
assert.strictEqual(goldHolding.buyAmount, 88000);
assert.strictEqual(goldHolding.transactions.length, 2);
assert.strictEqual(goldHolding.transactions[0].assetType, 'GOLD');
assert.strictEqual(goldHolding.transactions[0].symbol, 'GOLD_JPY');
assert.strictEqual(goldHolding.transactions[0].tradeDate, '2026-01-30');
assert.strictEqual(goldHolding.transactions[0].quantity, 2.5);
assert.strictEqual(goldHolding.transactions[0].price, 25000);
assert.strictEqual(goldHolding.transactions[0].fee, 500);
assert.strictEqual(goldHolding.transactions[0].settlementAmount, 63000);
assert.strictEqual(getGoldHoldingStartDate(goldHolding), '2025-04-14');
assert.strictEqual(calculateGoldPricePerGramJpy(4224.8, 157.5), 21393.3);
assert.strictEqual(calculateGoldPricePerGramJpy(4224.8, null), null);

var goldHistoryRows = buildGoldPriceHistoryRows([
  {
    symbol: 'GC=F',
    priceDate: '2026-06-12',
    open: 4200,
    high: 4225,
    low: 4180,
    close: 4224.8,
    volume: 1200
  },
  {
    symbol: 'GC=F',
    priceDate: '2026-06-13',
    open: 4210,
    high: 4230,
    low: 4200,
    close: 4220,
    volume: 900
  }
], [
  { symbol: 'JPY=X', priceDate: '2026-06-12', close: 157.5 }
], { symbol: 'GOLD_JPY', assetType: 'GOLD' });
assert.strictEqual(goldHistoryRows.length, 2);
assert.strictEqual(goldHistoryRows[0].symbol, 'GOLD_JPY');
assert.strictEqual(goldHistoryRows[0].currency, 'JPY');
assert.strictEqual(goldHistoryRows[0].close, 21393.3);
assert.strictEqual(goldHistoryRows[0].source, 'YAHOO_GOLD_HISTORY');
assert.strictEqual(goldHistoryRows[0].volume, 1200);
assert.strictEqual(goldHistoryRows[1].priceDate, '2026-06-13');
assert.strictEqual(goldHistoryRows[1].close, calculateGoldPricePerGramJpy(4220, 157.5));
assert.strictEqual(goldHistoryRows[1].status, 'FX_FALLBACK');
assert.strictEqual(goldHistoryRows[1].fxRateDate, '2026-06-12');

var dailyRates = parseYahooChartDailyRates({
  chart: {
    result: [{
      meta: { exchangeTimezoneName: 'UTC' },
      timestamp: [1781107200, 1781193600],
      indicators: {
        quote: [{
          open: [155.1, 155.4],
          high: [156.2, 156.5],
          low: [154.8, 155.2],
          close: [155.9, 156.1]
        }]
      }
    }]
  }
}, 'USDJPY');
assert.strictEqual(dailyRates.length, 2);
assert.strictEqual(dailyRates[0].pair, 'USDJPY');
assert.strictEqual(dailyRates[0].rateType, 'DAILY_CLOSE');
assert.strictEqual(dailyRates[0].rate, 155.9);
assert.strictEqual(dailyRates[1].close, 156.1);

var dailyPrices = parseYahooChartDailyPriceHistory({
  chart: {
    result: [{
      meta: { exchangeTimezoneName: 'UTC' },
      timestamp: [1781107200, 1781193600],
      indicators: {
        quote: [{
          open: [280.1, 281.4],
          high: [286.2, 287.5],
          low: [279.8, 280.2],
          close: [285.9, 286.1],
          volume: [1000000, 1200000]
        }]
      }
    }]
  }
}, { symbol: 'MCD', assetType: 'US_STOCK' });
assert.strictEqual(dailyPrices.length, 2);
assert.strictEqual(dailyPrices[0].symbol, 'MCD');
assert.strictEqual(dailyPrices[0].currency, 'USD');
assert.strictEqual(dailyPrices[0].open, 280.1);
assert.strictEqual(dailyPrices[1].close, 286.1);
assert.strictEqual(dailyPrices[1].volume, 1200000);
assert.strictEqual(dailyPrices[0].sourceTimezone, 'UTC');
assert.strictEqual(dailyPrices[0].dateBasis, 'EXCHANGE_SESSION');

var newYorkDailyPrice = parseYahooChartDailyPriceHistory({
  chart: {
    result: [{
      meta: { exchangeTimezoneName: 'America/New_York' },
      timestamp: [Date.parse('2026-07-16T00:30:00.000Z') / 1000],
      indicators: { quote: [{ close: [287.1] }] }
    }]
  }
}, { symbol: 'MCD', assetType: 'US_STOCK' })[0];
assert.strictEqual(newYorkDailyPrice.priceDate, '2026-07-15');
assert.strictEqual(newYorkDailyPrice.sourceTimestamp, '2026-07-16T00:30:00.000Z');

var dailyPricesWithNull = parseYahooChartDailyPriceHistory({
  chart: {
    result: [{
      meta: { exchangeTimezoneName: 'UTC' },
      timestamp: [1781107200, 1781193600],
      indicators: {
        quote: [{
          open: [280.1, 281.4],
          high: [286.2, 287.5],
          low: [279.8, 280.2],
          close: [null, 286.1],
          volume: [1000000, 1200000]
        }]
      }
    }]
  }
}, { symbol: 'MCD', assetType: 'US_STOCK' });
assert.strictEqual(dailyPricesWithNull.length, 1);
assert.strictEqual(dailyPricesWithNull[0].priceDate, '2026-06-11');

assert.strictEqual(findLatestBuyDatesBySymbol([
  { symbol: 'DEMO', assetType: 'US_STOCK', side: 'BUY', tradeDateTime: '2025-9-5T09:00:00' }
]).DEMO, '2025-09-05');

var latestBuyDates = findLatestBuyDatesBySymbol([
  { assetType: 'STOCK', side: 'BUY', symbol: '7974.T', tradeDate: '2026-06-01' },
  { assetType: 'STOCK', side: 'SELL', symbol: '7974.T', tradeDate: '2026-06-05' },
  { assetType: 'STOCK', side: 'BUY', symbol: '7974.T', tradeDate: '2026-06-10' },
  { assetType: 'STOCK', side: 'BUY', symbol: 'ISO.T', tradeDateTime: '2026-04-15T09:00:00' },
  { assetType: 'US_STOCK', side: 'BUY', symbol: 'MCD', tradeDate: '2026-06-07' },
  { assetType: 'US_STOCK', side: 'BUY', symbol: 'BAD', tradeDate: '' },
  { assetType: 'FUND', side: 'BUY', symbol: 'FUND:TOPIX', tradeDate: '2026-06-08' }
]);
assert.strictEqual(latestBuyDates['7974.T'], '2026-06-10');
assert.strictEqual(latestBuyDates['ISO.T'], '2026-04-15');
assert.strictEqual(latestBuyDates.MCD, '2026-06-07');
assert.strictEqual(latestBuyDates.BAD, undefined);
assert.strictEqual(latestBuyDates['FUND:TOPIX'], undefined);

var oldestBuyDates = findOldestBuyDatesBySymbol([
  { assetType: 'STOCK', side: 'BUY', symbol: '7936.T', tradeDate: '2025-08-26', tradeDateTime: '2025-08-26T09:00:00', quantity: 100 },
  { assetType: 'STOCK', side: 'SELL', symbol: '7936.T', tradeDate: '2025-11-13', tradeDateTime: '2025-11-13T15:00:00', quantity: 100 },
  { assetType: 'STOCK', side: 'BUY', symbol: '7936.T', tradeDate: '2026-06-04', tradeDateTime: '2026-06-04T09:00:00', quantity: 100 },
  { assetType: 'US_STOCK', side: 'BUY', symbol: 'MCD', tradeDate: '2026-06-07', quantity: 3 }
]);
assert.strictEqual(oldestBuyDates['7936.T'], '2025-08-26');
assert.strictEqual(oldestBuyDates.MCD, '2026-06-07');

var activeQuantitySymbols = findActiveQuantitySymbols([
  { assetType: 'US_STOCK', side: 'BUY', symbol: 'MCD', tradeDate: '2026-06-07', quantity: 3, settlementCurrency: 'USD' },
  { assetType: 'US_STOCK', side: 'SELL', symbol: 'ZERO', tradeDate: '2026-06-07', quantity: 2 },
  { assetType: 'US_STOCK', side: 'BUY', symbol: 'ZERO', tradeDate: '2026-06-07', quantity: 2 },
  { assetType: 'GOLD', side: 'BUY', symbol: 'GOLD_JPY', tradeDate: '2025-04-14', quantity: 30.8104 }
]);
assert.strictEqual(activeQuantitySymbols.MCD, true);
assert.strictEqual(activeQuantitySymbols.ZERO, undefined);
assert.strictEqual(activeQuantitySymbols.GOLD_JPY, true);

var remainingLotDates = findRemainingLotStartDatesBySymbol([
  { assetType: 'STOCK', side: 'BUY', symbol: '7936.T', tradeDate: '2025-08-26', tradeDateTime: '2025-08-26T09:00:00', quantity: 100 },
  { assetType: 'STOCK', side: 'BUY', symbol: '7936.T', tradeDate: '2025-11-07', tradeDateTime: '2025-11-07T09:00:00', quantity: 100 },
  { assetType: 'STOCK', side: 'SELL', symbol: '7936.T', tradeDate: '2025-11-13', tradeDateTime: '2025-11-13T15:00:00', quantity: 100 },
  { assetType: 'STOCK', side: 'BUY', symbol: '7936.T', tradeDate: '2026-06-04', tradeDateTime: '2026-06-04T09:00:00', quantity: 100 }
]);
assert.strictEqual(remainingLotDates['7936.T'], '2025-11-07');

var combinedTotals = buildCombinedSummaryTotals(
  { marketValue: 1000000, unrealizedPl: 50000, realizedPl: 10000, totalPl: 60000 },
  { totalPl: -1500 }
);
assert.strictEqual(combinedTotals.portfolioMarketValue, 1000000);
assert.strictEqual(combinedTotals.portfolioTotalPl, 60000);
assert.strictEqual(combinedTotals.fxTotalPl, -1500);
assert.strictEqual(combinedTotals.combinedRealizedPl, 8500);
assert.strictEqual(combinedTotals.combinedTotalPl, 58500);

console.log('priceParser tests passed');
