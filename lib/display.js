const { transactionDateKey } = require('./dateDomains');
const numeric = new Intl.NumberFormat('en-US', { maximumFractionDigits: 10 });
const amount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 });

function number(value) {
  return Number.isFinite(value) ? numeric.format(value) : '—';
}

function money(value, currency = 'JPY', signed = false, unitPrice = false) {
  if (!Number.isFinite(value)) return '—';
  const sign = value < 0 ? '−' : signed && value > 0 ? '+' : '';
  const prefix = currency === 'JPY' ? '¥' : currency === 'USD' ? '$' : '';
  const suffix = !prefix && currency ? ' ' + currency : '';
  return sign + prefix + (unitPrice ? numeric : amount).format(Math.abs(value)) + suffix;
}

function percentage(value) {
  return Number.isFinite(value) ? percent.format(value) + '%' : '—';
}

function tradeDate(row) {
  return transactionDateKey(row) || row.tradeDate || row.tradeDateTime || '—';
}

module.exports = { number, money, percentage, tradeDate };
