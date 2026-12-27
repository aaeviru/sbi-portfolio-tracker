const { promisify } = require('node:util');
const { findGoldHolding, addGoldTransaction } = require('./goldHolding');
const { findAllTransactions, trades, findPriceHistoryBySymbols, mapPriceHistoryBySymbol } = require('./portfolioRecords');
const { loadSummaryAssets } = require('./summaryAssets');
const { buildPortfolioSummary, buildPortfolioSummaryReport } = require('./portfolioSummary');

const readTransactions = promisify(findAllTransactions);
const readGold = promisify(findGoldHolding);
const readAssets = promisify(loadSummaryAssets);
const readPriceHistory = promisify(findPriceHistoryBySymbols);

async function preparePortfolio(db, loadTransactions) {
  const records = await loadTransactions();
  const goldHolding = await readGold(db);
  const transactions = addGoldTransaction(records, goldHolding);
  const initialRows = buildPortfolioSummary(transactions);
  const assets = await readAssets(db, initialRows);
  return { transactions, goldHolding, initialRows, assets };
}

async function readSummary(db) {
  const { transactions, goldHolding, initialRows, assets } = await preparePortfolio(db, () => readTransactions(db));
  const symbols = initialRows.map(row => row.symbol);
  const history = await readPriceHistory(db, symbols);
  const report = buildPortfolioSummaryReport(transactions, assets, mapPriceHistoryBySymbol(history));
  return { report, goldHolding };
}

async function readHoldings(db, all, { groupBy, accountCategory } = {}) {
  const { transactions, assets } = await preparePortfolio(db, () => trades(all));
  const grouped = groupBy === 'account' || accountCategory;
  const groups = grouped
    ? Map.groupBy(transactions, tx => tx.account || null)
    : [[undefined, transactions]];
  const positions = [];
  for (const [account, records] of groups) {
    if (accountCategory && account !== accountCategory) continue;
    for (const row of buildPortfolioSummary(records, assets)) {
      positions.push({ row, accountCategory: account });
    }
  }
  return positions;
}

module.exports = { readSummary, readHoldings };
