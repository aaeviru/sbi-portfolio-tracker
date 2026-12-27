function findAllTransactions(db, callback) {
  db.collection('transactions').find().sort({ tradeDateTime: 1, symbol: 1 }).toArray(callback);
}

function findAllFxTrades(db, callback) {
  db.collection('fxTrades').find().sort({ tradeDateTime: 1 }).toArray(callback);
}

function mapPriceHistoryBySymbol(rows) {
  var grouped = {};
  (rows || []).forEach(function (row) {
    if (row && row.assetType == 'FUND' && row.source == 'YAHOO_FUND_HISTORY' &&
      !Object.prototype.hasOwnProperty.call(row, 'netAssetsBalance')) {
      return;
    }
    if (!grouped[row.symbol]) {
      grouped[row.symbol] = [];
    }
    grouped[row.symbol].push(row);
  });
  return grouped;
}

function findPriceHistoryBySymbols(db, symbols, callback) {
  if (symbols.length === 0) {
    callback(null, []);
    return;
  }
  db.collection('priceHistory').find({ symbol: { $in: symbols } }).toArray(callback);
}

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

function fxTrades(all, instrumentId) {
  return all('SELECT trade_date_time AS tradeDateTime, ' + projection(fxFields) +
    ' FROM fx_trades' + (instrumentId ? " WHERE json_extract(doc_json, '$.pair') = ?" : '') +
    ' ORDER BY trade_date_time, id', instrumentId ? [instrumentId] : []);
}

module.exports = {
  findAllTransactions, findAllFxTrades, mapPriceHistoryBySymbol, findPriceHistoryBySymbols,
  trades, fxTrades
};
