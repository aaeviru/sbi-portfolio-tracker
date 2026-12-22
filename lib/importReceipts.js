const { randomUUID } = require('node:crypto');
const { promisify, isDeepStrictEqual } = require('node:util');

const sources = {
  domestic: 'Japan · Stocks & funds',
  us: 'US stocks',
  fx: 'FX',
  dividends: 'Dividends & distributions'
};

function recordDate(doc) {
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ]|$)/.exec(doc.tradeDate || doc.tradeDateTime);
  return match ? [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-') : '';
}

function comparable({ importedAt, sourceFile, ...data }) {
  // Match SQLite's JSON representation (dates, undefined and non-finite values).
  return JSON.parse(JSON.stringify(data));
}

async function saveImport(db, config, kind, docs) {
  const run = promisify(db.run.bind(db));
  const get = promisify(db.get.bind(db));
  const added = [];
  const receipt = { id: randomUUID(), kind, latest: '', total: docs.length, updated: 0, unchanged: 0 };
  await run('BEGIN IMMEDIATE');
  try {
    for (const doc of docs) {
      const date = recordDate(doc);
      if (date > receipt.latest) receipt.latest = date;
      const [where, params] = config.keyWhere(doc);
      const row = await get('SELECT doc_json FROM ' + config.table + ' WHERE ' + where, params);
      if (!row) {
        await run(config.insertSql, config.insertParams(doc));
        added.push({
          date: kind === 'fx' ? doc.tradeDateTime : date, symbol: doc.pair || doc.symbol, name: doc.assetName,
          action: doc.action, quantity: doc.quantity, amount: doc.totalPl ?? doc.settlementAmount,
          currency: doc.settlementCurrency
        });
      } else {
        const existing = JSON.parse(row.doc_json);
        const next = { ...existing, ...doc };
        if (isDeepStrictEqual(comparable(existing), comparable(next))) receipt.unchanged++;
        else receipt.updated++;
        await run(config.updateSql, config.updateParams(next));
      }
    }
    added.sort((a, b) => b.date.localeCompare(a.date, 'en', { numeric: true }));
    receipt.inserted = added.length;
    receipt.completedAt = new Date().toISOString();
    await run('INSERT OR REPLACE INTO import_receipts(kind, id, summary, added) VALUES (?, ?, ?, ?)',
      [kind, receipt.id, JSON.stringify(receipt), JSON.stringify(added)]);
    await run('COMMIT');
    return receipt;
  } catch (error) {
    await run('ROLLBACK');
    throw error;
  }
}

module.exports = { sources, saveImport };
