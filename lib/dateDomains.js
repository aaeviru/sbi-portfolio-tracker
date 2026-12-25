var calendars = require('./marketCalendars');

var REPORT_TIME_ZONE = 'Asia/Tokyo';
var US_MARKET_TIME_ZONE = 'America/New_York';

function isValidDate(value) {
  return value instanceof Date && !isNaN(value.getTime());
}

function toDate(value) {
  if (value === undefined || value === null) {
    return new Date();
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  return new Date(value);
}

function getDateTimeParts(value, timeZone) {
  var date = toDate(value);
  if (!isValidDate(date)) {
    return null;
  }

  var parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  var values = {};
  parts.forEach(function (part) {
    if (part.type != 'literal') {
      values[part.type] = part.value;
    }
  });
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second)
  };
}

function pad2(value) {
  return ('0' + value).slice(-2);
}

function formatDateInTimeZone(value, timeZone) {
  var parts = getDateTimeParts(value, timeZone);
  if (!parts) {
    return '';
  }
  return parts.year + '-' + pad2(parts.month) + '-' + pad2(parts.day);
}

function addDays(dateText, amount) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateText || ''))) {
    return '';
  }
  var date = new Date(dateText + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

// A calendar key for comparisons only. Never shift a CSV date through a timezone.
function dateOnlyKey(value) {
  const parts = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ]|$)/.exec(String(value || ''));
  if (!parts) return '';
  const key = parts[1] + '-' + pad2(parts[2]) + '-' + pad2(parts[3]);
  const date = new Date(key + 'T00:00:00Z');
  return isValidDate(date) && date.toISOString().slice(0, 10) === key ? key : '';
}

function transactionDateKey(tx) {
  return dateOnlyKey(tx.tradeDate) || dateOnlyKey(tx.tradeDateTime);
}

function getReportDate(now) {
  return formatDateInTimeZone(now, REPORT_TIME_ZONE);
}

function isSupportedTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timeZone }).format(new Date(0));
    return true;
  } catch (err) {
    return false;
  }
}

function getAssetTimeZone(asset, yahooMeta) {
  if (yahooMeta && yahooMeta.exchangeTimezoneName && isSupportedTimeZone(yahooMeta.exchangeTimezoneName)) {
    return yahooMeta.exchangeTimezoneName;
  }
  if (asset && asset.assetType == 'STOCK') {
    return REPORT_TIME_ZONE;
  }
  if (asset && (asset.assetType == 'US_STOCK' || asset.assetType == 'GOLD' || asset.assetType == 'FX')) {
    return US_MARKET_TIME_ZONE;
  }
  return REPORT_TIME_ZONE;
}

function getProviderDate(timestampSeconds, timeZone) {
  var timestamp = Number(timestampSeconds);
  if (!isFinite(timestamp)) {
    return '';
  }
  return formatDateInTimeZone(new Date(timestamp * 1000), timeZone || 'UTC');
}

function getLatestCompletedMarketDate(asset, now, yahooMeta) {
  var date = toDate(now);
  if (!isValidDate(date)) {
    return '';
  }
  if (!asset || asset.assetType === 'FUND') {
    return dateOnlyKey(asset && asset.latestPriceDate) || getReportDate(date);
  }

  const timeZone = getAssetTimeZone(asset, yahooMeta);
  const local = getDateTimeParts(date, timeZone);
  const localDate = formatDateInTimeZone(date, timeZone);
  const end = Number(yahooMeta?.currentTradingPeriod?.regular?.end);
  // A cached or upcoming session must not move today's cutoff. Only use
  // the provider's close (including an early close) for this local day.
  const hasClose = end > 0 && getProviderDate(end, timeZone) === localDate;
  const closeMinute = asset.assetType === 'STOCK' ? 15 * 60 + 30 : 16 * 60;
  const earlyClose = calendars.sessionOverride(asset, localDate) === '13:00';
  const localMinute = local.hour * 60 + local.minute;
  const closed = earlyClose ? localMinute >= 13 * 60 :
    hasClose ? date.getTime() >= end * 1000 : localMinute >= closeMinute;
  let candidate = closed ? localDate : addDays(localDate, -1);
  while (candidate && !calendars.isExpectedSession(asset, '', candidate)) {
    candidate = addDays(candidate, -1);
  }
  return candidate;
}

function getPriceDateLabel(asset) {
  if (asset && asset.assetSubType == 'MMF') {
    return 'Imported MMF price date';
  }
  if (asset && asset.assetType == 'STOCK') {
    return 'Tokyo price date';
  }
  if (asset && asset.assetType == 'US_STOCK') {
    return 'New York price date';
  }
  if (asset && asset.assetType == 'FUND') {
    return 'Fund published date';
  }
  if (asset && asset.assetType == 'GOLD') {
    return 'Gold price date';
  }
  return 'Price date';
}

module.exports = {
  REPORT_TIME_ZONE: REPORT_TIME_ZONE,
  US_MARKET_TIME_ZONE: US_MARKET_TIME_ZONE,
  addDays: addDays,
  formatDateInTimeZone: formatDateInTimeZone,
  getAssetTimeZone: getAssetTimeZone,
  getLatestCompletedMarketDate: getLatestCompletedMarketDate,
  getPriceDateLabel: getPriceDateLabel,
  getProviderDate: getProviderDate,
  getReportDate: getReportDate,
  dateOnlyKey: dateOnlyKey,
  transactionDateKey: transactionDateKey
};
