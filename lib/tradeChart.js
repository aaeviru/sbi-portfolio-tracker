var technicalIndicators = require('./technicalIndicators');
var dateDomains = require('./dateDomains');
var calendars = require('./marketCalendars');
var stockSplits = require('./stockSplits');

function isNumber(value) {
  return typeof value == 'number' && !isNaN(value);
}

function isPositiveNumber(value) {
  return isNumber(value) && value > 0;
}

function getDisplaySymbol(tx) {
  if (tx.assetType == 'STOCK' && tx.code) {
    return 'TSE:' + String(tx.code).replace(/\.T$/, '');
  }
  return tx.symbol || tx.code || '';
}

function getChartPrice(tx) {
  if (isNumber(tx.price)) {
    return tx.price;
  }
  if (isNumber(tx.unitPrice)) {
    return tx.assetType == 'FUND' ? tx.unitPrice * 10000 : tx.unitPrice;
  }
  return null;
}

function getPriceUnit(tx) {
  if (tx.assetType == 'US_STOCK') {
    return 'USD/share';
  }
  if (tx.assetType == 'FUND') {
    return 'JPY/10,000 units';
  }
  if (tx.assetType == 'GOLD') {
    return 'JPY/gram';
  }
  return 'JPY/share';
}

function buildTradeChartData(transactions) {
  var assetsBySymbol = {};

  transactions.forEach(function (tx) {
    if (['STOCK', 'US_STOCK', 'FUND', 'GOLD'].indexOf(tx.assetType) < 0) {
      return;
    }
    if (tx.side != 'BUY' && tx.side != 'SELL') {
      return;
    }

    var price = getChartPrice(tx);
    var date = dateDomains.transactionDateKey(tx);
    if (!date || !isNumber(price)) {
      return;
    }

    var symbol = tx.symbol || tx.code || tx.assetName || 'UNKNOWN';
    if (!assetsBySymbol[symbol]) {
      assetsBySymbol[symbol] = {
        symbol: symbol,
        displaySymbol: getDisplaySymbol(tx),
        name: tx.assetName || symbol,
        assetType: tx.assetType,
        assetSubType: tx.assetSubType || '',
        priceUnit: getPriceUnit(tx),
        priceDateLabel: dateDomains.getPriceDateLabel(tx),
        points: []
      };
    }

    assetsBySymbol[symbol].points.push({
      date: date,
      marketDate: date,
      marketDateBasis: 'SBI_SOURCE_DATE',
      side: tx.side,
      price: price,
      quantity: isNumber(tx.quantity) ? tx.quantity : null,
      amount: isNumber(tx.settlementAmount) ? tx.settlementAmount : null,
      account: tx.account || ''
    });
  });

  return Object.keys(assetsBySymbol).map(function (symbol) {
    var asset = assetsBySymbol[symbol];
    asset.points.sort(function (a, b) {
      if (a.date < b.date) {
        return -1;
      }
      if (a.date > b.date) {
        return 1;
      }
      if (a.side < b.side) {
        return -1;
      }
      if (a.side > b.side) {
        return 1;
      }
      return 0;
    });
    asset.buyCount = asset.points.filter(function (point) { return point.side == 'BUY'; }).length;
    asset.sellCount = asset.points.filter(function (point) { return point.side == 'SELL'; }).length;
    asset.firstDate = asset.points[0] ? asset.points[0].date : '';
    asset.lastDate = asset.points[asset.points.length - 1] ? asset.points[asset.points.length - 1].date : '';
    return asset;
  }).sort(function (a, b) {
    return a.name.localeCompare(b.name) || a.displaySymbol.localeCompare(b.displaySymbol);
  });
}

function indexHistory(priceHistoryRows) {
  var rowsBySymbol = Object.create(null);

  priceHistoryRows.forEach(function (row) {
    if (isLegacyFundLatestSnapshotRow(row)) {
      return;
    }
    if (!rowsBySymbol[row.symbol]) {
      rowsBySymbol[row.symbol] = {};
    }
    var normalized = {
      date: dateDomains.dateOnlyKey(row.priceDate),
      open: isPositiveNumber(row.open) ? row.open : null,
      high: isPositiveNumber(row.high) ? row.high : null,
      low: isPositiveNumber(row.low) ? row.low : null,
      close: isPositiveNumber(row.close) ? row.close : null,
      volume: isNumber(row.volume) ? row.volume : null,
      currency: row.currency || '',
      source: row.source || '',
      status: row.status || '',
      error: row.error || '',
      fxRateDate: row.fxRateDate || '',
      sourceTimestamp: row.sourceTimestamp || '',
      sourceTimezone: row.sourceTimezone || '',
      dateBasis: row.dateBasis || '',
      sessionStatus: row.sessionStatus || '',
      fetchedAt: row.fetchedAt || '',
      sourcePriority: priceHistorySourcePriority(row.source || '')
    };
    if (!normalized.date || (!isNumber(normalized.close) && normalized.status != 'ERROR')) {
      return;
    }

    var existing = rowsBySymbol[row.symbol][normalized.date];
    if (shouldReplacePriceHistoryRow(existing, normalized)) {
      rowsBySymbol[row.symbol][normalized.date] = normalized;
    }
  });

  return rowsBySymbol;
}

function adjustDailyPrices(history, confirmedSplits, asOfDate) {
  var adjusted = false;
  history.forEach(function (row) {
    var factor = stockSplits.splitFactor(confirmedSplits, row.date, asOfDate);
    if (factor == 1) return;
    ['open', 'high', 'low', 'close'].forEach(function (key) {
      if (isPositiveNumber(row[key])) row[key] /= factor;
    });
    adjusted = true;
  });
  return adjusted;
}

function completedSession(row) {
  return row.sessionStatus != 'SNAPSHOT' && row.source.indexOf('_SNAPSHOT') < 0;
}

function attachPriceHistoryToTradeChartData(assets, priceHistoryRows, assetsBySymbol, asOfDate) {
  assetsBySymbol = assetsBySymbol || {};
  asOfDate = asOfDate || dateDomains.getReportDate();
  var rowsBySymbol = indexHistory(priceHistoryRows);
  assets.forEach(function (asset) {
    var rowsByDate = rowsBySymbol[asset.symbol] || {};
    asset.priceHistory = Object.keys(rowsByDate).map(function (date) {
      var row = rowsByDate[date];
      delete row.sourcePriority;
      delete row.fetchedAt;
      return row;
    }).sort(function (a, b) {
      if (a.date < b.date) {
        return -1;
      }
      if (a.date > b.date) {
        return 1;
      }
      return 0;
    });
    var confirmedSplits = asset.assetType == 'STOCK' && assetsBySymbol[asset.symbol]
      ? assetsBySymbol[asset.symbol].stockSplits || [] : [];
    asset.splitAdjusted = false;
    asset.points.forEach(function (point) {
      var factor = stockSplits.splitFactor(confirmedSplits, point.date, asOfDate);
      var originalPrice = isNumber(point.rawPrice) ? point.rawPrice : point.price;
      var originalQuantity = isNumber(point.rawQuantity) ? point.rawQuantity : point.quantity;
      if (factor != 1 || isNumber(point.rawPrice)) {
        point.rawPrice = originalPrice;
        point.rawQuantity = originalQuantity;
        point.price = originalPrice / factor;
        point.quantity = isNumber(originalQuantity) ? originalQuantity * factor : null;
        asset.splitAdjusted = asset.splitAdjusted || factor != 1;
      }
    });
    if (adjustDailyPrices(asset.priceHistory, confirmedSplits, asOfDate)) asset.splitAdjusted = true;
    asset.historyCount = asset.priceHistory.length;
    asset.historyFirstDate = asset.priceHistory[0] ? asset.priceHistory[0].date : '';
    asset.historyLastDate = asset.priceHistory[asset.priceHistory.length - 1] ? asset.priceHistory[asset.priceHistory.length - 1].date : '';
    var completedHistory = asset.priceHistory.filter(completedSession);
    if (asset.assetType == 'US_STOCK') {
      var marketDates = completedHistory.filter(function (row) {
        return isPositiveNumber(row.close) && row.status != 'ERROR' && calendars.isExpectedSession(asset, row.source, row.date);
      }).map(function (row) {
        return row.date;
      });
      asset.points.forEach(function (point) {
        var marketDate = findPreviousMarketDate(marketDates, point.date);
        point.marketDate = marketDate || point.date;
        point.marketDateBasis = marketDate ? 'PREVIOUS_US_MARKET_SESSION' : 'SBI_SOURCE_DATE';
      });
    }
    asset.completedHistoryCount = completedHistory.length;
    asset.completedHistoryFirstDate = completedHistory[0] ? completedHistory[0].date : '';
    asset.completedHistoryLastDate = completedHistory[completedHistory.length - 1] ? completedHistory[completedHistory.length - 1].date : '';
    asset.snapshotCount = asset.priceHistory.length - completedHistory.length;
    asset.technicalIndicatorSeries = technicalIndicators.buildTechnicalIndicatorSeries(asset, completedHistory);
    asset.technicalIndicators = technicalIndicators.buildTechnicalIndicators(asset, completedHistory);
  });

  return assets;
}

function findPreviousMarketDate(marketDates, sourceDate) {
  for (var index = marketDates.length - 1; index >= 0; index--) {
    if (marketDates[index] < sourceDate) {
      return marketDates[index];
    }
  }
  return '';
}

function sortTradeChartAssetsBySummaryRows(assets, summaryRows) {
  var orderBySymbol = {};
  (summaryRows || []).forEach(function (row, index) {
    orderBySymbol[row.symbol] = index;
  });

  return assets.sort(function (a, b) {
    var aOrder = Object.prototype.hasOwnProperty.call(orderBySymbol, a.symbol) ? orderBySymbol[a.symbol] : Number.MAX_SAFE_INTEGER;
    var bOrder = Object.prototype.hasOwnProperty.call(orderBySymbol, b.symbol) ? orderBySymbol[b.symbol] : Number.MAX_SAFE_INTEGER;
    if (aOrder != bOrder) {
      return aOrder - bOrder;
    }
    return (a.displaySymbol || '').localeCompare(b.displaySymbol || '');
  });
}

function isLegacyFundLatestSnapshotRow(row) {
  return row && row.assetType == 'FUND' && row.source == 'YAHOO_FUND_HISTORY' &&
    !Object.prototype.hasOwnProperty.call(row, 'netAssetsBalance');
}

function shouldReplacePriceHistoryRow(existing, candidate) {
  if (!existing) {
    return true;
  }
  if (completedSession(candidate) !== completedSession(existing)) return completedSession(candidate);
  if (candidate.sourcePriority > existing.sourcePriority) {
    return true;
  }
  if (candidate.sourcePriority < existing.sourcePriority) {
    return false;
  }
  if (candidate.fetchedAt && existing.fetchedAt) {
    return normalizeDateTime(candidate.fetchedAt) > normalizeDateTime(existing.fetchedAt);
  }
  return false;
}

function normalizeDateTime(value) {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return String(value || '');
}

function priceHistorySourcePriority(source) {
  if (source == 'YAHOO_CHART' || source == 'YAHOO_FUND_HISTORY' || source == 'YAHOO_GOLD_HISTORY') {
    return 3;
  }
  if (source == 'YAHOO_CHART_SNAPSHOT' || source == 'YAHOO_FUND_SNAPSHOT' || source == 'YAHOO_GOLD_SNAPSHOT' || source == 'FUND_MAPPING') {
    return 1;
  }
  return 0;
}

module.exports = {
  indexHistory, adjustDailyPrices, completedSession, getPriceUnit,
  buildTradeChartData: buildTradeChartData,
  attachPriceHistoryToTradeChartData: attachPriceHistoryToTradeChartData,
  sortTradeChartAssetsBySummaryRows: sortTradeChartAssetsBySummaryRows
};
