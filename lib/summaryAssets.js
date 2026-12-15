var stockSplitStore = require('./stockSplitStore');
var makeUpdateDoc = require('./db').makeUpdateDoc;

function summaryRowsToAssetUpdates(rows) {
  return rows.map(function (row) {
    return {
      updateOne: {
        filter: { symbol: row.symbol },
        update: {
          $set: {
            symbol: row.symbol,
            assetType: row.assetType,
            assetSubType: row.assetSubType || '',
            code: row.code,
            name: row.name
          },
          $setOnInsert: {
            priceSource: row.assetSubType == 'MMF' ? 'IMPORTED' : row.assetType == 'STOCK' || row.assetType == 'US_STOCK' || row.assetType == 'GOLD' ? 'YAHOO_CHART' : 'MAPPED_URL',
            priceSourceUrl: '',
            latestPrice: null,
            latestPriceDate: '',
            latestPriceFetchedAt: '',
            priceFetchStatus: '',
            priceFetchError: '',
            priceHistoryFetchedAt: '',
            priceHistoryFetchStatus: '',
            priceHistoryFetchError: '',
            priceHistoryLatestDate: ''
          }
        },
        upsert: true
      }
    };
  });
}

function syncAssetsFromSummary(db, rows, callback) {
  var updates = summaryRowsToAssetUpdates(rows);
  if (updates.length === 0) {
    callback(null);
    return;
  }

  db.collection('assets').bulkWrite(updates, { ordered: false }, callback);
}

function loadSummaryAssets(db, rows, callback) {
  var symbols = rows.map(function (row) { return row.symbol; });
  if (symbols.length === 0) {
    callback(null, {});
    return;
  }

  db.collection('assets').find({ symbol: { $in: symbols } }).toArray(function (err, docs) {
    if (err) {
      callback(err);
      return;
    }

    var assetsBySymbol = Object.create(null);
    docs.forEach(function (doc) {
      assetsBySymbol[doc.symbol] = doc;
    });
    // Project the same metadata as a price refresh without writing on page views.
    summaryRowsToAssetUpdates(rows).forEach(function (operation) {
      var change = operation.updateOne;
      var symbol = change.filter.symbol;
      assetsBySymbol[symbol] = makeUpdateDoc(change.filter, change.update, assetsBySymbol[symbol]);
    });
    stockSplitStore.attachConfirmedStockSplits(db, assetsBySymbol, callback);
  });
}

module.exports = { loadSummaryAssets, syncAssetsFromSummary };
