const { normalizeDate, isValidDateText } = require('./csvValues');

function findGoldHolding(db, callback) {
  db.collection('goldHoldings').findOne({ _id: 'gold' }, function (err, doc) {
    callback(err, doc || { _id: 'gold', grams: 0, buyAmount: 0 });
  });
}

function getGoldHoldingStartDate(goldHolding) {
  var dates = [];
  (goldHolding.rawRows || []).forEach(function (row) {
    var date = normalizeDate(row['約定日時'] || row['注文日時'] || row['受渡日']).slice(0, 10);
    if (isValidDateText(date)) {
      dates.push(date);
    }
  });

  var importedDate = normalizeDate(goldHolding.importedAt).slice(0, 10);
  if (isValidDateText(importedDate)) {
    dates.push(importedDate);
  }

  dates.sort();
  return dates[0] || '';
}

function makeGoldTransaction(goldHolding) {
  if (!goldHolding || !isFinite(goldHolding.grams) || goldHolding.grams <= 0) {
    return null;
  }

  var buyAmount = isFinite(goldHolding.buyAmount) ? goldHolding.buyAmount : 0;
  var tradeDate = getGoldHoldingStartDate(goldHolding);
  return {
    source: 'MANUAL',
    sourceFile: '',
    sourceHash: 'manual-gold',
    tradeDate: tradeDate,
    tradeTime: '09:00:00',
    tradeDateTime: tradeDate ? tradeDate + 'T09:00:00' : '',
    settlementDate: '',
    assetName: 'Gold',
    assetType: 'GOLD',
    code: '',
    market: '',
    symbol: 'GOLD_JPY',
    productCategory: '',
    orderType: '',
    side: 'BUY',
    action: 'Manual',
    account: '',
    taxCategory: '',
    quantity: goldHolding.grams,
    price: buyAmount / goldHolding.grams,
    unitPrice: buyAmount / goldHolding.grams,
    priceUnit: 'PER_GRAM',
    currency: 'JPY',
    settlementCurrency: 'JPY',
    fee: 0,
    tax: 0,
    settlementAmount: buyAmount
  };
}

function addGoldTransaction(transactions, goldHolding) {
  var hasDetailedGold = transactions.some(function (tx) {
    return tx.assetType == 'GOLD' && tx.source == 'SBI_GOLD';
  });
  if (hasDetailedGold) {
    return transactions;
  }

  var goldTransaction = makeGoldTransaction(goldHolding);
  if (goldTransaction) {
    return transactions.concat([goldTransaction]);
  }
  return transactions;
}

module.exports = { findGoldHolding, addGoldTransaction, getGoldHoldingStartDate };
