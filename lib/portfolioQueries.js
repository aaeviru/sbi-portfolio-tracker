const { promisify } = require('node:util');
const { buildPortfolioSummary, getSummarySymbol } = require('./portfolioSummary');
const { transactionDateKey, getReportDate } = require('./dateDomains');
const { loadSummaryAssets } = require('./summaryAssets');
const { attachConfirmedStockSplits } = require('./stockSplitStore');
const { indexHistory, adjustDailyPrices, completedSession, getPriceUnit } = require('./tradeChart');
const { buildTechnicalIndicatorSeries } = require('./technicalIndicators');
const { getExpectedDates } = require('./marketCalendars');

const tradeFields = [
  'tradeDate', 'settlementDate', 'productCategory', 'assetType', 'assetSubType', 'assetName', 'code', 'account',
  'side', 'action', 'quantity', 'price', 'unitPrice', 'priceUnit', 'currency', 'settlementAmount',
  'settlementCurrency', 'fee', 'tax', 'distributionAmountJpy', 'distributionAmountUsd',
  'mmfUsdUnitPrice', 'mmfFxRate', 'mmfJpyUnitPrice'
];
const fxFields = ['pair', 'action', 'quantity', 'rate', 'fee', 'realizedSwap', 'realizedPl', 'totalPl', 'conversionRate'];

function projection(fields) {
  return fields.map(field => "json_extract(doc_json, '$." + field + "') AS " + field).join(', ');
}

function trades(all, instrumentId) {
  const sql = 'SELECT symbol, source, trade_date_time AS tradeDateTime, ' + projection(tradeFields) +
    ' FROM transactions' + (instrumentId ? ' WHERE symbol = ?' : '') + ' ORDER BY trade_date_time, symbol, id';
  return all(sql, instrumentId ? [instrumentId] : []);
}

function inRange(date, query) {
  return date && (!query.from || date >= query.from) && (!query.to || date <= query.to);
}

function page(rows, { offset = 0, limit = 100 }) {
  const end = offset + limit;
  return { total: rows.length, nextOffset: end < rows.length ? end : null, rows: rows.slice(offset, end) };
}

async function transactions(db, all, query) {
  const { instrumentId, accountCategory } = query;
  const data = await trades(all, instrumentId);
  if (!accountCategory) {
    const fx = await all('SELECT trade_date_time AS tradeDateTime, ' + projection(fxFields) +
      ' FROM fx_trades' + (instrumentId ? " WHERE json_extract(doc_json, '$.pair') = ?" : '') +
      ' ORDER BY trade_date_time, id', instrumentId ? [instrumentId] : []);
    data.push(...fx.map(row => ({ ...row, assetType: 'FX', symbol: row.pair })));
  }
  const rows = [];
  for (const tx of data) {
    const date = transactionDateKey(tx);
    if (!inRange(date, query) || (accountCategory && tx.account !== accountCategory)) continue;
    const { tradeDate, tradeDateTime, symbol, code, account, source, ...fields } = tx;
    const row = { instrumentId: getSummarySymbol(tx), date, accountCategory: account || null };
    if (tx.pair || tx.assetType === 'GOLD') row.tradeDateTime = tradeDateTime;
    if (tx.assetType === 'US_STOCK') row.dateBasis = 'SBI_DOMESTIC_TRADE_DATE';
    for (const [key, value] of Object.entries(fields)) {
      if (value != null && value !== '') row[key] = value;
    }
    rows.push(row);
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return page(rows, query);
}

function position(row, accountCategory) {
  const usd = row.assetType === 'US_STOCK';
  const rate = row.latestFxRate ?? row.estimatedFxRate;
  const incomplete = row.incompletePosition;
  const value = incomplete || (usd && !(rate > 0)) ? null : row.marketValue;
  return {
    instrumentId: row.symbol, name: row.name, assetType: row.assetType, assetSubType: row.assetSubType || undefined,
    accountCategory, quantity: incomplete ? null : row.netQty,
    quantityUnit: row.assetType === 'GOLD' ? 'g' : row.assetType === 'FUND' ? 'units' : 'shares',
    marketValueJpy: value, pricePerUnit: row.latestPrice, priceDate: row.latestPriceDate || null, priceCurrency: row.latestPriceCurrency || null,
    priceBasis: row.latestPriceDateBasis || undefined,
    usdJpy: usd ? rate : undefined, fxDate: usd ? row.latestFxRateDate || null : undefined,
    estimatedFx: usd ? row.latestFxRate == null && rate != null : undefined,
    warning: row.warning || undefined
  };
}

async function holdings(db, all, query, gold) {
  const docs = gold.addGoldTransaction(await trades(all), await promisify(gold.findGoldHolding)(db));
  const assets = await promisify(loadSummaryAssets)(db, buildPortfolioSummary(docs));
  const grouped = query.groupBy === 'account' || query.accountCategory;
  const groups = grouped ? Map.groupBy(docs, tx => tx.account || null) : new Map([[undefined, docs]]);
  const rows = [];
  for (const [account, records] of groups) {
    if (query.accountCategory && account !== query.accountCategory) continue;
    for (const row of buildPortfolioSummary(records, assets)) {
      if (query.instrumentId && query.instrumentId !== row.symbol) continue;
      const holding = position(row, account);
      if (holding.quantity == null || Math.abs(holding.quantity) > 1e-7) rows.push(holding);
    }
  }
  const priced = rows.filter(row => row.marketValueJpy != null);
  const pricedValueJpy = Math.round(priced.reduce((sum, row) => sum + row.marketValueJpy, 0) * 100) / 100;
  return { reportDate: getReportDate(), pricedValueJpy, unpricedCount: rows.length - priced.length, rows };
}

async function history(db, all, query) {
  const { instrumentId, from, to, indicators } = query;
  const records = await all(
    "SELECT doc_json FROM price_history WHERE symbol = ? AND (price_date BETWEEN ? AND ? OR price_date NOT GLOB '????-??-??') ORDER BY price_date, source",
    [instrumentId, indicators ? '' : from, to]
  );
  const raw = records.map(row => JSON.parse(row.doc_json));
  const [meta] = await all('SELECT asset_type AS assetType FROM assets WHERE symbol = ?', [instrumentId]);
  const asset = { symbol: instrumentId, assetType: meta?.assetType || raw[0]?.assetType };
  const assets = await promisify(attachConfirmedStockSplits)(db, { [instrumentId]: asset });
  const history = Object.values(indexHistory(raw)[instrumentId] || {})
    .filter(row => row.date <= to && (indicators || row.date >= from))
    .filter(row => completedSession(row) && row.status !== 'ERROR' && row.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const adjusted = adjustDailyPrices(history, assets[instrumentId].stockSplits, getReportDate());
  const series = indicators ? buildTechnicalIndicatorSeries(asset, history) : [];
  const byDate = new Map(series.map(item => [item.date, item]));
  const rows = history.filter(row => inRange(row.date, query)).map(row => {
    const { date, open, high, low, close, volume, currency, source } = row;
    const day = { date, open, high, low, close, volume, currency, source };
    if (indicators === 'macd') day.macd = byDate.get(date)?.macd12_26_9 ?? null;
    if (indicators === 'all') {
      const { date: key, close: price, ...values } = byDate.get(date) || {};
      day.indicators = values;
    }
    return day;
  });
  const observed = new Set(rows.map(row => row.date));
  const checkSessions = ['STOCK', 'US_STOCK'].includes(asset.assetType) &&
    Date.parse(to) - Date.parse(from) <= 365 * 86400000 && to < '9999-12-31';
  const missingDates = checkSessions
    ? getExpectedDates(asset, history[0]?.source, from, to).filter(date => !observed.has(date))
    : null;
  return {
    instrumentId, priceUnit: asset.assetType ? getPriceUnit(asset) : null,
    splitAdjusted: adjusted, missingDates,
    calculationStart: indicators ? history[0]?.date || null : undefined,
    macdPeriods: indicators ? [12, 26, 9] : undefined,
    ...page(rows, query)
  };
}

module.exports = { holdings, transactions, history };
