const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbi-receipts-'));
process.env.SBI_PORTFOLIO_DB_PATH = path.join(dir, 'receipts.sqlite');
const { withDb } = require('../lib/db');

function open() {
  return new Promise((resolve, reject) => withDb((err, db, close) =>
    err ? reject(err) : resolve({ db, close })));
}

async function main() {
  const first = await open();
  const trade = { source: 'SBI', sourceHash: 'old', symbol: 'A', tradeDateTime: '2025-12-9T09:00:00',
    sourceFile: 'initial.csv', importedAt: new Date(), quantity: 1 };
  const late = { ...trade, sourceHash: 'late', symbol: 'B', tradeDateTime: '2025/9/30' };
  const initial = await first.db.saveImport('domestic', [trade]);
  assert.equal(initial.inserted, 1);
  first.close();

  const { db, close } = await open();
  try {
    const read = promisify(db.readImports);
    const replay = { ...trade, importedAt: new Date(0), sourceFile: 'another.csv' };
    const result = await db.saveImport('domestic', [replay, late, late]);
    assert.equal(result.inserted, 1);
    assert.equal(result.unchanged, 2);
    assert.equal(result.updated, 0);
    assert.equal(result.latest, '2025-12-09');
    assert.equal((await read(initial.id))[0].details, null);
    const details = JSON.parse((await read(result.id))[0].details);
    assert.deepEqual(details.map(item => item.symbol), ['B']);

    // A serialization failure midway through the file must roll back rows and status.
    const newTrade = { ...trade, sourceHash: 'new' };
    await assert.rejects(db.saveImport('domestic', [newTrade, { ...trade, quantity: 2n }]), /BigInt/);
    assert.equal(JSON.parse((await read(null))[0].summary).id, result.id);
    const changed = await db.saveImport('domestic', [newTrade, { ...trade, quantity: 2 }]);
    assert.equal(changed.updated, 1);
    assert.equal(changed.inserted, 1);
    const empty = await db.saveImport('fx', []);
    assert.equal(empty.total, 0);
    assert.equal(empty.latest, '');
    assert.equal((await read(null)).length, 2);
  } finally {
    close();
  }
}

main().then(() => console.log('Import receipt tests passed')).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
