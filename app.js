var express = require('express');
var csrf = require('./lib/csrf');
var settings = require('./lib/settings');
var loginLimit = require('./lib/loginLimit');
var fs = require('fs');
var path = require('path')
var crypto = require('crypto');
var TextDecoder = require('util').TextDecoder;
var APP_VERSION = require('./package.json').version;
var buildPortfolioSummary = require('./lib/portfolioSummary').buildPortfolioSummary;
var buildPortfolioSummaryReport = require('./lib/portfolioSummary').buildPortfolioSummaryReport;
var combinedSummaryHistoryLib = require('./lib/combinedSummaryHistory');
var buildCombinedSummaryHistory = combinedSummaryHistoryLib.buildCombinedSummaryHistory;
var buildCombinedSummaryPeriodDetail = combinedSummaryHistoryLib.buildCombinedSummaryPeriodDetail;
var buildTradeChartData = require('./lib/tradeChart').buildTradeChartData;
var attachPriceHistoryToTradeChartData = require('./lib/tradeChart').attachPriceHistoryToTradeChartData;
var sortTradeChartAssetsBySummaryRows = require('./lib/tradeChart').sortTradeChartAssetsBySummaryRows;
const { withDb, DB_PATH } = require('./lib/db');
const { sources: importSources } = require('./lib/importReceipts');
const { allocationByAssetClass, buildDailyReportSnapshot } = require('./lib/dailyReport');
var dateDomains = require('./lib/dateDomains');
var marketCalendars = require('./lib/marketCalendars');
var historyCoverage = require('./lib/historyCoverage');
var stockSplitScan = require('./lib/stockSplitScan');
var { loadSummaryAssets, syncAssetsFromSummary } = require('./lib/summaryAssets');
var stockSplits = require('./lib/stockSplits');
var stockSplitActions = require('./lib/stockSplitActions');
var generateDailyReport = require('./lib/openaiReport').generateDailyReport;
var authConfiguration = require('./lib/authConfig');
var buildChatGptReportPrompt = require('./lib/openaiReport').buildChatGptReportPrompt;
var buildChineseChatGptReportPrompt = require('./lib/openaiReport').buildChineseChatGptReportPrompt;
var buildJapaneseChatGptReportPrompt = require('./lib/openaiReport').buildJapaneseChatGptReportPrompt;
const calendarSync = require('./lib/trackerCalendar');
marketCalendars.setSessionResolver(calendarSync.resolve);
var app = express();

var PORT = Number(process.env.PORT || 80);
var AUTH_COOKIE_NAME = 'sbi_auth';
var LOGIN_COOKIE_NAME = 'sbi_login';
var authConfig = null;
var JWT_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
var importSplitScanJob = { status: 'IDLE', queued: [], currentSymbol: '', results: [] };
var priceRefreshJob = {
  status: 'IDLE',
  startedAt: '',
  finishedAt: '',
  ok: 0,
  failed: 0,
  error: '',
  totalAssets: 0,
  processedAssets: 0,
  currentSymbol: '',
  historyRequests: 0,
  pendingSessions: 0,
  results: []
};
app.set('view engine', 'ejs');
app.set('trust proxy', authConfiguration.loadTrustedProxyIps(process.env.SBI_TRUSTED_PROXY_IPS));
app.locals.appVersion = APP_VERSION;
app.locals.display = require('./lib/display');
app.locals.changeClass = function (value) {
  return value < 0 ? 'negative' : value > 0 ? 'positive' : '';
};
app.disable('x-powered-by');
var securityHeaders = require('./lib/securityHeaders');
var activeHeaders;
function refreshSettings() {
  app.set('trust proxy', authConfiguration.loadTrustedProxyIps(settings.get('SBI_TRUSTED_PROXY_IPS')));
  activeHeaders = securityHeaders({
    NODE_ENV: process.env.NODE_ENV, SBI_LOCAL_ONLY: process.env.SBI_LOCAL_ONLY,
    SBI_HSTS_HOST: settings.get('SBI_HSTS_HOST')
  });
}

app.use(async function (req, res, next) {
  try {
    await settings.initialize();
    if (settings.get('SBI_CALENDAR_MODE') === 'official') await calendarSync.initialize();
    if (!activeHeaders) refreshSettings();
    res.locals.redGains = settings.get('SBI_GAIN_COLOR') === 'red';
    activeHeaders(req, res, next);
  } catch {
    res.status(503).send('Unable to load application settings.');
  }
});
app.use('/api/v1', require('./lib/portfolioApi')({ addGoldTransaction, findGoldHolding }));

app.get('/menu.css', function (req, res) {
  res.sendFile('menu.css', { root: path.join(__dirname, 'public') });
});
const bodyParser = require('body-parser')

app.use(
  bodyParser.urlencoded({
    extended: true
  })
)

app.use(bodyParser.json())

function getAuthConfig() {
  if (!authConfig) {
    authConfig = authConfiguration.loadAuthConfig(process.env);
  }
  return authConfig;
}

function base64UrlEncode(value) {
  return Buffer.from(value).toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(value) {
  value = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  while (value.length % 4) {
    value += '=';
  }
  return Buffer.from(value, 'base64').toString('utf8');
}

function signJwt(payload, secret) {
  var header = { alg: 'HS256', typ: 'JWT' };
  var encodedHeader = base64UrlEncode(JSON.stringify(header));
  var encodedPayload = base64UrlEncode(JSON.stringify(payload));
  var body = encodedHeader + '.' + encodedPayload;
  var signature = crypto.createHmac('sha256', secret).update(body).digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return body + '.' + signature;
}

function verifyJwt(token, secret) {
  var parts = String(token || '').split('.');
  if (parts.length != 3) {
    return null;
  }

  var body = parts[0] + '.' + parts[1];
  var expected = crypto.createHmac('sha256', secret).update(body).digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  var actual = parts[2];
  var expectedBuffer = Buffer.from(expected);
  var actualBuffer = Buffer.from(actual);
  if (expectedBuffer.length != actualBuffer.length || !crypto.timingSafeEqual(expectedBuffer, actualBuffer)) {
    return null;
  }

  try {
    var payload = JSON.parse(base64UrlDecode(parts[1]));
    if (payload.exp && Math.floor(Date.now() / 1000) > payload.exp) {
      return null;
    }
    return payload;
  } catch (err) {
    return null;
  }
}

function parseCookies(cookieHeader) {
  var cookies = Object.create(null);
  String(cookieHeader || '').split(';').forEach(function (part) {
    var index = part.indexOf('=');
    if (index < 0) {
      return;
    }
    var name = part.slice(0, index).trim();
    var value = part.slice(index + 1).trim();
    if (name) {
      cookies[name] = value;
    }
  });
  return cookies;
}

function makeAuthToken() {
  var now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: 'sbi-local-user',
    revision: settings.revision(),
    jti: crypto.randomBytes(16).toString('hex'),
    iat: now,
    exp: now + JWT_MAX_AGE_SECONDS
  }, getAuthConfig().jwtSecret);
}

function setCookie(req, res, name, token, maxAge) {
  var cookie = name + '=' + encodeURIComponent(token) +
    '; Max-Age=' + maxAge +
    '; Path=/' +
    '; HttpOnly' +
    '; SameSite=Lax' +
    (req.secure ? '; Secure' : '');
  res.append('Set-Cookie', cookie);
}

function normalizeNextPath(value) {
  value = String(value || '/summary');
  if (value.charAt(0) != '/' || value.indexOf('//') === 0) {
    return '/summary';
  }
  return value;
}

app.use(function (req, res, next) {
  res.set('Cache-Control', 'no-store');
  var cookies = parseCookies(req.headers.cookie);
  var secret = getAuthConfig().jwtSecret;
  var session = cookies[AUTH_COOKIE_NAME];
  var verified = verifyJwt(session, secret);
  if (verified && (verified.revision || '') === settings.revision()) {
    req.sessionRevision = settings.revision();
    req.authenticated = true;
    res.locals.csrfToken = csrf.token(session, secret);
  } else if (/^[a-f0-9]{64}$/.test(cookies[LOGIN_COOKIE_NAME])) {
    res.locals.csrfToken = csrf.token(cookies[LOGIN_COOKIE_NAME], secret);
  }
  next();
});

app.get('/login', function (req, res) {
  var nextPath = normalizeNextPath(req.query.next);
  if (req.authenticated) {
    return res.redirect(nextPath);
  }
  if (!res.locals.csrfToken) {
    var nonce = crypto.randomBytes(32).toString('hex');
    setCookie(req, res, LOGIN_COOKIE_NAME, nonce, 30 * 60);
    res.locals.csrfToken = csrf.token(nonce, getAuthConfig().jwtSecret);
  }
  res.render('login.ejs', {
    error: req.query.error || '',
    next: nextPath
  });
});

app.post('/login', csrf.protect, function (req, res) {
  var nextPath = normalizeNextPath(req.body.next);
  var result = loginLimit.check(req.ip, function () {
    if (typeof req.body.password !== 'string') return false;
    return settings.passwordMatches(req.body.password, getAuthConfig().password);
  });
  if (result.retryAfter) {
    res.set('Retry-After', String(result.retryAfter));
    return res.status(429).render('login.ejs', {
      error: 'Too many failed attempts. Try again in ' + result.retryAfter + ' seconds.',
      next: nextPath
    });
  }
  if (!result.ok) {
    return res.redirect('/login?error=' + encodeURIComponent('Invalid password') + '&next=' + encodeURIComponent(nextPath));
  }

  setCookie(req, res, AUTH_COOKIE_NAME, makeAuthToken(), JWT_MAX_AGE_SECONDS);
  setCookie(req, res, LOGIN_COOKIE_NAME, '', 0);
  res.redirect(nextPath);
});

app.use(function (req, res, next) {
  if (req.authenticated) return next();
  res.redirect('/login?next=' + encodeURIComponent(req.originalUrl || '/summary'));
});

app.post(['/import/sbi', '/import/fx', '/import/gold'], csrf.parseCsvUpload);
app.use(csrf.protect);

function renderSettings(res, error, saved, readToken = null) {
  res.render('settings.ejs', {
    fields: settings.describe(), readToken, error: error, saved: saved,
    hstsEnabled: process.env.NODE_ENV === 'production' && process.env.SBI_LOCAL_ONLY !== 'true'
  });
}

app.get('/calendar', async function (req, res) {
  await calendarSync.initialize();
  res.render('calendar.ejs', calendarSync.status(marketCalendars));
});

app.post('/calendar/refresh', async function (req, res) {
  if (settings.get('SBI_CALENDAR_MODE') === 'local') return res.sendStatus(409);
  try {
    await calendarSync.refresh(true);
    res.redirect(303, '/calendar');
  } catch {
    res.status(503).send('Could not save calendar results. Previous calendars are still in use.');
  }
});

app.get('/settings', function (req, res) {
  renderSettings(res, '', req.query.saved === '1');
});

app.post('/settings', async function (req, res) {
  var { name, action, value, currentPassword, confirmPassword } = req.body;
  if (typeof name !== 'string') return res.sendStatus(400);
  if (settings.protected(name)) {
    var result = loginLimit.check(req.ip, function () {
      return settings.passwordMatches(currentPassword, getAuthConfig().password);
    });
    if (result.retryAfter) return res.set('Retry-After', String(result.retryAfter)).sendStatus(429);
    if (!result.ok) return renderSettings(res.status(403), 'Check your current password.', false);
  }
  if (name === 'SBI_AUTH_PASSWORD' && action === 'save' && value !== confirmPassword) {
    return renderSettings(res.status(400), 'The new passwords must match.', false);
  }
  try {
    const token = await settings.save(name, action, value, getAuthConfig(), req.sessionRevision);
    if (token) return renderSettings(res, '', false, token);
    refreshSettings();
    if (name === 'SBI_CALENDAR_MODE') {
      if (settings.get(name) === 'local') calendarSync.cancel();
      else if (require.main === module) calendarSync.checkDue();
    }
  } catch (err) {
    return renderSettings(res.status(400), err.code ? 'Unable to save this setting.' : err.message, false);
  }
  if (name === 'SBI_AUTH_PASSWORD') {
    setCookie(req, res, AUTH_COOKIE_NAME, '', 0);
    return res.redirect(303, '/login?next=/settings');
  }
  res.redirect(303, '/settings?saved=1#' + name);
});

app.post('/logout', function (req, res) {
  setCookie(req, res, AUTH_COOKIE_NAME, '', 0);
  res.redirect('/login');
});

function parseCsvLine(line) {
  var values = [];
  var current = '';
  var quoted = false;

  for (var i = 0; i < line.length; i++) {
    var c = line[i];
    var next = line[i + 1];

    if (c == '"' && quoted && next == '"') {
      current += '"';
      i++;
    } else if (c == '"') {
      quoted = !quoted;
    } else if (c == ',' && !quoted) {
      values.push(current);
      current = '';
    } else {
      current += c;
    }
  }

  values.push(current);
  return values;
}

function cleanCsvValue(value) {
  if (value == null) {
    return '';
  }

  value = String(value).trim();
  if (value == '--') {
    return '';
  }
  return value;
}

function normalizeFundAssetName(name) {
  name = cleanCsvValue(name);
  if (!name) {
    return '';
  }

  if (/ＳＢＩ岡三・ＵＳドル・マネー・マーケット・ファンド/.test(name)) {
    return name.replace(/（米ドル）$/, '');
  }

  return name;
}

function normalizeAssetName(row) {
  if (!row) {
    return '';
  }
  if (row.assetType == 'FUND' || isFundLikeName(row.assetName) || isMmfProduct(row)) {
    return normalizeFundAssetName(row.assetName);
  }
  return cleanCsvValue(row.assetName);
}

function isNumber(value) {
  return typeof value == 'number' && !isNaN(value);
}

function parseNumber(value) {
  value = cleanCsvValue(value).replace(/,/g, '');
  value = value.replace(/円|¥|USD|USドル|g/g, '');
  if (value === '') {
    return null;
  }

  var parsed = Number(value);
  return isNaN(parsed) ? null : parsed;
}

function parseSbiMmfPrice(value) {
  value = cleanCsvValue(value).replace(/,/g, '');
  var match = value.match(/([0-9]+(?:\.[0-9]+)?)\s*(?:USD|USドル)\s*\(([0-9]+(?:\.[0-9]+)?)\s*円\)/i);
  if (!match) {
    return null;
  }

  var usdUnitPrice = Number(match[1]);
  var fxRate = Number(match[2]);
  if (!isFinite(usdUnitPrice) || !isFinite(fxRate)) {
    return null;
  }

  return {
    usdUnitPrice: usdUnitPrice,
    fxRate: fxRate,
    jpyUnitPrice: Math.round(usdUnitPrice * fxRate * 100000000) / 100000000
  };
}

function detectMoneyCurrency(value, fallback) {
  value = cleanCsvValue(value);
  if (/USD|USドル/i.test(value)) {
    return 'USD';
  }
  if (/円|¥/.test(value)) {
    return 'JPY';
  }
  return fallback || 'JPY';
}

function normalizeDate(value) {
  value = cleanCsvValue(value);
  if (!value) {
    return '';
  }

  return value.replace(/\//g, '-');
}

function getLocalIsoDate(date) {
  return getReportDate(date);
}

function normalizeDateTime(value) {
  value = normalizeDate(value);
  if (!value) {
    return '';
  }

  return value.replace(' ', 'T');
}

function normalizeSide(action) {
  if (action.indexOf('買') >= 0) {
    return 'BUY';
  }
  if (action.indexOf('売') >= 0 || action.indexOf('解約') >= 0) {
    return 'SELL';
  }
  return 'OTHER';
}

function normalizeAssetType(row) {
  if (row.productCategory && row.productCategory.indexOf('米国株') >= 0) {
    return 'US_STOCK';
  }
  if (isMmfProduct(row) || cleanCsvValue(row.action).indexOf('投信') >= 0 || isFundLikeName(row.assetName)) {
    return 'FUND';
  }
  if (row.code) {
    return 'STOCK';
  }
  return 'UNKNOWN';
}

function isFundLikeName(name) {
  name = cleanCsvValue(name);
  return /投資信託|ファンド|ＭＭＦ|MMF|マネー・マーケット/.test(name);
}

function isMmfProduct(row) {
  row = row || {};
  return /外貨建ＭＭＦ|外貨建MMF|ＭＭＦ|MMF|マネー・マーケット/.test(cleanCsvValue(row.productCategory) + ' ' + cleanCsvValue(row.assetName));
}

function normalizeStockCode(code) {
  code = cleanCsvValue(code).toUpperCase();
  var alphaCode = code.match(/^([0-9]{3}[A-Z])/);
  if (alphaCode) {
    return alphaCode[1];
  }
  return code;
}

function makeSymbol(row) {
  if (row.assetType == 'US_STOCK' && row.code) {
    return row.code;
  }
  if (row.assetType == 'STOCK' && row.code) {
    return normalizeStockCode(row.code) + '.T';
  }

  return 'FUND:' + normalizeAssetName(row);
}

function makeTradeTime(side) {
  if (side == 'BUY') {
    return '09:00:00';
  }
  if (side == 'SELL') {
    return '15:00:00';
  }
  return '12:00:00';
}

function parseDistributionSecurityName(productCategory, value) {
  value = cleanCsvValue(value);
  productCategory = cleanCsvValue(productCategory);

  if (productCategory.indexOf('国内株式') >= 0) {
    var stockMatch = value.match(/^(.+)\s+([0-9]{3,4}[A-Z]?)$/i);
    if (stockMatch) {
      return {
        assetName: cleanCsvValue(stockMatch[1]),
        code: normalizeStockCode(stockMatch[2])
      };
    }
  }

  if (productCategory.indexOf('米国株') >= 0) {
    var usMatch = value.match(/^(.+)\s+([A-Z][A-Z0-9.\-]{0,9})$/);
    if (usMatch) {
      return {
        assetName: cleanCsvValue(usMatch[1]),
        code: cleanCsvValue(usMatch[2]).toUpperCase()
      };
    }
  }

  return {
    assetName: value,
    code: ''
  };
}

function findSbiDistributionHeaderIndex(lines) {
  for (var i = 0; i < lines.length; i++) {
    var headers = parseCsvLine(lines[i]).map(cleanCsvValue);
    if (headers[0] == '受渡日' && headers[1] == '口座' && headers[2] == '商品' && headers[3] == '銘柄名' && headers[4] == '数量') {
      return i;
    }
  }
  return -1;
}

function decodeSbiCsv(buffer) {
  return new TextDecoder('shift_jis').decode(buffer);
}

function parseSbiDistributionText(text, sourceFile) {
  var lines = text.split(/\r?\n/);
  var headerIndex = findSbiDistributionHeaderIndex(lines);
  if (headerIndex < 0) {
    throw new Error('SBI distribution CSV header was not found.');
  }

  var headers = parseCsvLine(lines[headerIndex]).map(cleanCsvValue);
  var importedAt = new Date();
  var docs = [];

  for (var i = headerIndex + 1; i < lines.length; i++) {
    var line = lines[i];
    if (!line || !line.trim()) {
      continue;
    }

    var columns = parseCsvLine(line);
    if (columns.length < headers.length) {
      continue;
    }

    var raw = {};
    for (var j = 0; j < headers.length; j++) {
      raw[headers[j]] = cleanCsvValue(columns[j]);
    }

    var productCategory = raw['商品'];
    var parsedName = parseDistributionSecurityName(productCategory, raw['銘柄名']);
    var amountJpy = parseNumber(raw['受取額(税引後・円)']);
    var amountUsd = parseNumber(raw['受取額(税引後・USD)']);
    var row = {
      tradeDate: normalizeDate(raw['受渡日']),
      settlementDate: normalizeDate(raw['受渡日']),
      productCategory: productCategory,
      assetName: parsedName.assetName,
      code: parsedName.code,
      action: productCategory.indexOf('株式') >= 0 ? '配当金' : '分配金',
      account: raw['口座'],
      quantity: parseNumber(raw['数量']),
      price: null,
      fee: 0,
      tax: 0,
      distributionAmountJpy: amountJpy,
      distributionAmountUsd: amountUsd,
      settlementAmount: amountJpy != null ? amountJpy : amountUsd,
      currency: amountJpy != null ? 'JPY' : 'USD',
      settlementCurrency: amountJpy != null ? 'JPY' : 'USD'
    };

    row.assetType = normalizeAssetType(row);
    row.assetSubType = isMmfProduct(row) ? 'MMF' : '';
    row.sourceAssetName = row.assetName;
    row.assetName = normalizeAssetName(row);
    row.symbol = makeSymbol(row);
    row.side = row.assetType == 'FUND' ? 'DISTRIBUTION' : 'DIVIDEND';
    row.tradeTime = makeTradeTime(row.side);
    row.tradeDateTime = row.tradeDate ? row.tradeDate + 'T' + row.tradeTime : '';
    row.priceUnit = '';
    row.unitPrice = null;

    var hashSource = [
      row.tradeDate,
      row.productCategory,
      row.account,
      row.sourceAssetName,
      row.code,
      row.quantity,
      row.settlementAmount,
      row.settlementCurrency
    ].join('|');

    docs.push({
      source: 'SBI_DISTRIBUTION',
      sourceFile: sourceFile,
      sourceHash: crypto.createHash('sha1').update(hashSource).digest('hex'),
      importedAt: importedAt,
      tradeDate: row.tradeDate,
      tradeTime: row.tradeTime,
      tradeDateTime: row.tradeDateTime,
      settlementDate: row.settlementDate,
      productCategory: row.productCategory,
      assetName: row.assetName,
      assetType: row.assetType,
      assetSubType: row.assetSubType,
      code: row.code,
      symbol: row.symbol,
      action: row.action,
      side: row.side,
      account: row.account,
      quantity: row.quantity,
      price: row.price,
      unitPrice: row.unitPrice,
      priceUnit: row.priceUnit,
      currency: row.currency,
      settlementCurrency: row.settlementCurrency,
      distributionAmountJpy: row.distributionAmountJpy,
      distributionAmountUsd: row.distributionAmountUsd,
      settlementAmount: row.settlementAmount,
      fee: row.fee,
      tax: row.tax
    });
  }

  return docs;
}

function parseSbiDistributionCsv(buffer, sourceFile) {
  return parseSbiDistributionText(decodeSbiCsv(buffer), sourceFile);
}

function parseSbiCsv(buffer, sourceFile) {
  return parseSbiUpload(buffer, sourceFile).docs;
}

function parseSbiUpload(buffer, sourceFile) {
  var text = decodeSbiCsv(buffer);
  var lines = text.split(/\r?\n/);
  var headerIndex = -1;
  var parser = 'DOMESTIC';

  if (findSbiDistributionHeaderIndex(lines) >= 0) {
    return { kind: 'dividends', docs: parseSbiDistributionText(text, sourceFile) };
  }

  for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('約定日,銘柄,銘柄コード') === 0) {
      headerIndex = i;
      break;
    }
    if (lines[i].indexOf('"国内約定日","銘柄","銘柄コード"') === 0 || lines[i].indexOf('国内約定日,銘柄,銘柄コード') === 0) {
      headerIndex = i;
      parser = 'FOREIGN_STOCK';
      break;
    }
  }

  if (headerIndex < 0) {
    throw new Error('SBI CSV header was not found.');
  }

  var headers = parseCsvLine(lines[headerIndex]).map(cleanCsvValue);
  var importedAt = new Date();
  var docs = [];

  for (var lineIndex = headerIndex + 1; lineIndex < lines.length; lineIndex++) {
    var line = lines[lineIndex].trim();
    if (!line) {
      continue;
    }

    var columns = parseCsvLine(line);
    if (columns.length < headers.length) {
      continue;
    }

    var raw = {};
    headers.forEach(function (header, index) {
      raw[header] = cleanCsvValue(columns[index]);
    });

    var row;
    if (parser == 'FOREIGN_STOCK') {
      row = {
        tradeDate: normalizeDate(raw['国内約定日']),
        assetName: raw['銘柄'],
        code: cleanCsvValue(raw['銘柄コード']).toUpperCase(),
        market: raw['市場'],
        productCategory: raw['商品区分'],
        orderType: raw['注文種別'],
        action: raw['取引'],
        term: '',
        account: raw['預り区分'],
        taxCategory: '',
        quantity: parseNumber(raw['約定数量']),
        price: parseNumber(raw['約定単価']),
        fee: 0,
        tax: 0,
        settlementDate: normalizeDate(raw['国内受渡日']),
        settlementAmount: parseNumber(raw['受渡金額/決済損益']),
        currency: 'USD',
        settlementCurrency: detectMoneyCurrency(raw['受渡金額/決済損益'], 'USD')
      };
    } else {
      row = {
        tradeDate: normalizeDate(raw['約定日']),
        assetName: raw['銘柄'],
        code: normalizeStockCode(raw['銘柄コード']),
        market: raw['市場'],
        action: raw['取引'],
        term: raw['期限'],
        account: raw['預り'],
        taxCategory: raw['課税'],
        quantity: parseNumber(raw['約定数量']),
        price: parseNumber(raw['約定単価']),
        fee: parseNumber(raw['手数料/諸経費等']) || 0,
        tax: parseNumber(raw['税額']) || 0,
        settlementDate: normalizeDate(raw['受渡日']),
        settlementAmount: parseNumber(raw['受渡金額/決済損益']),
        currency: 'JPY',
        settlementCurrency: 'JPY'
      };
    }

    row.side = normalizeSide(row.action);
    var sourceHashPrice = row.price;
    row.assetType = normalizeAssetType(row);
    row.assetSubType = isMmfProduct(row) ? 'MMF' : '';
    row.sourceAssetName = row.assetName;
    row.assetName = normalizeAssetName(row);
    if (row.assetSubType == 'MMF') {
      var mmfPrice = parseSbiMmfPrice(parser == 'FOREIGN_STOCK' ? raw['約定単価'] : raw['約定単価']);
      if (mmfPrice) {
        row.mmfUsdUnitPrice = mmfPrice.usdUnitPrice;
        row.mmfFxRate = mmfPrice.fxRate;
        row.mmfJpyUnitPrice = mmfPrice.jpyUnitPrice;
      }
    }
    row.symbol = makeSymbol(row);
    row.tradeTime = makeTradeTime(row.side);
    row.tradeDateTime = row.tradeDate ? row.tradeDate + 'T' + row.tradeTime : '';
    row.priceUnit = row.assetType == 'FUND' ? 'PER_10000_UNITS' : 'PER_SHARE';
    row.unitPrice = row.assetType == 'FUND' && row.price != null ? row.price / 10000 : row.price;
    if (row.assetSubType == 'MMF') {
      if (isNumber(row.settlementAmount) && isNumber(row.quantity) && row.quantity > 0) {
        row.unitPrice = Math.round(Math.abs(row.settlementAmount) / row.quantity * 100000000) / 100000000;
      } else if (isNumber(row.mmfJpyUnitPrice)) {
        row.unitPrice = row.mmfJpyUnitPrice;
      }
      row.price = isNumber(row.unitPrice) ? Math.round(row.unitPrice * 10000 * 10000) / 10000 : row.price;
      row.priceUnit = 'PER_10000_UNITS';
    }

    var hashSource = [
      row.tradeDate,
      row.sourceAssetName,
      row.code,
      row.action,
      row.quantity,
      sourceHashPrice,
      row.settlementDate,
      row.settlementAmount
    ].join('|');

    docs.push({
      source: 'SBI',
      sourceFile: sourceFile,
      sourceHash: crypto.createHash('sha1').update(hashSource).digest('hex'),
      importedAt: importedAt,
      raw: raw,
      tradeDate: row.tradeDate,
      tradeTime: row.tradeTime,
      tradeDateTime: row.tradeDateTime,
      settlementDate: row.settlementDate,
      assetName: row.assetName,
      assetType: row.assetType,
      assetSubType: row.assetSubType,
      code: row.code,
      market: row.market,
      symbol: row.symbol,
      productCategory: row.productCategory || '',
      orderType: row.orderType || '',
      side: row.side,
      action: row.action,
      account: row.account,
      taxCategory: row.taxCategory,
      quantity: row.quantity,
      price: row.price,
      unitPrice: row.unitPrice,
      priceUnit: row.priceUnit,
      currency: row.currency,
      settlementCurrency: row.settlementCurrency,
      mmfUsdUnitPrice: row.mmfUsdUnitPrice,
      mmfFxRate: row.mmfFxRate,
      mmfJpyUnitPrice: row.mmfJpyUnitPrice,
      fee: row.fee,
      tax: row.tax,
      settlementAmount: row.settlementAmount
    });
  }

  docs.sort(function (a, b) {
    if (a.tradeDateTime < b.tradeDateTime) {
      return -1;
    }
    if (a.tradeDateTime > b.tradeDateTime) {
      return 1;
    }
    if (a.symbol < b.symbol) {
      return -1;
    }
    if (a.symbol > b.symbol) {
      return 1;
    }
    return 0;
  });

  return { kind: parser === 'FOREIGN_STOCK' ? 'us' : 'domestic', docs };
}

function parseFxCsv(buffer, sourceFile) {
  var text = decodeSbiCsv(buffer);
  var lines = text.split(/\r?\n/);
  var headerIndex = -1;

  for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('注文番号,約定日,建玉番号,通貨ペア') === 0) {
      headerIndex = i;
      break;
    }
  }

  if (headerIndex < 0) {
    throw new Error('FX CSV header was not found.');
  }

  var headers = parseCsvLine(lines[headerIndex]).map(cleanCsvValue);
  var importedAt = new Date();
  var docs = [];

  for (var lineIndex = headerIndex + 1; lineIndex < lines.length; lineIndex++) {
    var line = lines[lineIndex].trim();
    if (!line) {
      continue;
    }

    var columns = parseCsvLine(line);
    if (columns.length < headers.length) {
      continue;
    }

    var raw = {};
    headers.forEach(function (header, index) {
      raw[header] = cleanCsvValue(columns[index]);
    });

    var tradeDateTime = normalizeDate(raw['約定日']);
    var hashSource = [
      raw['注文番号'],
      raw['約定日'],
      raw['建玉番号'],
      raw['通貨ペア'],
      raw['取引'],
      raw['数量'],
      raw['決済価格(建単価)'],
      raw['合計損益']
    ].join('|');

    docs.push({
      source: 'SBI_FX',
      sourceFile: sourceFile,
      sourceHash: crypto.createHash('sha1').update(hashSource).digest('hex'),
      importedAt: importedAt,
      raw: raw,
      orderId: raw['注文番号'],
      positionId: raw['建玉番号'],
      tradeDateTime: tradeDateTime,
      pair: raw['通貨ペア'],
      action: raw['取引'],
      quantity: parseNumber(raw['数量']),
      rate: parseNumber(raw['決済価格(建単価)']),
      conversionRate: parseNumber(raw['換算レート']),
      fee: parseNumber(raw['手数料']) || 0,
      realizedSwap: parseNumber(raw['実現スワップ']) || 0,
      realizedPl: parseNumber(raw['実現損益']) || 0,
      totalPl: parseNumber(raw['合計損益']) || 0
    });
  }

  docs.sort(function (a, b) {
    if (a.tradeDateTime < b.tradeDateTime) {
      return -1;
    }
    if (a.tradeDateTime > b.tradeDateTime) {
      return 1;
    }
    return 0;
  });

  return docs;
}

function parseGoldCsv(buffer, sourceFile) {
  var text = buffer.toString('utf8');
  if (text.indexOf('受付番号') < 0) {
    text = decodeSbiCsv(buffer);
  }
  text = text.replace(/^\uFEFF/, '');
  var lines = text.split(/\r?\n/);
  var headerIndex = -1;

  for (var i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('"受付番号","注文日時","注文状況","商品","取引種別"') === 0 ||
      lines[i].indexOf('受付番号,注文日時,注文状況,商品,取引種別') === 0) {
      headerIndex = i;
      break;
    }
  }

  if (headerIndex < 0) {
    throw new Error('Gold CSV header was not found.');
  }

  var headers = parseCsvLine(lines[headerIndex]).map(cleanCsvValue);
  var rows = [];
  var docs = [];
  var grams = 0;
  var buyAmount = 0;
  var importedAt = new Date();

  for (var lineIndex = headerIndex + 1; lineIndex < lines.length; lineIndex++) {
    var line = lines[lineIndex].trim();
    if (!line) {
      continue;
    }

    var columns = parseCsvLine(line);
    if (columns.length < headers.length) {
      continue;
    }

    var raw = {};
    headers.forEach(function (header, index) {
      raw[header] = cleanCsvValue(columns[index]);
    });

    if (raw['注文状況'] != '全約定' || raw['商品'] != '金') {
      continue;
    }

    var quantity = parseNumber(raw['約定数量']);
    var amount = parseNumber(raw['約定金額']);
    var fee = parseNumber(raw['手数料 (税込)']) || 0;
    if (!isFinite(quantity) || quantity <= 0 || !isFinite(amount)) {
      continue;
    }

    var side = raw['取引種別'].indexOf('買付') >= 0 ? 'BUY' : raw['取引種別'].indexOf('売') >= 0 ? 'SELL' : 'OTHER';
    if (side != 'BUY' && side != 'SELL') {
      continue;
    }

    var tradeDateTime = normalizeDateTime(raw['約定日時'] || raw['注文日時']);
    var tradeDate = tradeDateTime.slice(0, 10);
    var sourceHash = crypto.createHash('sha1')
      .update([
        raw['受付番号'],
        raw['約定日時'],
        raw['取引種別'],
        raw['約定数量'],
        raw['約定金額']
      ].join('|'))
      .digest('hex');
    var settlementAmount = side == 'BUY' ? amount + fee : Math.max(0, amount - fee);
    var price = parseNumber(raw['約定価格/g'] || raw['注文価格/g']);

    if (side == 'BUY') {
      grams += quantity;
      buyAmount += amount + fee;
    } else {
      grams -= quantity;
      buyAmount -= settlementAmount;
    }

    rows.push(raw);
    docs.push({
      source: 'SBI_GOLD',
      sourceHash: sourceHash,
      sourceFile: sourceFile,
      importedAt: importedAt,
      raw: raw,
      tradeDate: tradeDate,
      tradeTime: tradeDateTime.indexOf('T') >= 0 ? tradeDateTime.split('T')[1] : '',
      tradeDateTime: tradeDateTime,
      settlementDate: normalizeDate(raw['受渡日']),
      assetName: 'Gold',
      assetType: 'GOLD',
      code: '',
      market: '',
      symbol: 'GOLD_JPY',
      productCategory: '金',
      orderType: raw['取引種別'],
      side: side,
      action: raw['取引種別'],
      account: '',
      taxCategory: '',
      quantity: quantity,
      price: isFinite(price) ? price : amount / quantity,
      unitPrice: isFinite(price) ? price : amount / quantity,
      priceUnit: 'PER_GRAM',
      currency: 'JPY',
      settlementCurrency: 'JPY',
      fee: fee,
      tax: 0,
      settlementAmount: settlementAmount
    });
  }

  return {
    _id: 'gold',
    source: 'SBI_GOLD',
    sourceFile: sourceFile,
    importedAt: importedAt,
    grams: Math.round(grams * 10000) / 10000,
    buyAmount: Math.round(buyAmount),
    rowCount: rows.length,
    rawRows: rows,
    transactions: docs
  };
}

function importTransactions(db, docs, callback) {
  var collection = db.collection('transactions');
  var inserted = 0;
  var updated = 0;
  var pending = docs.length;

  if (pending === 0) {
    callback(null, { inserted: 0, updated: 0, total: 0 });
    return;
  }

  docs.forEach(function (doc) {
    collection.updateOne(
      { source: doc.source, sourceHash: doc.sourceHash },
      { $set: doc },
      { upsert: true },
      function (err, result) {
        if (err) {
          callback(err);
          callback = function () { };
          return;
        }

        if (result.upsertedCount) {
          inserted += result.upsertedCount;
        } else if (result.modifiedCount) {
          updated += result.modifiedCount;
        }

        pending--;
        if (pending === 0) {
          callback(null, { inserted: inserted, updated: updated, total: docs.length });
        }
      }
    );
  });
}

function importFxTrades(db, docs, callback) {
  var collection = db.collection('fxTrades');
  var inserted = 0;
  var updated = 0;
  var pending = docs.length;

  if (pending === 0) {
    callback(null, { inserted: 0, updated: 0, total: 0 });
    return;
  }

  docs.forEach(function (doc) {
    collection.updateOne(
      { source: doc.source, sourceHash: doc.sourceHash },
      { $set: doc },
      { upsert: true },
      function (err, result) {
        if (err) {
          callback(err);
          callback = function () { };
          return;
        }

        if (result.upsertedCount) {
          inserted += result.upsertedCount;
        } else if (result.modifiedCount) {
          updated += result.modifiedCount;
        }

        pending--;
        if (pending === 0) {
          callback(null, { inserted: inserted, updated: updated, total: docs.length });
        }
      }
    );
  });
}

function importGoldHolding(db, holding, callback) {
  db.collection('goldHoldings').updateOne(
    { _id: 'gold' },
    {
      $set: {
        source: holding.source,
        sourceFile: holding.sourceFile,
        importedAt: holding.importedAt,
        grams: holding.grams,
        buyAmount: holding.buyAmount,
        rowCount: holding.rowCount,
        rawRows: holding.rawRows,
        updatedAt: new Date()
      }
    },
    { upsert: true },
    function (err, result) {
      if (err) {
        callback(err);
        return;
      }

      callback(null, {
        inserted: result.upsertedCount || 0,
        updated: result.modifiedCount || result.matchedCount || 0,
        total: holding.rowCount
      });
    }
  );
}

function findAllFxTrades(db, callback) {
  db.collection('fxTrades').find().sort({ tradeDateTime: 1 }).toArray(function (err, docs) {
    callback(err, docs);
  });
}

function buildFxSummary(trades) {
  var byPair = {};
  trades.forEach(function (trade) {
    if (!byPair[trade.pair]) {
      byPair[trade.pair] = {
        pair: trade.pair,
        txCount: 0,
        openQty: 0,
        settlementQty: 0,
        deliveryQty: 0,
        realizedSwap: 0,
        realizedPl: 0,
        totalPl: 0
      };
    }

    var row = byPair[trade.pair];
    row.txCount++;
    if (trade.action == '新規買') {
      row.openQty += trade.quantity || 0;
    } else if (trade.action == '決済売') {
      row.settlementQty += trade.quantity || 0;
    } else if (trade.action == '現引') {
      row.deliveryQty += trade.quantity || 0;
    }
    row.realizedSwap += trade.realizedSwap || 0;
    row.realizedPl += trade.realizedPl || 0;
    row.totalPl += trade.totalPl || 0;
  });

  var rows = Object.keys(byPair).map(function (pair) {
    var row = byPair[pair];
    row.realizedSwap = Math.round(row.realizedSwap);
    row.realizedPl = Math.round(row.realizedPl);
    row.totalPl = Math.round(row.totalPl);
    return row;
  }).sort(function (a, b) {
    return a.pair.localeCompare(b.pair);
  });

  var totals = rows.reduce(function (total, row) {
    total.realizedSwap += row.realizedSwap;
    total.realizedPl += row.realizedPl;
    total.totalPl += row.totalPl;
    return total;
  }, { realizedSwap: 0, realizedPl: 0, totalPl: 0 });

  return { rows: rows, totals: totals };
}

function buildCombinedSummaryTotals(portfolioTotals, fxTotals) {
  portfolioTotals = portfolioTotals || {};
  fxTotals = fxTotals || {};

  var portfolioMarketValue = portfolioTotals.marketValue || 0;
  var portfolioUnrealizedPl = portfolioTotals.unrealizedPl || 0;
  var portfolioRealizedPl = portfolioTotals.realizedPl || 0;
  var portfolioTotalPl = portfolioTotals.totalPl || 0;
  var portfolioDayPl = portfolioTotals.dayPl || 0;
  var fxTotalPl = fxTotals.totalPl || 0;

  return {
    portfolioMarketValue: portfolioMarketValue,
    portfolioUnrealizedPl: portfolioUnrealizedPl,
    portfolioRealizedPl: portfolioRealizedPl,
    portfolioTotalPl: portfolioTotalPl,
    portfolioDayPl: portfolioDayPl,
    fxTotalPl: fxTotalPl,
    combinedRealizedPl: portfolioRealizedPl + fxTotalPl,
    combinedTotalPl: portfolioTotalPl + fxTotalPl
  };
}

function mapPriceHistoryBySymbol(rows) {
  var grouped = {};
  rows.forEach(function (row) {
    if (isLegacyFundLatestSnapshotRow(row)) {
      return;
    }
    if (!grouped[row.symbol]) {
      grouped[row.symbol] = [];
    }
    grouped[row.symbol].push(row);
  });
  return grouped;
}

function isLegacyFundLatestSnapshotRow(row) {
  return row && row.assetType == 'FUND' && row.source == 'YAHOO_FUND_HISTORY' &&
    !Object.prototype.hasOwnProperty.call(row, 'netAssetsBalance');
}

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

function findLatestBuyDatesBySymbol(transactions) {
  var latestBySymbol = {};

  transactions.forEach(function (tx) {
    if (tx.side != 'BUY' || (tx.assetType != 'STOCK' && tx.assetType != 'US_STOCK')) {
      return;
    }

    var symbol = tx.symbol || tx.code;
    var date = dateDomains.transactionDateKey(tx);
    if (!symbol || !date) {
      return;
    }

    if (!latestBySymbol[symbol] || date > latestBySymbol[symbol]) {
      latestBySymbol[symbol] = date;
    }
  });

  return latestBySymbol;
}

function findOldestBuyDatesBySymbol(transactions) {
  var oldestBySymbol = {};

  transactions.forEach(function (tx) {
    if (tx.side != 'BUY' || (tx.assetType != 'STOCK' && tx.assetType != 'US_STOCK' && tx.assetType != 'FUND' && tx.assetType != 'GOLD')) {
      return;
    }

    var symbol = tx.symbol || tx.code;
    var date = dateDomains.transactionDateKey(tx);
    if (!symbol || !date) {
      return;
    }

    if (!oldestBySymbol[symbol] || date < oldestBySymbol[symbol]) {
      oldestBySymbol[symbol] = date;
    }
  });

  return oldestBySymbol;
}

function findFirstStockTradeDates(transactions) {
  var dates = {};
  transactions.forEach(function (tx) {
    if (tx.assetType != 'STOCK' || !/^(?:[0-9]{4}|[0-9]{3}[A-Z])\.T$/.test(tx.symbol || '')) return;
    var date = dateDomains.transactionDateKey(tx);
    if (date && (!dates[tx.symbol] || date < dates[tx.symbol])) dates[tx.symbol] = date;
  });
  return dates;
}

function findActiveQuantitySymbols(transactions) {
  var qtyBySymbol = {};

  transactions.forEach(function (tx) {
    if (tx.side != 'BUY' && tx.side != 'SELL') {
      return;
    }
    if (['STOCK', 'US_STOCK', 'FUND', 'GOLD'].indexOf(tx.assetType) < 0) {
      return;
    }
    if (!isFinite(tx.quantity) || tx.quantity <= 0) {
      return;
    }

    var symbol = tx.symbol || tx.code || tx.assetName;
    if (!symbol) {
      return;
    }

    if (!qtyBySymbol[symbol]) {
      qtyBySymbol[symbol] = 0;
    }
    qtyBySymbol[symbol] += tx.side == 'BUY' ? tx.quantity : -tx.quantity;
  });

  var activeSymbols = {};
  Object.keys(qtyBySymbol).forEach(function (symbol) {
    if (Math.abs(qtyBySymbol[symbol]) > 0.0000001) {
      activeSymbols[symbol] = true;
    }
  });
  return activeSymbols;
}

function compareTransactionDates(a, b) {
  var aDateTime = a.tradeDateTime || a.tradeDate || '';
  var bDateTime = b.tradeDateTime || b.tradeDate || '';
  if (aDateTime < bDateTime) {
    return -1;
  }
  if (aDateTime > bDateTime) {
    return 1;
  }
  return 0;
}

function findRemainingLotStartDatesBySymbol(transactions) {
  var lotsBySymbol = {};

  transactions.slice().sort(compareTransactionDates).forEach(function (tx) {
    if (tx.assetType != 'STOCK' && tx.assetType != 'US_STOCK') {
      return;
    }
    if (tx.side != 'BUY' && tx.side != 'SELL') {
      return;
    }
    if (!isFinite(tx.quantity) || tx.quantity <= 0) {
      return;
    }

    var symbol = tx.symbol || tx.code;
    if (!symbol) {
      return;
    }
    if (!lotsBySymbol[symbol]) {
      lotsBySymbol[symbol] = [];
    }

    if (tx.side == 'BUY') {
      var buyDate = dateDomains.transactionDateKey(tx);
      if (buyDate) {
        lotsBySymbol[symbol].push({
          date: buyDate,
          remainingQty: tx.quantity
        });
      }
      return;
    }

    var sellQty = tx.quantity;
    while (sellQty > 0.0000001 && lotsBySymbol[symbol].length > 0) {
      var lot = lotsBySymbol[symbol][0];
      var consumed = Math.min(sellQty, lot.remainingQty);
      lot.remainingQty -= consumed;
      sellQty -= consumed;
      if (lot.remainingQty <= 0.0000001) {
        lotsBySymbol[symbol].shift();
      }
    }
  });

  var startDatesBySymbol = {};
  Object.keys(lotsBySymbol).forEach(function (symbol) {
    var dates = lotsBySymbol[symbol]
      .filter(function (lot) { return lot.remainingQty > 0.0000001 && lot.date; })
      .map(function (lot) { return lot.date; })
      .sort();
    if (dates.length > 0) {
      startDatesBySymbol[symbol] = dates[0];
    }
  });

  return startDatesBySymbol;
}

function upsertFxRate(db, rate, callback) {
  db.collection('fxRates').updateOne(
    { pair: rate.pair, rateDate: rate.rateDate },
    {
      $set: {
        pair: rate.pair,
        rate: rate.rate,
        rateDate: rate.rateDate,
        fetchedAt: rate.fetchedAt,
        status: rate.status,
        error: rate.error
      }
    },
    { upsert: true },
    function (err) {
      callback(err, rate);
    }
  );
}

function findLatestFxRate(db, pair, callback) {
  db.collection('fxRates').find({ pair: pair }).sort({ rateDate: -1 }).limit(1).toArray(function (err, rows) {
    if (err) {
      callback(err);
      return;
    }
    callback(null, rows[0] || null);
  });
}

function getLatestFxRate(db, pair, callback) {
  findLatestFxRate(db, pair, function (findErr, existing) {
    if (findErr) {
      callback(findErr);
      return;
    }

    if (pair != 'USDJPY') {
      callback(new Error('Unsupported FX pair: ' + pair));
      return;
    }

    fetchUsdJpyDailyRates('7d', function (fetchErr, rates) {
      if (fetchErr) {
        if (existing && isFinite(existing.rate)) {
          existing.status = 'STALE';
          existing.error = fetchErr.message;
          callback(null, existing);
          return;
        }
        callback(fetchErr);
        return;
      }

      upsertFxRates(db, rates, function (upsertErr) {
        if (upsertErr) {
          callback(upsertErr);
          return;
        }
        findLatestFxRate(db, pair, callback);
      });
    });
  });
}

function upsertFxRates(db, rates, callback) {
  var pending = rates.length;
  if (pending === 0) {
    callback(new Error('No FX rates returned'));
    return;
  }

  rates.forEach(function (rate) {
    upsertFxRate(db, rate, function (err) {
      if (err) {
        callback(err);
        callback = function () { };
        return;
      }

      pending--;
      if (pending === 0) {
        callback(null);
      }
    });
  });
}

function normalizeSourceUrl(value) {
  value = cleanCsvValue(value);
  if (!value) {
    return '';
  }
  if (/^https?:\/\//i.test(value)) {
    return value;
  }
  return 'https://finance.yahoo.co.jp/quote/' + encodeURIComponent(value);
}

function fetchText(url, callback) {
  fetchTextWithHeaders(url, { 'User-Agent': 'Mozilla/5.0 iriyano-price-fetcher' }, callback);
}

function fetchTextWithHeaders(url, headers, callback) {
  https.get(url, {
    headers: headers || {}
  }, function (resp) {
    var data = '';

    resp.on('data', function (chunk) {
      data += chunk;
    });

    resp.on('end', function () {
      if (resp.statusCode < 200 || resp.statusCode >= 300) {
        callback(new Error('HTTP ' + resp.statusCode));
        return;
      }
      callback(null, data, {
        statusCode: resp.statusCode,
        headers: resp.headers
      });
    });
  }).on('error', callback);
}

function getYahooAssetForSymbol(symbol) {
  if (symbol == 'GC=F') {
    return { symbol: symbol, assetType: 'GOLD' };
  }
  return {
    symbol: symbol,
    assetType: /\.T$/.test(symbol) ? 'STOCK' : 'US_STOCK'
  };
}

function fetchYahooChartPrice(symbol, callback) {
  var url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol) + '?range=1d&interval=1d';
  fetchText(url, function (err, data) {
    if (err) {
      callback(err);
      return;
    }

    try {
      var json = JSON.parse(data);
      var result = json.chart && json.chart.result && json.chart.result[0];
      var meta = result && result.meta;
      var price = meta && meta.regularMarketPrice;
      var marketTime = meta && meta.regularMarketTime;
      var sourceTimezone = dateDomains.getAssetTimeZone(getYahooAssetForSymbol(symbol), meta);

      if (!Number.isFinite(price) || price <= 0) {
        callback(new Error('Price not found'));
        return;
      }
      if (!Number.isFinite(marketTime) || marketTime <= 0) {
        callback(new Error('Price timestamp not found'));
        return;
      }

      callback(null, {
        price: Number(price),
        priceDate: dateDomains.getProviderDate(marketTime, sourceTimezone),
        sourceTimestamp: new Date(marketTime * 1000).toISOString(),
        sourceTimezone: sourceTimezone,
        dateBasis: 'PROVIDER_TIMESTAMP'
      });
    } catch (parseErr) {
      callback(parseErr);
    }
  });
}

function parseYahooChartDailyRates(json, pair) {
  var result = json.chart && json.chart.result && json.chart.result[0];
  var meta = result && result.meta;
  var timestamps = result && result.timestamp;
  var quote = result && result.indicators && result.indicators.quote && result.indicators.quote[0];
  var sourceTimezone = dateDomains.getAssetTimeZone({ assetType: 'FX' }, meta);
  var rates = [];

  if (!timestamps || !quote || !quote.close) {
    return rates;
  }

  for (var i = 0; i < timestamps.length; i++) {
    var close = quote.close[i];
    if (!isNumber(close)) {
      continue;
    }

    var sourceTimestamp = new Date(timestamps[i] * 1000).toISOString();
    var rateDate = dateDomains.getProviderDate(timestamps[i], sourceTimezone);
    rates.push({
      pair: pair,
      rateDate: rateDate,
      rateType: 'DAILY_CLOSE',
      rate: Number(close),
      open: isNumber(quote.open && quote.open[i]) ? Number(quote.open[i]) : null,
      high: isNumber(quote.high && quote.high[i]) ? Number(quote.high[i]) : null,
      low: isNumber(quote.low && quote.low[i]) ? Number(quote.low[i]) : null,
      close: Number(close),
      source: 'YAHOO_CHART',
      sourceTimestamp: sourceTimestamp,
      sourceTimezone: sourceTimezone,
      dateBasis: 'PROVIDER_TIMESTAMP',
      sessionStatus: 'COMPLETED',
      fetchedAt: new Date(),
      status: 'OK',
      error: ''
    });
  }

  return rates;
}

function fetchYahooChartDailyRates(symbol, pair, range, callback) {
  var url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol) + '?range=' + encodeURIComponent(range) + '&interval=1d';
  fetchText(url, function (err, data) {
    if (err) {
      callback(err);
      return;
    }

    try {
      var json = JSON.parse(data);
      var result = json.chart && json.chart.result && json.chart.result[0];
      var completedDate = getHistoryEndLimitDate({ symbol: symbol, assetType: 'FX' }, new Date(), result && result.meta);
      var rates = parseYahooChartDailyRates(json, pair).filter(function (row) {
        return row.rateDate <= completedDate;
      });
      if (rates.length === 0) {
        callback(new Error('Daily FX rates not found'));
        return;
      }
      callback(null, rates);
    } catch (parseErr) {
      callback(parseErr);
    }
  });
}

function parseYahooChartDailyPriceHistory(json, asset) {
  var result = json.chart && json.chart.result && json.chart.result[0];
  var meta = result && result.meta;
  var timestamps = result && result.timestamp;
  var quote = result && result.indicators && result.indicators.quote && result.indicators.quote[0];
  var sourceTimezone = dateDomains.getAssetTimeZone(asset, meta);
  var rows = [];

  if (!timestamps || !quote || !quote.close) {
    return rows;
  }

  for (var i = 0; i < timestamps.length; i++) {
    var priceDate = dateDomains.getProviderDate(timestamps[i], sourceTimezone);
    var high = quote.high && quote.high[i];
    var low = quote.low && quote.low[i];
    var close = quote.close[i];
    if (close === null && i == timestamps.length - 1 && asset.assetType == 'STOCK' && sourceTimezone == dateDomains.REPORT_TIME_ZONE) {
      // Yahoo can omit the last daily close while delivering the same session's close in the quote.
      var marketTime = meta && meta.regularMarketTime;
      var marketPrice = meta && meta.regularMarketPrice;
      if (Number.isFinite(marketTime) && Number.isFinite(marketPrice) &&
          Number.isFinite(low) && Number.isFinite(high) && marketPrice >= low && marketPrice <= high &&
          dateDomains.getProviderDate(marketTime, sourceTimezone) == priceDate &&
          dateDomains.getLatestCompletedMarketDate(asset, new Date(marketTime * 1000)) == priceDate) {
        close = marketPrice;
      }
    }
    if (!isNumber(close)) {
      continue;
    }

    var sourceTimestamp = new Date(timestamps[i] * 1000).toISOString();
    rows.push({
      symbol: asset.symbol,
      assetType: asset.assetType,
      priceDate: priceDate,
      currency: asset.assetType == 'US_STOCK' ? 'USD' : 'JPY',
      open: isNumber(quote.open && quote.open[i]) ? Number(quote.open[i]) : null,
      high: isNumber(high) ? Number(high) : null,
      low: isNumber(low) ? Number(low) : null,
      close: Number(close),
      volume: isNumber(quote.volume && quote.volume[i]) ? Number(quote.volume[i]) : null,
      source: 'YAHOO_CHART',
      sourceTimestamp: sourceTimestamp,
      sourceTimezone: sourceTimezone,
      dateBasis: 'EXCHANGE_SESSION',
      sessionStatus: 'COMPLETED',
      fetchedAt: new Date(),
      status: 'OK',
      error: ''
    });
  }

  return rows;
}

function fetchYahooChartDailyPriceHistory(asset, startDate, endDate, options, callback) {
  if (typeof options == 'function') {
    callback = options;
    options = {};
  }
  options = options || {};

  var requestStartDate = asset.assetType == 'US_STOCK' ? addDays(startDate, -1) : startDate;
  var period1 = Math.floor(new Date(requestStartDate + 'T00:00:00Z').getTime() / 1000);
  var period2 = Math.floor(new Date(addDays(endDate, 1) + 'T00:00:00Z').getTime() / 1000);
  var url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(asset.symbol) +
    '?period1=' + period1 + '&period2=' + period2 + '&interval=1d';

  (options.fetchText || fetchText)(url, function (err, data) {
    if (err) {
      callback(err);
      return;
    }

    try {
      var json = JSON.parse(data);
      var result = json.chart && json.chart.result && json.chart.result[0];
      var completedDate = getHistoryEndLimitDate(asset, new Date(), result && result.meta);
      var effectiveEndDate = minDateText(endDate, completedDate);
      var rows = parseYahooChartDailyPriceHistory(json, asset).filter(function (row) {
        return row.priceDate >= startDate && row.priceDate <= effectiveEndDate;
      });
      callback(null, rows);
    } catch (parseErr) {
      callback(parseErr);
    }
  });
}

function normalizeJQuantsDate(value) {
  value = String(value || '');
  if (/^\d{8}$/.test(value)) {
    return value.slice(0, 4) + '-' + value.slice(4, 6) + '-' + value.slice(6, 8);
  }
  return isValidDateText(value) ? value : '';
}

function optionalApiNumber(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  var number = Number(value);
  return isFinite(number) ? number : null;
}

function parseJQuantsDailyPriceHistory(json, asset) {
  var data = Array.isArray(json) ? json : json && json.data;
  if (!Array.isArray(data)) {
    return [];
  }

  return data.map(function (item) {
    var priceDate = normalizeJQuantsDate(item.Date);
    var close = optionalApiNumber(item.C);
    if (!priceDate || close === null) {
      return null;
    }
    return {
      symbol: asset.symbol,
      assetType: asset.assetType,
      priceDate: priceDate,
      currency: 'JPY',
      open: optionalApiNumber(item.O),
      high: optionalApiNumber(item.H),
      low: optionalApiNumber(item.L),
      close: close,
      volume: optionalApiNumber(item.Vo),
      tradingValue: optionalApiNumber(item.Va),
      adjustmentFactor: optionalApiNumber(item.AdjFactor),
      adjustedOpen: optionalApiNumber(item.AdjO),
      adjustedHigh: optionalApiNumber(item.AdjH),
      adjustedLow: optionalApiNumber(item.AdjL),
      adjustedClose: optionalApiNumber(item.AdjC),
      adjustedVolume: optionalApiNumber(item.AdjVo),
      source: 'JQUANTS',
      sourceTimezone: dateDomains.REPORT_TIME_ZONE,
      dateBasis: 'PROVIDER_DATE',
      sessionStatus: 'COMPLETED',
      fetchedAt: new Date(),
      status: 'OK',
      error: ''
    };
  }).filter(Boolean).sort(function (a, b) {
    return a.priceDate.localeCompare(b.priceDate);
  });
}

function getJQuantsSecurityCode(symbol) {
  return String(symbol || '').replace(/\.T$/i, '');
}

var nextJQuantsRequestAt = 0;

function fetchJQuantsText(url, apiKey, callback) {
  var waitMs = Math.max(0, nextJQuantsRequestAt - Date.now());
  nextJQuantsRequestAt = Math.max(Date.now(), nextJQuantsRequestAt) + 12500;
  setTimeout(function () {
    fetchTextWithHeaders(url, {
      'x-api-key': apiKey,
      'Accept': 'application/json',
      'User-Agent': 'sbi-portfolio-tracker'
    }, callback);
  }, waitMs);
}

function fetchJQuantsDailyPriceHistory(asset, startDate, endDate, callback) {
  var apiKey = settings.get('JQUANTS_API_KEY');
  if (!apiKey) {
    callback(new Error('JQUANTS_API_KEY is not configured'));
    return;
  }

  var code = getJQuantsSecurityCode(asset.symbol);
  if (!code) {
    callback(new Error('J-Quants security code not found'));
    return;
  }

  var allItems = [];
  var pageCount = 0;

  function fetchPage(paginationKey) {
    var url = 'https://api.jquants.com/v2/equities/bars/daily' +
      '?code=' + encodeURIComponent(code) +
      '&from=' + encodeURIComponent(startDate.replace(/-/g, '')) +
      '&to=' + encodeURIComponent(endDate.replace(/-/g, ''));
    if (paginationKey) {
      url += '&pagination_key=' + encodeURIComponent(paginationKey);
    }

    fetchJQuantsText(url, apiKey, function (err, data) {
      if (err) {
        callback(err);
        return;
      }

      try {
        var json = JSON.parse(data);
        if (Array.isArray(json.data)) {
          allItems = allItems.concat(json.data);
        }
        pageCount++;
        if (json.pagination_key && pageCount < 20) {
          fetchPage(json.pagination_key);
          return;
        }

        var rows = parseJQuantsDailyPriceHistory(allItems, asset).filter(function (row) {
          return row.priceDate >= startDate && row.priceDate <= endDate;
        });
        callback(null, rows);
      } catch (parseErr) {
        callback(parseErr);
      }
    });
  }

  fetchPage('');
}

function buildGoldPriceHistoryRows(goldRows, fxRows, asset) {
  var fxByDate = {};
  var fxDates = [];
  fxRows.forEach(function (row) {
    if (row.priceDate && isFinite(row.close)) {
      fxByDate[row.priceDate] = row;
      fxDates.push(row.priceDate);
    }
  });
  fxDates.sort();

  return goldRows.map(function (goldRow) {
    var fxRow = findFxRowForGoldDate(fxByDate, fxDates, goldRow.priceDate);
    if (!isFinite(goldRow.close)) {
      return null;
    }
    if (!fxRow || !isFinite(fxRow.close)) {
      return {
        symbol: asset.symbol,
        assetType: asset.assetType,
        priceDate: goldRow.priceDate,
        currency: 'JPY',
        open: null,
        high: null,
        low: null,
        close: null,
        volume: isFinite(goldRow.volume) ? goldRow.volume : null,
        source: 'YAHOO_GOLD_HISTORY',
        sourceTimestamp: goldRow.sourceTimestamp || '',
        sourceTimezone: goldRow.sourceTimezone || '',
        dateBasis: 'EXCHANGE_SESSION',
        sessionStatus: 'COMPLETED',
        fetchedAt: new Date(),
        status: 'ERROR',
        error: 'USDJPY daily FX rate missing for ' + goldRow.priceDate
      };
    }

    var fxClose = fxRow.close;
    return {
      symbol: asset.symbol,
      assetType: asset.assetType,
      priceDate: goldRow.priceDate,
      currency: 'JPY',
      open: isFinite(goldRow.open) ? calculateGoldPricePerGramJpy(goldRow.open, fxClose) : null,
      high: isFinite(goldRow.high) ? calculateGoldPricePerGramJpy(goldRow.high, fxClose) : null,
      low: isFinite(goldRow.low) ? calculateGoldPricePerGramJpy(goldRow.low, fxClose) : null,
      close: calculateGoldPricePerGramJpy(goldRow.close, fxClose),
      volume: isFinite(goldRow.volume) ? goldRow.volume : null,
      source: 'YAHOO_GOLD_HISTORY',
      fxRate: fxClose,
      fxRateDate: fxRow.priceDate,
      sourceTimestamp: goldRow.sourceTimestamp || '',
      sourceTimezone: goldRow.sourceTimezone || '',
      dateBasis: 'EXCHANGE_SESSION',
      sessionStatus: 'COMPLETED',
      fetchedAt: new Date(),
      status: fxRow.priceDate == goldRow.priceDate ? 'OK' : 'FX_FALLBACK',
      error: fxRow.priceDate == goldRow.priceDate ? '' : 'USDJPY missing for ' + goldRow.priceDate + '; used ' + fxRow.priceDate
    };
  }).filter(Boolean);
}

function findFxRowForGoldDate(fxByDate, fxDates, goldDate) {
  if (fxByDate[goldDate]) {
    return fxByDate[goldDate];
  }

  for (var i = fxDates.length - 1; i >= 0; i--) {
    if (fxDates[i] <= goldDate) {
      return fxByDate[fxDates[i]];
    }
  }

  return null;
}

function fetchGoldDailyPriceHistory(asset, startDate, endDate, callback) {
  fetchYahooChartDailyPriceHistory({ symbol: 'GC=F', assetType: 'GOLD' }, startDate, endDate, function (goldErr, goldRows) {
    if (goldErr) {
      callback(goldErr);
      return;
    }

    fetchYahooChartDailyPriceHistory({ symbol: 'JPY=X', assetType: 'US_STOCK' }, addDays(startDate, -7), endDate, function (fxErr, fxRows) {
      if (fxErr) {
        callback(fxErr);
        return;
      }

      var rows = buildGoldPriceHistoryRows(goldRows, fxRows, asset);
      rows.fxRows = fxRows;
      callback(null, rows);
    });
  });
}

function addDays(dateText, days) {
  var date = new Date(dateText + 'T00:00:00Z');
  if (isNaN(date.getTime())) {
    return '';
  }
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function addYears(dateText, years) {
  var date = new Date(dateText + 'T00:00:00Z');
  if (isNaN(date.getTime())) {
    return '';
  }
  date.setUTCFullYear(date.getUTCFullYear() + years);
  return date.toISOString().slice(0, 10);
}

function previousWeekdayOnOrBefore(dateText) {
  var date = dateText;
  while (date) {
    var day = new Date(date + 'T00:00:00Z').getUTCDay();
    if (day !== 0 && day !== 6) {
      return date;
    }
    date = addDays(date, -1);
  }
  return '';
}

function nextWeekdayOnOrAfter(dateText) {
  var date = dateText;
  while (date) {
    var day = new Date(date + 'T00:00:00Z').getUTCDay();
    if (day !== 0 && day !== 6) {
      return date;
    }
    date = addDays(date, 1);
  }
  return '';
}

function isValidDateText(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) {
    return false;
  }
  return !isNaN(new Date(value + 'T00:00:00Z').getTime());
}

function maxDateText(a, b) {
  if (!a) {
    return b;
  }
  if (!b) {
    return a;
  }
  return a > b ? a : b;
}

function minDateText(a, b) {
  if (!a) {
    return b;
  }
  if (!b) {
    return a;
  }
  return a < b ? a : b;
}

function getReportDate(now) {
  return dateDomains.getReportDate(now);
}

function hoursSince(value) {
  if (!value) {
    return Infinity;
  }
  var time = new Date(value).getTime();
  if (!isFinite(time)) {
    return Infinity;
  }
  return (Date.now() - time) / (60 * 60 * 1000);
}

function findLatestPriceHistory(db, symbol, callback) {
  db.collection('priceHistory').find({ symbol: symbol }).limit(1).toArray(function (err, rows) {
    if (err) {
      callback(err);
      return;
    }
    callback(null, rows[0] || null);
  });
}

function findPriceHistoryBounds(db, symbol, asset, callback) {
  if (typeof asset == 'function') {
    callback = asset;
    asset = null;
  }

  db.collection('priceHistory').find({ symbol: symbol }).toArray(function (err, rows) {
    if (err) {
      callback(err);
      return;
    }

    var dates = rows.filter(function (row) {
      return isPriceHistoryBoundsRow(row, asset);
    }).map(function (row) { return row.priceDate; })
      .filter(isValidDateText)
      .sort();

    callback(null, {
      count: dates.length,
      firstDate: dates[0] || '',
      lastDate: dates[dates.length - 1] || '',
      dates: dates
    });
  });
}

function isPriceHistoryBoundsRow(row, asset) {
  if (asset && asset.assetType == 'FUND') {
    return row.source == 'YAHOO_FUND_HISTORY' &&
      Object.prototype.hasOwnProperty.call(row, 'netAssetsBalance');
  }
  if (row && (row.source == 'YAHOO_CHART_SNAPSHOT' || row.source == 'YAHOO_GOLD_SNAPSHOT' || row.source == 'YAHOO_FUND_SNAPSHOT')) {
    return false;
  }
  return true;
}

function getConservativeFundHistoryEndDate(asset, reportDate) {
  var date = marketCalendars.addDays(reportDate, -1);
  while (date && !marketCalendars.isExpectedSession(asset, 'YAHOO_FUND_HISTORY', date)) {
    date = marketCalendars.addDays(date, -1);
  }
  return date;
}

function getHistoryEndLimitDate(asset, now, yahooMeta) {
  if (asset && asset.assetType == 'FUND' && asset.latestPriceDateBasis == 'FETCH_DATE_ESTIMATE') {
    var conservativeDate = getConservativeFundHistoryEndDate(asset, getReportDate(now));
    if (conservativeDate) {
      return conservativeDate;
    }
  }
  return dateDomains.getLatestCompletedMarketDate(asset, now, yahooMeta);
}

function getFundPublicationPendingCount(asset, reportDate, historyEndLimit) {
  if (!asset || asset.assetType != 'FUND' ||
    !isValidDateText(reportDate) || !isValidDateText(historyEndLimit) ||
    historyEndLimit >= reportDate) {
    return 0;
  }

  return marketCalendars.getExpectedDates(
    asset,
    'YAHOO_FUND_HISTORY',
    marketCalendars.addDays(historyEndLimit, 1),
    reportDate
  ).length;
}

function getPriceHistoryTargetStartDate(firstBuyDate, today) {
  var twoYearsAgo = addYears(today, -2);
  if (!isValidDateText(firstBuyDate)) {
    return twoYearsAgo;
  }
  return minDateText(firstBuyDate, twoYearsAgo);
}

function getPriceHistorySourceRanges(asset, reportDate, targetStartDate, historyEndLimit) {
  historyEndLimit = historyEndLimit || getHistoryEndLimitDate(asset, new Date(reportDate + 'T00:00:00Z'));
  if (!isValidDateText(targetStartDate) || targetStartDate > historyEndLimit) {
    return [];
  }

  if (asset && asset.assetType == 'STOCK') {
    var jquantsCutoffDate = addDays(reportDate, -84);
    var jquantsEndDate = previousWeekdayOnOrBefore(jquantsCutoffDate);
    var jquantsStartLimit = addYears(reportDate, -2);
    var yahooStartDate = nextWeekdayOnOrAfter(addDays(jquantsCutoffDate, 1));
    var ranges = [];

    if (yahooStartDate <= historyEndLimit) {
      ranges.push({
        source: 'YAHOO_CHART',
        startDate: maxDateText(targetStartDate, yahooStartDate),
        endDate: historyEndLimit
      });
    }
    if (maxDateText(targetStartDate, jquantsStartLimit) <= jquantsEndDate) {
      ranges.push({
        source: 'JQUANTS',
        startDate: maxDateText(targetStartDate, jquantsStartLimit),
        endDate: minDateText(historyEndLimit, jquantsEndDate)
      });
    }
    if (targetStartDate < jquantsStartLimit) {
      ranges.push({
        source: 'YAHOO_CHART_ARCHIVE',
        startDate: targetStartDate,
        endDate: previousWeekdayOnOrBefore(addDays(jquantsStartLimit, -1))
      });
    }
    return ranges.filter(function (range) {
      return range.startDate <= range.endDate;
    });
  }

  var source = asset && asset.assetType == 'FUND'
    ? 'YAHOO_FUND_HISTORY'
    : asset && asset.assetType == 'GOLD'
      ? 'YAHOO_GOLD_HISTORY'
      : 'YAHOO_CHART';
  return [{
    source: source,
    startDate: targetStartDate,
    endDate: historyEndLimit
  }];
}

function isPriceHistorySourceRangeCovered(asset, sourceRange) {
  if (!asset || !sourceRange || sourceRange.source != 'JQUANTS') {
    return false;
  }
  return isValidDateText(asset.priceHistoryJQuantsStartDate) &&
    isValidDateText(asset.priceHistoryJQuantsEndDate) &&
    asset.priceHistoryJQuantsStartDate <= sourceRange.startDate &&
    asset.priceHistoryJQuantsEndDate >= sourceRange.endDate;
}

function getUncoveredPriceHistorySourceRanges(asset, sourceRanges) {
  var uncovered = [];
  sourceRanges.forEach(function (sourceRange) {
    if (sourceRange.source != 'JQUANTS' ||
      !isValidDateText(asset && asset.priceHistoryJQuantsStartDate) ||
      !isValidDateText(asset && asset.priceHistoryJQuantsEndDate) ||
      asset.priceHistoryJQuantsEndDate < sourceRange.startDate ||
      asset.priceHistoryJQuantsStartDate > sourceRange.endDate) {
      uncovered.push(sourceRange);
      return;
    }

    if (asset.priceHistoryJQuantsStartDate > sourceRange.startDate) {
      uncovered.push({
        source: sourceRange.source,
        startDate: sourceRange.startDate,
        endDate: addDays(asset.priceHistoryJQuantsStartDate, -1)
      });
    }
    if (asset.priceHistoryJQuantsEndDate < sourceRange.endDate) {
      uncovered.push({
        source: sourceRange.source,
        startDate: addDays(asset.priceHistoryJQuantsEndDate, 1),
        endDate: sourceRange.endDate
      });
    }
  });
  return uncovered.filter(function (sourceRange) {
    return sourceRange.startDate <= sourceRange.endDate;
  });
}

function getMergedJQuantsCoverage(asset, startDate, endDate) {
  return {
    startDate: minDateText(asset && asset.priceHistoryJQuantsStartDate, startDate),
    endDate: maxDateText(asset && asset.priceHistoryJQuantsEndDate, endDate)
  };
}

function findMissingHistoryDate(dates, startDate, endDate) {
  var sortedDates = dates.filter(function (date) {
    return date >= startDate && date <= endDate;
  }).sort();

  for (var index = sortedDates.length - 1; index > 0; index--) {
    var newerDate = sortedDates[index];
    var olderDate = sortedDates[index - 1];
    var differenceMs = new Date(newerDate + 'T00:00:00Z').getTime() -
      new Date(olderDate + 'T00:00:00Z').getTime();
    if (differenceMs > 7 * 24 * 60 * 60 * 1000) {
      return addDays(newerDate, -1);
    }
  }

  return '';
}

function getNextPriceHistoryWindow(bounds, targetStartDate, historyEndLimit, windowDays) {
  windowDays = Number(windowDays) > 0 ? Number(windowDays) : 30;
  var dates = (bounds.dates || []).filter(function (date) {
    return date >= targetStartDate && date <= historyEndLimit;
  }).sort();
  var firstDate = dates[0] || '';
  var lastDate = dates[dates.length - 1] || '';
  var missingDate;
  var startDate;
  var endDate;

  if (!firstDate) {
    startDate = targetStartDate;
    endDate = minDateText(historyEndLimit, addDays(startDate, windowDays - 1));
    return { startDate: startDate, endDate: endDate, reason: 'EMPTY' };
  }

  if (lastDate < historyEndLimit) {
    startDate = addDays(lastDate, 1);
    endDate = minDateText(historyEndLimit, addDays(startDate, windowDays - 1));
    return { startDate: startDate, endDate: endDate, reason: 'FORWARD' };
  }

  missingDate = findMissingHistoryDate(dates, firstDate, historyEndLimit);
  if (missingDate) {
    endDate = minDateText(historyEndLimit, addDays(missingDate, 7));
    startDate = maxDateText(targetStartDate, addDays(endDate, -(windowDays - 1)));
    return { startDate: startDate, endDate: endDate, reason: 'GAP' };
  }

  if (firstDate > targetStartDate) {
    endDate = addDays(firstDate, -1);
    startDate = maxDateText(targetStartDate, addDays(endDate, -(windowDays - 1)));
    return { startDate: startDate, endDate: endDate, reason: 'BACKFILL' };
  }

  return { startDate: '', endDate: '', reason: 'UP_TO_DATE' };
}

function getNextPriceHistorySourceWindow(bounds, sourceRanges) {
  for (var index = 0; index < sourceRanges.length; index++) {
    var sourceRange = sourceRanges[index];
    var windowDays = sourceRange.source == 'YAHOO_CHART_ARCHIVE' ? 365 : 730;
    var fetchWindow = getNextPriceHistoryWindow(
      bounds,
      sourceRange.startDate,
      sourceRange.endDate,
      windowDays
    );
    if (fetchWindow.startDate && fetchWindow.endDate) {
      return Object.assign({ source: sourceRange.source }, fetchWindow);
    }
  }
  return { source: '', startDate: '', endDate: '', reason: 'UP_TO_DATE' };
}

function upsertPriceHistoryRows(db, rows, callback) {
  var pending = rows.length;
  if (pending === 0) {
    callback(null, { inserted: 0, updated: 0, total: 0 });
    return;
  }

  var inserted = 0;
  var updated = 0;
  var index = 0;

  function next(err) {
    if (err) {
      callback(err);
      callback = function () { };
      return;
    }
    if (index >= rows.length) {
      callback(null, { inserted: inserted, updated: updated, total: rows.length });
      return;
    }

    var row = rows[index];
    index++;
    db.collection('priceHistory').updateOne(
      { symbol: row.symbol, priceDate: row.priceDate, source: row.source },
      { $set: row },
      { upsert: true },
      function (err, result) {
        if (err) {
          next(err);
          return;
        }
        inserted += result.upsertedCount || 0;
        updated += result.modifiedCount || 0;
        deleteSnapshotPriceHistoryRowsForRealRow(db, row, next);
      }
    );
  }

  next();
}

function deleteSnapshotPriceHistoryRowsForRealRow(db, row, callback) {
  var snapshotSource = getSnapshotSourceForRealPriceHistoryRow(row);
  if (!snapshotSource) {
    callback();
    return;
  }

  db.collection('priceHistory').deleteMany({
    symbol: row.symbol,
    priceDate: row.priceDate,
    source: snapshotSource
  }, function (err) {
    callback(err);
  });
}

function getSnapshotSourceForRealPriceHistoryRow(row) {
  if (row.source == 'YAHOO_CHART') {
    return 'YAHOO_CHART_SNAPSHOT';
  }
  if (row.source == 'YAHOO_FUND_HISTORY') {
    return 'YAHOO_FUND_SNAPSHOT';
  }
  if (row.source == 'YAHOO_GOLD_HISTORY') {
    return 'YAHOO_GOLD_SNAPSHOT';
  }
  return '';
}

function formatYahooBffDate(dateText) {
  return String(dateText || '').replace(/-/g, '');
}

function parseJapaneseDateText(value) {
  var match = String(value || '').match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  if (!match) {
    return '';
  }
  return match[1] + '-' + ('0' + match[2]).slice(-2) + '-' + ('0' + match[3]).slice(-2);
}

function parseFundHistoryNumber(value) {
  value = cleanCsvValue(value).replace(/,/g, '');
  if (!value || value == '-') {
    return null;
  }
  var parsed = Number(value);
  return isFinite(parsed) ? parsed : null;
}

function parseYahooFundPriceHistory(json, asset) {
  var usesChartSchema = json && Array.isArray(json.priceHistories);
  var histories = usesChartSchema ? json.priceHistories : json && json.histories;
  if (!Array.isArray(histories)) {
    return [];
  }

  return histories.map(function (row) {
    var priceDate = usesChartSchema ? cleanCsvValue(row.baseDate) : parseJapaneseDateText(row.date);
    var close = parseFundHistoryNumber(usesChartSchema ? row.closePrice : row.price);
    var open = parseFundHistoryNumber(usesChartSchema ? row.openPrice : row.price);
    var high = parseFundHistoryNumber(usesChartSchema ? row.highPrice : row.price);
    var low = parseFundHistoryNumber(usesChartSchema ? row.lowPrice : row.price);
    if (!isValidDateText(priceDate) || typeof close != "number" || !isFinite(close) ||
        typeof open != "number" || !isFinite(open) || typeof high != "number" || !isFinite(high) ||
        typeof low != "number" || !isFinite(low)) {
      return null;
    }
    return {
      symbol: asset.symbol,
      assetType: asset.assetType,
      priceDate: priceDate,
      currency: "JPY",
      open: open,
      high: high,
      low: low,
      close: close,
      volume: null,
      netAssetsBalance: parseFundHistoryNumber(row.netAssetsBalance),
      source: "YAHOO_FUND_HISTORY",
      sourceTimezone: dateDomains.REPORT_TIME_ZONE,
      dateBasis: "PROVIDER_DATE",
      sessionStatus: "COMPLETED",
      fetchedAt: new Date(),
      status: "OK",
      error: ""
    };
  }).filter(Boolean);
}

function getFundCodeFromSourceUrl(sourceUrl) {
  var match = String(sourceUrl || '').match(/quote\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}

function getYahooFundHistorySize(startDate, endDate) {
  var start = Date.parse(String(startDate || "") + "T00:00:00Z");
  var end = Date.parse(String(endDate || "") + "T00:00:00Z");
  if (!isFinite(start) || !isFinite(end) || end < start) {
    return 1;
  }
  return Math.max(1, Math.min(2000, Math.floor((end - start) / 86400000) + 1));
}

function getResponseCookieHeader(response) {
  var setCookie = response && response.headers && response.headers["set-cookie"];
  if (!setCookie) {
    return "";
  }
  return (Array.isArray(setCookie) ? setCookie : [setCookie]).map(function (value) {
    return String(value || "").split(";", 1)[0];
  }).filter(Boolean).join("; ");
}

function makeYahooFundHttpAdapter() {
  return {
    fetchFundPage: function (fundCode, callback) {
      var url = "https://finance.yahoo.co.jp/quote/" + encodeURIComponent(fundCode) + "/chart";
      fetchTextWithHeaders(url, { "User-Agent": "Mozilla/5.0 iriyano-price-fetcher" }, function (err, html, response) {
        callback(err, html, { cookieHeader: getResponseCookieHeader(response) });
      });
    },
    fetchFundHistoryPage: function (request, callback) {
      var path = "/bff-quote/v1/ajax/chart/ex/v1/main/fund/chart/history/" + encodeURIComponent(request.fundCode) +
        "?fromDate=" + formatYahooBffDate(request.startDate) +
        "&size=" + getYahooFundHistorySize(request.startDate, request.endDate) +
        "&timeFrame=daily&toDate=" + formatYahooBffDate(request.endDate);
      var url = "https://finance.yahoo.co.jp" + path;
      var headers = {
        "User-Agent": "Mozilla/5.0 iriyano-price-fetcher",
        "Accept": "application/json",
        "Referer": "https://finance.yahoo.co.jp/quote/" + encodeURIComponent(request.fundCode) + "/chart",
        "jwt-token": request.token
      };
      if (request.cookieHeader) {
        headers.Cookie = request.cookieHeader;
      }
      fetchTextWithHeaders(url, headers, callback);
    }
  };
}

function createYahooFundProvider(adapter) {
  adapter = adapter || makeYahooFundHttpAdapter();

  function fetchPriceHistory(asset, startDate, endDate, callback) {
    var fundCode = getFundCodeFromSourceUrl(asset.priceSourceUrl);
    if (!fundCode) {
      callback(new Error('Mapping required'));
      return;
    }

    function fetchWithFreshToken(authAttempt) {
      adapter.fetchFundPage(fundCode, function (pageErr, html, pageResponse) {
        if (pageErr) {
          callback(pageErr);
          return;
        }
        var pageData = parseYahooFundPage(html, asset.priceSourceUrl, getReportDate());
        if (!pageData.token) {
          callback(new Error('Yahoo fund token not found'));
          return;
        }

        var rows = [];

        function fetchPage(page) {
          adapter.fetchFundHistoryPage({
            fundCode: fundCode,
            startDate: startDate,
            endDate: endDate,
            page: page,
            token: pageData.token,
            cookieHeader: pageResponse && pageResponse.cookieHeader
          }, function (fetchErr, data) {
            if (fetchErr) {
              if (fetchErr.message == 'HTTP 401' && authAttempt === 0) {
                fetchWithFreshToken(1);
                return;
              }
              callback(fetchErr);
              return;
            }

            try {
              var json = JSON.parse(data);
              var responseHistories = json && (Array.isArray(json.priceHistories) ? json.priceHistories : json.histories);
              if (!Array.isArray(responseHistories)) {
                throw new Error('Invalid Yahoo fund history response');
              }
              var pageRows = parseYahooFundPriceHistory(json, asset);
              if (pageRows.length != responseHistories.length) {
                throw new Error('Invalid Yahoo fund history response');
              }
              rows = rows.concat(pageRows);
              if (!Array.isArray(json.priceHistories) && json.paging && json.paging.hasNext && page < Number(json.paging.totalPage || page + 1)) {
                fetchPage(page + 1);
                return;
              }
              rows.sort(function (a, b) { return a.priceDate.localeCompare(b.priceDate); });
              callback(null, rows);
            } catch (parseErr) {
              callback(parseErr);
            }
          });
        }

        fetchPage(1);
      });
    }

    fetchWithFreshToken(0);
  }

  function fetchPagePrice(asset, reportDate, callback) {
    var fundCode = getFundCodeFromSourceUrl(asset.priceSourceUrl);
    if (!fundCode) {
      callback(new Error('Mapping required'));
      return;
    }

    adapter.fetchFundPage(fundCode, function (err, html) {
      if (err) {
        callback(err);
        return;
      }

      var pageData = parseYahooFundPage(html, asset.priceSourceUrl, reportDate);
      if (typeof pageData.price != 'number' || !isFinite(pageData.price)) {
        callback(new Error('Fund price not found'));
        return;
      }

      callback(null, {
        price: pageData.price,
        priceDate: pageData.priceDate,
        sourceTimestamp: '',
        sourceTimezone: dateDomains.REPORT_TIME_ZONE,
        dateBasis: pageData.dateBasis
      });
    });
  }

  return {
    fetchPriceHistory: fetchPriceHistory,
    fetchPagePrice: fetchPagePrice
  };
}

var yahooFundProvider = createYahooFundProvider();

function fetchYahooFundPriceHistory(asset, startDate, endDate, callback) {
  yahooFundProvider.fetchPriceHistory(asset, startDate, endDate, callback);
}

function updateAssetPriceHistoryStatus(db, asset, fields, callback) {
  db.collection('assets').updateOne({ symbol: asset.symbol }, { $set: fields }, callback);
}

function findAssetPriceHistoryState(db, asset, callback) {
  db.collection('priceHistory').find({ symbol: asset.symbol }).toArray(function (historyErr, rows) {
    if (historyErr) {
      callback(historyErr);
      return;
    }
    db.collection('priceHistoryCoverage').find({ symbol: asset.symbol }).toArray(function (coverageErr, intervals) {
      callback(coverageErr, {
        rows: rows || [],
        intervals: intervals || []
      });
    });
  });
}

function saveCoverageForSource(db, asset, source, intervals, callback) {
  var collection = db.collection('priceHistoryCoverage');
  collection.deleteMany({ symbol: asset.symbol, source: source }, function (deleteErr) {
    if (deleteErr) {
      callback(deleteErr);
      return;
    }
    var updates = (intervals || []).map(function (interval) {
      return {
        updateOne: {
          filter: { coverageKey: interval.coverageKey },
          update: { $set: interval },
          upsert: true
        }
      };
    });
    collection.bulkWrite(updates, { ordered: true }, callback);
  });
}

function reconcileFailedCoverageWithSourceRanges(db, asset, sourceRanges, state, callback) {
  var rangesBySource = {};
  (sourceRanges || []).forEach(function (range) {
    if (!rangesBySource[range.source]) {
      rangesBySource[range.source] = [];
    }
    rangesBySource[range.source].push(range);
  });

  var changedSources = {};
  var retained = (state.intervals || []).filter(function (interval) {
    if (interval.status != 'FAILED') {
      return true;
    }
    var ranges = rangesBySource[interval.source] || [];
    var overlapsActiveRange = ranges.some(function (range) {
      return interval.endDate >= range.startDate && interval.startDate <= range.endDate;
    });
    if (!overlapsActiveRange) {
      changedSources[interval.source] = true;
    }
    return overlapsActiveRange;
  });
  var sources = Object.keys(changedSources);
  var index = 0;

  function next(err) {
    if (err) {
      callback(err);
      return;
    }
    if (index >= sources.length) {
      state.intervals = retained;
      callback(null, state);
      return;
    }
    var source = sources[index++];
    var sourceIntervals = retained.filter(function (interval) {
      return interval.source == source;
    });
    saveCoverageForSource(db, asset, source, sourceIntervals, next);
  }

  next();
}

function bootstrapAssetPriceHistoryCoverage(db, asset, sourceRanges, state, callback) {
  if (Number(asset.priceHistoryCoverageVersion || 0) >= 1) {
    callback(null, state);
    return;
  }

  var index = 0;
  function next(err) {
    if (err) {
      callback(err);
      return;
    }
    if (index >= sourceRanges.length) {
      updateAssetPriceHistoryStatus(db, asset, { priceHistoryCoverageVersion: 1 }, function (updateErr) {
        if (!updateErr) {
          asset.priceHistoryCoverageVersion = 1;
        }
        callback(updateErr, state);
      });
      return;
    }

    var range = sourceRanges[index++];
    var sourceIntervals = state.intervals.filter(function (interval) { return interval.source == range.source; });
    var rowsInRange = state.rows.filter(function (row) {
      return row.priceDate >= range.startDate && row.priceDate <= range.endDate;
    });
    var bootstrapped = historyCoverage.buildCompleteIntervalsFromRows(asset, range.source, rowsInRange);
    var normalized = historyCoverage.normalizeIntervals(asset, range.source, sourceIntervals.concat(bootstrapped));
    saveCoverageForSource(db, asset, range.source, normalized, function (saveErr) {
      if (!saveErr) {
        state.intervals = state.intervals.filter(function (interval) { return interval.source != range.source; }).concat(normalized);
      }
      next(saveErr);
    });
  }
  next();
}

function getHistoryFetcher(asset, historySource, options) {
  if (historySource == 'JQUANTS') {
    return fetchJQuantsDailyPriceHistory;
  }
  if (asset.assetType == 'GOLD') {
    return fetchGoldDailyPriceHistory;
  }
  if (asset.assetType == 'FUND' && options && options.yahooFundProvider) {
    return function (fundAsset, startDate, endDate, callback) {
      options.yahooFundProvider.fetchPriceHistory(fundAsset, startDate, endDate, callback);
    };
  }
  if (asset.assetType == 'FUND') {
    return fetchYahooFundPriceHistory;
  }
  return fetchYahooChartDailyPriceHistory;
}

function refreshAssetPriceHistory(db, asset, options, callback) {
  if (typeof options == 'function') {
    callback = options;
    options = {};
  }
  options = options || {};

  if (asset.assetSubType == 'MMF') {
    updateAssetPriceHistoryStatus(db, asset, {
      priceHistoryFetchedAt: new Date(),
      priceHistoryFetchStatus: 'IMPORTED_MMF_PRICE',
      priceHistoryFetchError: ''
    }, function (statusErr) {
      callback(statusErr, { ok: !statusErr, symbol: asset.symbol, skipped: true, reason: 'IMPORTED_MMF_PRICE' });
    });
    return;
  }

  var isStock = asset.assetType == 'STOCK' || asset.assetType == 'US_STOCK';
  var isFund = asset.assetType == 'FUND';
  var isGold = asset.assetType == 'GOLD';
  if (!isStock && !isFund && !isGold) {
    callback(null, { ok: true, symbol: asset.symbol, skipped: true, reason: 'NO_HISTORY_SOURCE' });
    return;
  }

  var now = options.now ? new Date(options.now) : new Date();
  var reportDate = getReportDate(now);
  var historyEndLimit = getHistoryEndLimitDate(asset, now);
  var publicationPendingCount = getFundPublicationPendingCount(asset, reportDate, historyEndLimit);
  var targetStartDate = getPriceHistoryTargetStartDate(asset.priceHistoryStartDate, reportDate);
  var sourceRanges = getPriceHistorySourceRanges(asset, reportDate, targetStartDate, historyEndLimit);
  var budget = options.budget || {
    remaining: Number(settings.get('PRICE_HISTORY_MAX_REQUESTS')),
    deadline: Date.now() + Number(settings.get('PRICE_HISTORY_MAX_DURATION_MS'))
  };
  var requestCount = 0;
  var inserted = 0;
  var updated = 0;
  var attemptedSessionDates = {};

  findAssetPriceHistoryState(db, asset, function (stateErr, state) {
    if (stateErr) {
      callback(stateErr);
      return;
    }
    bootstrapAssetPriceHistoryCoverage(db, asset, sourceRanges, state, function (bootstrapErr) {
      if (bootstrapErr) {
        callback(bootstrapErr);
        return;
      }
      reconcileFailedCoverageWithSourceRanges(db, asset, sourceRanges, state, function (reconcileErr) {
        if (reconcileErr) {
          callback(reconcileErr);
          return;
        }
        nextWindow();
      });
    });

    function finish(status, error, pendingCount, deferredCount, stop) {
      var totalPendingCount = Number(pendingCount || 0) + Number(deferredCount || 0) + publicationPendingCount;
      var completedDates = state.rows.filter(function (row) {
        return isPriceHistoryBoundsRow(row, asset);
      }).map(function (row) { return row.priceDate; }).sort();
      updateAssetPriceHistoryStatus(db, asset, {
        priceHistoryFetchedAt: new Date(),
        priceHistoryFetchStatus: status,
        priceHistoryFetchError: error || '',
        priceHistoryLatestDate: completedDates[completedDates.length - 1] || '',
        priceHistoryPendingSessions: totalPendingCount
      }, function (statusErr) {
        callback(statusErr, {
          ok: !statusErr && status != 'ERROR' && status != 'RATE_LIMITED',
          symbol: asset.symbol,
          skipped: requestCount === 0 && status == 'UP_TO_DATE',
          reason: status,
          error: error || '',
          stop: !!stop,
          historyRequests: requestCount,
          historyRows: inserted + updated,
          historyInserted: inserted,
          historyUpdated: updated,
          pendingSessions: totalPendingCount
        });
      });
    }

    function nextWindow() {
      var windows = historyCoverage.buildPendingWindows({
        asset: asset,
        sourceRanges: sourceRanges,
        rows: state.rows,
        intervals: state.intervals,
        nowText: budget.forceRetry ? '9999-12-31T23:59:59.999Z' : now.toISOString()
      });
      var deferredCount = Number(windows.deferredCount || 0);
      windows = windows.filter(function (window) {
        var alreadyAttempted = (window.expectedDates || []).some(function (date) {
          return attemptedSessionDates[window.source + '|' + date];
        });
        if (!alreadyAttempted) {
          return true;
        }
        deferredCount += window.expectedCount;
        return false;
      });

      if (!windows.length) {
        var status = deferredCount
          ? 'RETRY_SCHEDULED'
          : publicationPendingCount
            ? 'PENDING_PUBLICATION'
            : 'UP_TO_DATE';
        finish(status, '', 0, deferredCount, false);
        return;
      }
      if (budget.remaining <= 0 || (options.now ? now.getTime() : Date.now()) >= budget.deadline) {
        var pendingCount = windows.reduce(function (sum, window) { return sum + window.expectedCount; }, 0);
        finish('PARTIAL', '', pendingCount, deferredCount, false);
        return;
      }

      var window = windows[0];
      (window.expectedDates || []).forEach(function (date) {
        attemptedSessionDates[window.source + '|' + date] = true;
      });
      var historyFetcher = getHistoryFetcher(asset, window.source, options);
      budget.remaining--;
      budget.requests = Number(budget.requests || 0) + 1;
      requestCount++;

      historyFetcher(asset, window.startDate, window.endDate, function (fetchErr, rows) {
        rows = rows || [];
        var rateLimited = !!(fetchErr && fetchErr.message == 'HTTP 429');

        function saveAttempt(result) {
          var normalized = historyCoverage.classifyAttempt({
            asset: asset,
            window: window,
            rows: fetchErr ? [] : rows,
            allRows: state.rows.concat(fetchErr ? [] : rows),
            intervals: state.intervals,
            now: now,
            error: fetchErr ? fetchErr.message : '',
            rateLimited: rateLimited
          });
          saveCoverageForSource(db, asset, window.source, normalized, function (coverageErr) {
            if (coverageErr) {
              callback(coverageErr);
              return;
            }
            state.intervals = state.intervals.filter(function (interval) { return interval.source != window.source; }).concat(normalized);
            if (fetchErr) {
              var hasRetryableFailure = normalized.some(function (interval) { return interval.status == 'FAILED'; });
              if (!hasRetryableFailure) {
                finish('UP_TO_DATE', '', 0, 0, false);
                return;
              }
              finish(rateLimited ? 'RATE_LIMITED' : 'ERROR', fetchErr.message, window.expectedCount, 0, rateLimited);
              return;
            }
            inserted += result.inserted;
            updated += result.updated;
            state.rows = state.rows.concat(rows);
            nextWindow();
          });
        }

        if (fetchErr) {
          saveAttempt({ inserted: 0, updated: 0 });
          return;
        }
        upsertFetchedFxRows(db, rows.fxRows, function (fxUpsertErr) {
          if (fxUpsertErr) {
            callback(fxUpsertErr);
            return;
          }
          upsertPriceHistoryRows(db, rows, function (upsertErr, result) {
            if (upsertErr) {
              callback(upsertErr);
              return;
            }
            saveAttempt(result);
          });
        });
      });
    }
  });
}

function upsertFetchedFxRows(db, fxRows, callback) {
  if (!fxRows || fxRows.length === 0) {
    callback();
    return;
  }
  upsertFxRates(db, fxRows.map(function (row) {
    return {
      pair: 'USDJPY',
      rateDate: row.priceDate,
      rateType: 'DAILY_CLOSE',
      rate: row.close,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      source: row.source,
      sourceTimestamp: row.sourceTimestamp || '',
      sourceTimezone: row.sourceTimezone || '',
      dateBasis: row.dateBasis || '',
      sessionStatus: row.sessionStatus || '',
      fetchedAt: row.fetchedAt,
      status: row.status,
      error: row.error
    };
  }).filter(function (row) {
    return row.rateDate && isFinite(row.rate);
  }), callback);
}

function fetchStockPrice(symbol, callback) {
  fetchYahooChartPrice(symbol, function (err, result) {
    if (err) {
      fetchStockPriceFromYahooJapan(symbol, callback);
      return;
    }
    callback(null, result);
  });
}

function fetchGoldPrice(callback) {
  fetchYahooChartPrice('GC=F', function (goldErr, goldResult) {
    if (goldErr) {
      callback(goldErr);
      return;
    }

    fetchUsdJpyRate(function (fxErr, fxResult) {
      if (fxErr) {
        callback(fxErr);
        return;
      }

      var pricePerGramJpy = calculateGoldPricePerGramJpy(goldResult.price, fxResult.rate);
      if (!isFinite(pricePerGramJpy)) {
        callback(new Error('Gold JPY price not found'));
        return;
      }
      callback(null, {
        price: Math.round(pricePerGramJpy * 100) / 100,
        priceDate: goldResult.priceDate || fxResult.rateDate,
        fxRateDate: fxResult.rateDate,
        sourceTimestamp: goldResult.sourceTimestamp || '',
        sourceTimezone: goldResult.sourceTimezone || '',
        dateBasis: goldResult.dateBasis || 'PROVIDER_TIMESTAMP'
      });
    });
  });
}

function calculateGoldPricePerGramJpy(goldUsdPerTroyOunce, usdJpyRate) {
  if (typeof goldUsdPerTroyOunce != 'number' || !isFinite(goldUsdPerTroyOunce) ||
    typeof usdJpyRate != 'number' || !isFinite(usdJpyRate)) {
    return null;
  }
  return Math.round((goldUsdPerTroyOunce * usdJpyRate / 31.1034768) * 100) / 100;
}

function fetchUsdJpyRate(callback) {
  fetchYahooChartPrice('JPY=X', function (err, result) {
    if (err) {
      callback(err);
      return;
    }

    callback(null, {
      pair: 'USDJPY',
      rate: result.price,
      rateDate: result.priceDate,
      sourceTimestamp: result.sourceTimestamp || '',
      sourceTimezone: result.sourceTimezone || '',
      dateBasis: result.dateBasis || 'PROVIDER_TIMESTAMP',
      fetchedAt: new Date(),
      status: 'OK',
      error: ''
    });
  });
}

function fetchUsdJpyDailyRates(range, callback) {
  fetchYahooChartDailyRates('JPY=X', 'USDJPY', range, callback);
}

function parseStockPriceFromHtml(html, symbol) {
  var text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');

  var code = symbol.replace(/\.T$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  var match = text.match(new RegExp(code + '[\\s\\S]{0,500}?([0-9][0-9,]*(?:\\.[0-9]+)?)\\s+前日比'));
  if (!match) {
    match = text.match(/東証[\s\S]{0,500}?([0-9][0-9,]*(?:\.[0-9]+)?)\s+前日比/);
  }
  if (!match) {
    return null;
  }

  var price = Number(match[1].replace(/,/g, ''));
  return isFinite(price) ? price : null;
}

function fetchStockPriceFromYahooJapan(symbol, callback) {
  var url = 'https://finance.yahoo.co.jp/quote/' + encodeURIComponent(symbol);
  fetchText(url, function (err, html) {
    if (err) {
      callback(err);
      return;
    }

    var price = parseStockPriceFromHtml(html, symbol);
    if (!Number.isFinite(price) || price <= 0) {
      callback(new Error('Stock price not found'));
      return;
    }

    callback(null, {
      price: price,
      priceDate: getReportDate(),
      sourceTimestamp: '',
      sourceTimezone: dateDomains.REPORT_TIME_ZONE,
      dateBasis: 'FETCH_DATE_ESTIMATE'
    });
  });
}

function parseFundPriceFromHtml(html, sourceUrl) {
  var text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');

  var codeMatch = sourceUrl.match(/quote\/([^/?#]+)/);
  var match = null;
  if (codeMatch) {
    var code = codeMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    match = text.match(new RegExp(code + '[\\s\\S]{0,500}?([0-9][0-9,]*(?:\\.[0-9]+)?)\\s+前日比'));
  }

  if (!match) {
    match = text.match(/投資信託[\s\S]{0,500}?([0-9][0-9,]*(?:\.[0-9]+)?)\s+前日比/);
  }
  if (!match) {
    match = text.match(/基準価額[\s\S]{0,200}?([0-9][0-9,]*(?:\.[0-9]+)?)/);
  }
  if (!match) {
    return null;
  }

  var pricePer10000 = Number(match[1].replace(/,/g, ''));
  if (!isFinite(pricePer10000)) {
    return null;
  }

  return pricePer10000 / 10000;
}

function resolveYahooFundUpdateDate(monthDay, reportDate) {
  var match = String(monthDay || '').match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!match || !isValidDateText(reportDate)) {
    return '';
  }

  var year = Number(reportDate.slice(0, 4));
  var candidate = year + '-' + ('0' + match[1]).slice(-2) + '-' + ('0' + match[2]).slice(-2);
  if (!isValidDateText(candidate)) {
    return '';
  }
  if (candidate > reportDate) {
    candidate = (year - 1) + candidate.slice(4);
  }
  return candidate;
}

function parseYahooFundPage(html, sourceUrl, reportDate) {
  html = String(html || '');
  reportDate = reportDate || getReportDate();
  var tokenMatch = html.match(/\\?"jwtToken\\?"\s*:\s*\\?"([^"\\]+)\\?"/);
  var updateDateMatch = html.match(
    /\\?"priceBoard\\?"\s*:\s*\{[\s\S]{0,500}?\\?"updateDate\\?"\s*:\s*\\?"(\d{1,2}\/\d{1,2})\\?"/
  );
  var token = tokenMatch ? tokenMatch[1] : '';
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    token = '';
  }
  var priceDate = resolveYahooFundUpdateDate(updateDateMatch && updateDateMatch[1], reportDate);

  return {
    token: token,
    price: parseFundPriceFromHtml(html, sourceUrl),
    priceDate: priceDate || reportDate,
    dateBasis: priceDate ? 'PROVIDER_DATE' : 'FETCH_DATE_ESTIMATE'
  };
}

module.exports = {
  app: app,
  appVersion: APP_VERSION,
  signJwt: signJwt,
  verifyJwt: verifyJwt,
  normalizeNextPath: normalizeNextPath,
  normalizeAssetType: normalizeAssetType,
  normalizeFundAssetName: normalizeFundAssetName,
  normalizeAssetName: normalizeAssetName,
  makeSymbol: makeSymbol,
  parseSbiMmfPrice: parseSbiMmfPrice,
  parseSbiDistributionCsv: parseSbiDistributionCsv,
  parseSbiCsv: parseSbiCsv,
  parseFxCsv: parseFxCsv,
  parseGoldCsv: parseGoldCsv,
  buildCombinedSummaryTotals: buildCombinedSummaryTotals,
  calculateGoldPricePerGramJpy: calculateGoldPricePerGramJpy,
  buildGoldPriceHistoryRows: buildGoldPriceHistoryRows,
  buildPriceUpdateRows: buildPriceUpdateRows,
  getGoldHoldingStartDate: getGoldHoldingStartDate,
  findLatestBuyDatesBySymbol: findLatestBuyDatesBySymbol,
  findOldestBuyDatesBySymbol: findOldestBuyDatesBySymbol,
  findActiveQuantitySymbols: findActiveQuantitySymbols,
  findRemainingLotStartDatesBySymbol: findRemainingLotStartDatesBySymbol,
  isPriceHistoryBoundsRow: isPriceHistoryBoundsRow,
  getHistoryEndLimitDate: getHistoryEndLimitDate,
  getPriceHistoryTargetStartDate: getPriceHistoryTargetStartDate,
  getPriceHistorySourceRanges: getPriceHistorySourceRanges,
  isPriceHistorySourceRangeCovered: isPriceHistorySourceRangeCovered,
  getUncoveredPriceHistorySourceRanges: getUncoveredPriceHistorySourceRanges,
  getMergedJQuantsCoverage: getMergedJQuantsCoverage,
  getNextPriceHistoryWindow: getNextPriceHistoryWindow,
  getNextPriceHistorySourceWindow: getNextPriceHistorySourceWindow,
  upsertPriceHistoryRows: upsertPriceHistoryRows,
  refreshAssetPrice: refreshAssetPrice,
  refreshAssetPriceHistory: refreshAssetPriceHistory,
  makeLatestPriceHistoryRow: makeLatestPriceHistoryRow,
  makeFundPriceHistoryRow: makeFundPriceHistoryRow,
  parseYahooFundPriceHistory: parseYahooFundPriceHistory,
  createYahooFundProvider: createYahooFundProvider,
  parseYahooFundPage: parseYahooFundPage,
  parseYahooChartDailyRates: parseYahooChartDailyRates,
  parseYahooChartDailyPriceHistory: parseYahooChartDailyPriceHistory,
  parseJQuantsDailyPriceHistory: parseJQuantsDailyPriceHistory,
  fetchYahooChartDailyPriceHistory: fetchYahooChartDailyPriceHistory,
  fetchYahooFundPriceHistory: fetchYahooFundPriceHistory,
  fetchGoldDailyPriceHistory: fetchGoldDailyPriceHistory,
  countFailedAssetRefreshes: countFailedAssetRefreshes,
  parseFundPriceFromHtml: parseFundPriceFromHtml,
  parseStockPriceFromHtml: parseStockPriceFromHtml
};

function fetchFundPrice(asset, options, callback) {
  if (typeof options == 'function') {
    callback = options;
    options = {};
  }
  options = options || {};
  if (!asset.priceSourceUrl) {
    callback(new Error('Mapping required'));
    return;
  }

  var provider = options.yahooFundProvider || yahooFundProvider;
  var reportDate = getReportDate(options.now);
  provider.fetchPagePrice(asset, reportDate, function (pageErr, result) {
    if (!pageErr) {
      callback(null, result);
      return;
    }

    var historyEndDate = getConservativeFundHistoryEndDate(asset, reportDate);
    provider.fetchPriceHistory(asset, addDays(historyEndDate, -14), historyEndDate, function (historyErr, rows) {
      if (historyErr || !rows || !rows.length) {
        callback(historyErr || pageErr);
        return;
      }

      var latest = rows[rows.length - 1];
      callback(null, {
        price: latest.close / 10000,
        priceDate: latest.priceDate,
        sourceTimestamp: latest.sourceTimestamp || '',
        sourceTimezone: latest.sourceTimezone || dateDomains.REPORT_TIME_ZONE,
        dateBasis: latest.dateBasis || 'PROVIDER_DATE'
      });
    });
  });
}

function makeLatestPriceHistoryRow(asset, result) {
  if (!isFinite(result.price) || !isValidDateText(result.priceDate)) {
    return null;
  }

  var isFund = asset.assetType == 'FUND';
  var isStock = asset.assetType == 'STOCK' || asset.assetType == 'US_STOCK';
  var isGold = asset.assetType == 'GOLD';
  if (!isFund && !isStock && !isGold) {
    return null;
  }

  var price = isFund ? Math.round(result.price * 10000 * 10000) / 10000 : result.price;
  return {
    symbol: asset.symbol,
    assetType: asset.assetType,
    priceDate: result.priceDate,
    currency: asset.assetType == 'US_STOCK' ? 'USD' : 'JPY',
    open: price,
    high: price,
    low: price,
    close: price,
    volume: null,
    source: isFund ? 'YAHOO_FUND_SNAPSHOT' : isGold ? 'YAHOO_GOLD_SNAPSHOT' : 'YAHOO_CHART_SNAPSHOT',
    sourceTimestamp: result.sourceTimestamp || '',
    sourceTimezone: result.sourceTimezone || '',
    dateBasis: result.dateBasis || '',
    fxRateDate: result.fxRateDate || '',
    sessionStatus: 'SNAPSHOT',
    fetchedAt: new Date(),
    status: 'OK',
    error: ''
  };
}

function makeFundPriceHistoryRow(asset, result) {
  if (asset.assetType != 'FUND') {
    return null;
  }
  return makeLatestPriceHistoryRow(asset, result);
}

function shouldSaveLatestPriceHistoryRow(asset) {
  return asset.assetType != 'FUND';
}

function refreshAssetPrice(db, asset, options, callback) {
  if (typeof options == 'function') {
    callback = options;
    options = {};
  }
  options = options || {};

  if (asset.assetSubType == 'MMF') {
    var mmfUpdate = {
      latestPriceFetchedAt: new Date(),
      priceFetchStatus: 'IMPORTED_MMF_PRICE',
      priceFetchError: ''
    };
    if (options.usdJpyRate && isFinite(options.usdJpyRate.rate)) {
      mmfUpdate.latestFxRate = options.usdJpyRate.rate;
      mmfUpdate.latestFxRatePair = options.usdJpyRate.pair;
      mmfUpdate.latestFxRateDate = options.usdJpyRate.rateDate;
      mmfUpdate.latestFxRateDateBasis = options.usdJpyRate.dateBasis || '';
      mmfUpdate.latestFxRateSourceTimezone = options.usdJpyRate.sourceTimezone || '';
    }
    db.collection('assets').updateOne({ symbol: asset.symbol }, {
      $set: mmfUpdate
    }, function (updateErr) {
      callback(updateErr, { ok: !updateErr, symbol: asset.symbol, skipped: true, reason: 'IMPORTED_MMF_PRICE' });
    });
    return;
  }

  var isGold = asset.assetType == 'GOLD';
  var isFund = asset.assetType == 'FUND';
  var done = function (err, result) {
    var update;

    if (err) {
      update = {
        $set: {
          latestPriceFetchedAt: new Date(),
          priceFetchStatus: err.message == 'Mapping required' ? 'MAPPING_REQUIRED' : 'ERROR',
          priceFetchError: err.message
        }
      };
    } else {
      asset.latestPrice = result.price;
      asset.latestPriceDate = result.priceDate;
      asset.latestPriceDateBasis = result.dateBasis || '';
      asset.latestPriceSourceTimestamp = result.sourceTimestamp || '';
      asset.latestPriceSourceTimezone = result.sourceTimezone || '';
      update = {
        $set: {
          latestPrice: result.price,
          latestPriceDate: result.priceDate,
          latestPriceDateBasis: result.dateBasis || '',
          latestPriceSourceTimestamp: result.sourceTimestamp || '',
          latestPriceSourceTimezone: result.sourceTimezone || '',
          latestPriceFetchedAt: new Date(),
          priceFetchStatus: 'OK',
          priceFetchError: ''
        }
      };
      if (asset.assetType == 'US_STOCK' && options.usdJpyRate && isFinite(options.usdJpyRate.rate)) {
        update.$set.latestFxRate = options.usdJpyRate.rate;
        update.$set.latestFxRatePair = options.usdJpyRate.pair;
        update.$set.latestFxRateDate = options.usdJpyRate.rateDate;
        update.$set.latestFxRateDateBasis = options.usdJpyRate.dateBasis || '';
        update.$set.latestFxRateSourceTimezone = options.usdJpyRate.sourceTimezone || '';
      }
      if (asset.assetType == 'GOLD' && result.fxRateDate) {
        update.$set.latestFxRateDate = result.fxRateDate;
      }
    }

    db.collection('assets').updateOne({ symbol: asset.symbol }, update, function (updateErr) {
      if (updateErr || err) {
        callback(updateErr, err ? { ok: false, symbol: asset.symbol, error: err.message } : null);
        return;
      }

      if (!shouldSaveLatestPriceHistoryRow(asset)) {
        callback(null, { ok: true, symbol: asset.symbol });
        return;
      }

      var latestHistoryRow = makeLatestPriceHistoryRow(asset, result);
      if (!latestHistoryRow) {
        callback(null, { ok: true, symbol: asset.symbol });
        return;
      }

      upsertPriceHistoryRows(db, [latestHistoryRow], function (historyErr) {
        callback(historyErr, historyErr
          ? { ok: false, symbol: asset.symbol, error: historyErr.message }
          : { ok: true, symbol: asset.symbol, latestHistoryRows: 1 });
      });
    });
  };

  if (isFund) {
    fetchFundPrice(asset, options, done);
  } else if (isGold) {
    fetchGoldPrice(done);
  } else {
    fetchStockPrice(asset.symbol, done);
  }
}

function refreshAssetPrices(db, assets, callback) {
  var results = [];
  var delayMs = 800;
  var historyBudget = {
    remaining: Number(settings.get('PRICE_HISTORY_MAX_REQUESTS')),
    deadline: Date.now() + Number(settings.get('PRICE_HISTORY_MAX_DURATION_MS')),
    requests: 0,
    forceRetry: !!priceRefreshJob.targetSymbol
  };

  priceRefreshJob.totalAssets = assets.length;
  priceRefreshJob.processedAssets = 0;
  priceRefreshJob.currentSymbol = '';

  if (assets.length === 0) {
    callback(null, results);
    return;
  }

  var hasUsdPricedAsset = assets.some(function (asset) {
    return asset.assetType == 'US_STOCK' || asset.assetSubType == 'MMF';
  });

  function refreshAll(usdJpyRate) {
    var index = 0;

    function next() {
      if (index >= assets.length) {
        callback(null, results);
        return;
      }

      var asset = assets[index];
      index++;
      priceRefreshJob.currentSymbol = asset.symbol;

      refreshAssetPrice(db, asset, { usdJpyRate: usdJpyRate }, function (err, result) {
        if (err) {
          results.push({ ok: false, symbol: asset.symbol, error: err.message });
        } else {
          results.push(result);
        }

        if (result && result.error == 'HTTP 429') {
          callback(null, results.concat([{ ok: false, symbol: '*', error: 'Rate limited; stopped remaining price refreshes' }]));
          return;
        }

        refreshAssetPriceHistory(db, asset, { budget: historyBudget }, function (historyErr, historyResult) {
          if (historyErr) {
            results.push({ ok: false, symbol: asset.symbol, error: historyErr.message });
          } else if (historyResult && !historyResult.skipped) {
            results.push(Object.assign({ type: 'PRICE_HISTORY' }, historyResult));
          }

          priceRefreshJob.processedAssets = index;
          priceRefreshJob.historyRequests = historyBudget.requests;
          priceRefreshJob.pendingSessions += Number(historyResult && historyResult.pendingSessions || 0);
          priceRefreshJob.results = results.slice(-100);

          if (historyResult && historyResult.stop) {
            priceRefreshJob.currentSymbol = '';
            callback(null, results.concat([{ ok: false, symbol: '*', error: 'Rate limited; stopped remaining history refreshes' }]));
            return;
          }

          setTimeout(next, delayMs);
        });
      });
    }

    next();
  }

  if (hasUsdPricedAsset) {
    getLatestFxRate(db, 'USDJPY', function (rateErr, usdJpyRate) {
      if (rateErr) {
        callback(rateErr);
        return;
      }
      refreshAll(usdJpyRate);
    });
  } else {
    refreshAll(null);
  }
}

function scanStockSplitsSequentially(db, assets, firstTradeDates, callback) {
  stockSplitScan.findScanStartDates(db, firstTradeDates, function (startErr, startDates) {
    if (startErr) { callback(startErr); return; }
    var index = 0;
    var results = [];
    function next() {
      if (index >= assets.length) { callback(null, results); return; }
      var asset = assets[index++];
      priceRefreshJob.currentSymbol = 'Split scan: ' + asset.symbol;
      stockSplitScan.scanSymbol(db, asset.symbol, startDates[asset.symbol], getReportDate(), fetchText, function (err, result) {
        results.push(err ? { ok: false, symbol: asset.symbol, type: 'SPLIT_SCAN', error: err.message } : Object.assign({ type: 'SPLIT_SCAN' }, result));
        priceRefreshJob.results = priceRefreshJob.results.concat(results.slice(-1)).slice(-100);
        setTimeout(next, 800);
      });
    }
    next();
  });
}

function startImportSplitScanJob(symbols) {
  symbols.forEach(function (symbol) {
    if (importSplitScanJob.queued.indexOf(symbol) < 0) importSplitScanJob.queued.push(symbol);
  });
  if (importSplitScanJob.status == 'RUNNING' || !importSplitScanJob.queued.length) return;
  importSplitScanJob.status = 'RUNNING';
  importSplitScanJob.results = [];
  setTimeout(function () {
    withDb(function (err, db, close) {
      if (err) { importSplitScanJob.status = 'ERROR'; importSplitScanJob.error = err.message; return; }
      function fail(error) {
        close();
        importSplitScanJob.status = 'ERROR';
        importSplitScanJob.error = error.message;
        importSplitScanJob.currentSymbol = '';
      }
      function next() {
        var symbol = importSplitScanJob.queued.shift();
        if (!symbol) { close(); importSplitScanJob.status = 'COMPLETED'; importSplitScanJob.currentSymbol = ''; return; }
        importSplitScanJob.currentSymbol = symbol;
        db.collection('transactions').find({ symbol: symbol }).toArray(function (findErr, docs) {
          if (findErr) { fail(findErr); return; }
          stockSplitScan.findScanStartDates(db, findFirstStockTradeDates(docs), function (startErr, dates) {
            if (startErr) { fail(startErr); return; }
            stockSplitScan.scanSymbol(db, symbol, dates[symbol], getReportDate(), fetchText, function (scanErr, result) {
              importSplitScanJob.results.push(scanErr ? { ok: false, symbol: symbol, error: scanErr.message } : result);
              setTimeout(next, 800);
            });
          });
        });
      }
      next();
    });
  }, 0);
}

function getPriceRefreshStatus() {
  return {
    status: priceRefreshJob.status,
    startedAt: priceRefreshJob.startedAt,
    finishedAt: priceRefreshJob.finishedAt,
    ok: priceRefreshJob.ok,
    failed: priceRefreshJob.failed,
    error: priceRefreshJob.error,
    totalAssets: priceRefreshJob.totalAssets,
    processedAssets: priceRefreshJob.processedAssets,
    currentSymbol: priceRefreshJob.currentSymbol,
    historyRequests: priceRefreshJob.historyRequests,
    pendingSessions: priceRefreshJob.pendingSessions,
    results: priceRefreshJob.results,
    importSplitScan: importSplitScanJob
  };
}

function finishPriceRefreshJob(fields) {
  Object.assign(priceRefreshJob, fields, {
    finishedAt: new Date().toISOString(),
    currentSymbol: ''
  });
}

function countFailedAssetRefreshes(results) {
  var failedSymbols = {};
  (results || []).filter(function (result) {
    return result && !result.ok && result.symbol && result.symbol != '*';
  }).forEach(function (result) {
    failedSymbols[result.symbol] = true;
  });
  return Object.keys(failedSymbols).length;
}

function startPriceRefreshJob(targetSymbol) {
  if (priceRefreshJob.status == 'RUNNING') {
    return false;
  }

  priceRefreshJob = {
    status: 'RUNNING',
    startedAt: new Date().toISOString(),
    finishedAt: '',
    ok: 0,
    failed: 0,
    error: '',
    totalAssets: 0,
    processedAssets: 0,
    currentSymbol: '',
    historyRequests: 0,
    pendingSessions: 0,
    results: [],
    targetSymbol: targetSymbol || ''
  };

  setTimeout(function () {
    withDb(function (err, db, close) {
      function fail(error) {
        if (close) {
          close();
          close = null;
        }
        finishPriceRefreshJob({
          status: 'ERROR',
          ok: 0,
          failed: 0,
          error: error && error.message ? error.message : String(error || 'Unknown price refresh error')
        });
      }

      if (err) {
        fail(err);
        return;
      }

      findAllTransactions(db, function (findErr, transactionDocs) {
        if (findErr) {
          fail(findErr);
          return;
        }

        findGoldHolding(db, function (goldErr, goldHolding) {
          if (goldErr) {
            fail(goldErr);
            return;
          }

          var docs = addGoldTransaction(transactionDocs, goldHolding);
          var summaryRows = buildPortfolioSummary(docs);
          syncAssetsFromSummary(db, summaryRows, function (syncErr) {
            if (syncErr) {
              fail(syncErr);
              return;
            }

            loadSummaryAssets(db, summaryRows, function (assetErr, assetsBySymbol) {
              if (assetErr) {
                fail(assetErr);
                return;
              }

              var activeSymbols = findActiveQuantitySymbols(docs);
              var adjustedSummaryRows = buildPortfolioSummary(docs, assetsBySymbol);
              adjustedSummaryRows.forEach(function (row) {
                var active = isFinite(row.netQty) && Math.abs(row.netQty) > 0.0000001;
                if (row.assetType == 'STOCK') activeSymbols[row.symbol] = active;
                else if (active) activeSymbols[row.symbol] = true;
              });
              var historyStartDatesBySymbol = findOldestBuyDatesBySymbol(docs);
              var firstStockTradeDates = findFirstStockTradeDates(docs);
              var historyToday = getReportDate();

              var assets = Object.keys(assetsBySymbol)
                .filter(function (symbol) { return activeSymbols[symbol]; })
                .filter(function (symbol) { return !targetSymbol || symbol == targetSymbol; })
                .map(function (symbol) {
                  return Object.assign({}, assetsBySymbol[symbol], {
                    priceHistoryStartDate: getPriceHistoryTargetStartDate(
                      historyStartDatesBySymbol[symbol],
                      historyToday
                    )
                  });
                });

              refreshAssetPrices(db, assets, function (refreshErr, results) {
                if (refreshErr) {
                  if (close) close();
                  finishPriceRefreshJob({ status: 'ERROR', ok: 0, failed: assets.length, error: refreshErr.message });
                  return;
                }
                var stockAssets = assets.filter(function (asset) { return asset.assetType == 'STOCK'; });
                scanStockSplitsSequentially(db, stockAssets, firstStockTradeDates, function (scanErr, scanResults) {
                  if (close) { close(); close = null; }
                  var allResults = results.concat(scanResults || []);
                  priceRefreshJob.results = allResults.slice(-100);
                  var failed = countFailedAssetRefreshes(allResults);
                  finishPriceRefreshJob({ status: scanErr ? 'ERROR' : 'COMPLETED',
                    ok: Math.max(0, assets.length - failed), failed: failed,
                    error: scanErr ? scanErr.message : '' });
                });
              });
            });
          });
        });
      });
    });
  }, 0);

  return true;
}

const findTransactions = function (db, page, pageSize, symbol, callback) {
  const filter = symbol ? { symbol } : {};
  const collection = db.collection('transactions');
  var skip = (page - 1) * pageSize;

  collection.countDocuments(function (countErr, total) {
    if (countErr) {
      callback(countErr);
      return;
    }

    collection.find(filter).sort({ tradeDateTime: -1, symbol: 1 }).skip(skip).limit(pageSize).toArray(function (err, docs) {
      callback(err, docs, total);
    });
  }, filter);
}

const findAllTransactions = function (db, callback) {
  const collection = db.collection('transactions');
  collection.find().sort({ tradeDateTime: 1, symbol: 1 }).toArray(function (err, docs) {
    callback(err, docs);
  });
}

app.get('/', function (req, res) {
  res.redirect('/summary');
});

function protocolLabel(value) {
  if (value === 'https') return 'HTTPS';
  if (value === 'http') return 'HTTP';
  return 'Invalid';
}

app.get('/network', function (req, res) {
  var peer = req.socket.remoteAddress;
  var trusted = req.app.get('trust proxy fn')(peer, 0);
  var forwarded = req.get('X-Forwarded-Proto');
  var client = req.ip;
  res.render('network.ejs', {
    peer: authConfiguration.isPlainIp(peer) ? peer : 'Invalid',
    clientIp: authConfiguration.isPlainIp(client) ? client : 'Invalid',
    trusted: trusted,
    forwarded: forwarded === undefined ? 'Absent' :
      forwarded.includes(',') ? 'Multiple values' : protocolLabel(forwarded),
    protocol: protocolLabel(req.protocol),
    secure: req.secure,
    hsts: res.hasHeader('Strict-Transport-Security')
  });
});

function renderImport(res, result = null, selected = null) {
  const receipts = {};
  const render = () => res.render('import.ejs', {
    result, error: null, receipts, importSources, selected
  });
  if (!fs.existsSync(DB_PATH)) return render();
  withDb((err, db, close) => {
    if (err) return res.status(500).send('Could not open import history.');
    db.readImports(selected, (readError, rows) => {
      close();
      if (readError) return res.status(500).send('Could not read import history.');
      for (const row of rows) {
        const receipt = JSON.parse(row.summary);
        if (row.details) receipt.details = JSON.parse(row.details);
        receipts[receipt.kind] = receipt;
      }
      render();
    });
  });
}

app.get('/import', function (req, res) {
  renderImport(res, null, typeof req.query.added === 'string' ? req.query.added : null);
});

function readCsvUpload(req, res, callback) {
  var file = req.csvFile;
  if (!file) {
    return res.status(400).render('import.ejs', { result: null, error: 'CSV file is required.' });
  }

  var uploadPath = file.filepath || file.path;
  fs.readFile(uploadPath, function (err, buffer) {
    fs.unlink(uploadPath, function (unlinkErr) {
      if (unlinkErr) console.error('Could not remove temporary CSV:', unlinkErr.code);
    });
    if (err) {
      return res.status(400).render('import.ejs', { result: null, error: err.message });
    }
    callback(buffer, file.originalFilename || file.name);
  });
}

app.post(['/import/sbi', '/import/fx'], function (req, res) {
  readCsvUpload(req, res, function (buffer, sourceFile) {
    let upload;
    try {
      upload = req.path === '/import/fx'
        ? { kind: 'fx', docs: parseFxCsv(buffer, sourceFile || 'fx.csv') }
        : parseSbiUpload(buffer, sourceFile || 'sbi.csv');
    } catch (error) {
      return res.status(400).render('import.ejs', { result: null, error: error.message });
    }
    withDb(async (err, db, close) => {
      if (err) return res.status(500).render('import.ejs', { result: null, error: err.message });
      let result;
      try {
        result = await db.saveImport(upload.kind, upload.docs);
      } catch (error) {
        return res.status(500).render('import.ejs', { result: null, error: error.message });
      } finally {
        close();
      }
      const fx = upload.kind === 'fx';
      if (!fx) startImportSplitScanJob(Object.keys(findFirstStockTradeDates(upload.docs)));
      result.label = fx ? 'FX CSV' : 'SBI CSV';
      result.link = result.inserted ? '/import?added=' + result.id : '/import';
      result.linkText = result.inserted ? 'View newly added records' : 'View import status';
      renderImport(res, result);
    });
  });
});

app.post('/import/gold', function (req, res) {
  readCsvUpload(req, res, function (buffer, sourceFile) {
    var holding;
    try {
      holding = parseGoldCsv(buffer, sourceFile || 'gold.csv');
    } catch (parseErr) {
      res.status(400).render('import.ejs', { result: null, error: parseErr.message });
      return;
    }

    withDb(function (dbErr, db, close) {
      if (dbErr) {
        res.status(500).render('import.ejs', { result: null, error: dbErr.message });
        return;
      }

      importGoldHolding(db, holding, function (importErr, result) {
        if (importErr) {
          close();
          res.status(500).render('import.ejs', { result: null, error: importErr.message });
          return;
        }

        importTransactions(db, holding.transactions || [], function (txErr, txResult) {
          close();
          if (txErr) {
            res.status(500).render('import.ejs', { result: null, error: txErr.message });
            return;
          }

          result.label = 'Gold CSV';
          result.link = '/transactions';
          result.linkText = 'View imported gold transactions';
          result.extra = 'Gold grams: ' + holding.grams + ', buy amount JPY: ' + holding.buyAmount +
            ', transaction rows: ' + txResult.total;
          result.transactionInserted = txResult.inserted;
          result.transactionUpdated = txResult.updated;
          res.render('import.ejs', { result: result, error: null });
        });
      });
    });
  });
});

app.post('/fx/import-sample', function (req, res) {
  var samplePath = path.join(__dirname, 'samples', 'kessai20260610.csv');
  fs.readFile(samplePath, function (readErr, buffer) {
    if (readErr) {
      res.status(400).send(readErr.message);
      return;
    }

    var docs;
    try {
      docs = parseFxCsv(buffer, 'kessai20260610.csv');
    } catch (parseErr) {
      res.status(400).send(parseErr.message);
      return;
    }

    withDb(function (dbErr, db, close) {
      if (dbErr) {
        res.status(500).send(dbErr.message);
        return;
      }

      importFxTrades(db, docs, function (importErr, result) {
        close();
        if (importErr) {
          res.status(500).send(importErr.message);
          return;
        }

        res.redirect('/summary?message=' + encodeURIComponent('FX import finished. Imported rows: ' + result.total));
      });
    });
  });
});

app.get('/transactions', function (req, res) {
  const symbol = typeof req.query.symbol === 'string' ? req.query.symbol : '';
  const pageUrl = n => '/transactions?' + new URLSearchParams(symbol ? { symbol, page: n } : { page: n });
  var pageSize = 30;
  var page = parseInt(req.query.page, 10);
  if (isNaN(page) || page < 1) {
    page = 1;
  }

  withDb(function (err, db, close) {
    if (err) {
      res.status(500).send(err.message);
      return;
    }

    findTransactions(db, page, pageSize, symbol, function (findErr, docs, total) {
      close();
      if (findErr) {
        res.status(500).send(findErr.message);
        return;
      }

      var totalPages = Math.max(1, Math.ceil(total / pageSize));
      if (page > totalPages) {
        res.redirect(pageUrl(totalPages));
        return;
      }

      res.render('transactions.ejs', {
        symbol, pageUrl,
        listitem: docs,
        pagination: {
          page: page,
          pageSize: pageSize,
          total: total,
          totalPages: totalPages,
          hasPrevious: page > 1,
          hasNext: page < totalPages,
          previousPage: page - 1,
          nextPage: page + 1,
          start: total === 0 ? 0 : (page - 1) * pageSize + 1,
          end: Math.min(page * pageSize, total)
        }
      });
    });
  });
});

app.get('/trade-chart', function (req, res) {
  withDb(function (err, db, close) {
    if (err) {
      res.status(500).send(err.message);
      return;
    }

    findAllTransactions(db, function (findErr, docs) {
      if (findErr) {
        close();
        res.status(500).send(findErr.message);
        return;
      }

      findGoldHolding(db, function (goldErr, goldHolding) {
        if (goldErr) {
          close();
          res.status(500).send(goldErr.message);
          return;
        }

        var docsWithGold = addGoldTransaction(docs, goldHolding);
        var assets = buildTradeChartData(docsWithGold);
        var symbols = assets.map(function (asset) { return asset.symbol; });

        if (symbols.length === 0) {
          close();
          res.render('trade-chart.ejs', {
            assets: assets,
            reportDate: getReportDate(),
            chartDataJson: JSON.stringify(assets).replace(/</g, '\\u003c')
          });
          return;
        }

        var summaryRows = buildPortfolioSummary(docsWithGold);
        loadSummaryAssets(db, summaryRows, function (assetErr, assetsBySymbol) {
          if (assetErr) {
            close();
            res.status(500).send(assetErr.message);
            return;
          }

          db.collection('priceHistory').find({ symbol: { $in: symbols } }).toArray(function (historyErr, historyRows) {
            close();
            if (historyErr) {
              res.status(500).send(historyErr.message);
              return;
            }

            var reportDate = getReportDate();
            var summaryReport = buildPortfolioSummaryReport(docsWithGold, assetsBySymbol, mapPriceHistoryBySymbol(historyRows), reportDate);
            sortTradeChartAssetsBySummaryRows(assets, summaryReport.rows);
            attachPriceHistoryToTradeChartData(assets, historyRows, assetsBySymbol, reportDate);
            res.render('trade-chart.ejs', {
              assets: assets,
              reportDate: reportDate,
              chartDataJson: JSON.stringify(assets).replace(/</g, '\\u003c')
            });
          });
        });
      });
    });
  });
});

function getDailyReportDate(value) {
  value = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : getReportDate();
}

function mapRowsBySymbol(rows) {
  var mapped = {};
  (rows || []).forEach(function (row) {
    if (!mapped[row.symbol]) {
      mapped[row.symbol] = [];
    }
    mapped[row.symbol].push(row);
  });
  return mapped;
}

function buildPriceUpdateRows(summaryRows, assetsBySymbol, historyRows, coverageRows, transactions, now) {
  var historyBySymbol = mapRowsBySymbol(historyRows);
  var coverageBySymbol = mapRowsBySymbol(coverageRows);
  var activeSymbols = findActiveQuantitySymbols(transactions);
  var oldestBuyDates = findOldestBuyDatesBySymbol(transactions);
  now = now ? new Date(now) : new Date();
  var reportDate = getReportDate(now);

  summaryRows.forEach(function (row) {
    var active = isFinite(row.netQty) && Math.abs(row.netQty) > 0.0000001;
    if (row.assetType == 'STOCK') activeSymbols[row.symbol] = active;
    else if (active) activeSymbols[row.symbol] = true;
  });

  return summaryRows.filter(function (row) {
    return activeSymbols[row.symbol];
  }).map(function (row) {
    var asset = Object.assign({}, assetsBySymbol[row.symbol] || {}, {
      symbol: row.symbol,
      name: row.name,
      code: row.code,
      assetType: row.assetType,
      assetSubType: row.assetSubType || '',
      priceHistoryStartDate: getPriceHistoryTargetStartDate(oldestBuyDates[row.symbol], reportDate)
    });
    var rows = historyBySymbol[row.symbol] || [];
    var intervals = coverageBySymbol[row.symbol] || [];
    var historyEndLimit = getHistoryEndLimitDate(asset, now);
    var publicationPendingCount = getFundPublicationPendingCount(asset, reportDate, historyEndLimit);
    var sourceRanges = asset.assetSubType == 'MMF' ? [] : getPriceHistorySourceRanges(
      asset,
      reportDate,
      asset.priceHistoryStartDate,
      historyEndLimit
    );
    var displayIntervals = intervals.slice();

    sourceRanges.forEach(function (range) {
      var rangeRows = rows.filter(function (historyRow) {
        return historyRow.priceDate >= range.startDate && historyRow.priceDate <= range.endDate;
      });
      var sourceIntervals = displayIntervals.filter(function (interval) { return interval.source == range.source; });
      var completed = historyCoverage.buildCompleteIntervalsFromRows(asset, range.source, rangeRows);
      var normalized = historyCoverage.normalizeIntervals(asset, range.source, sourceIntervals.concat(completed));
      displayIntervals = displayIntervals.filter(function (interval) { return interval.source != range.source; }).concat(normalized);
    });

    var summary = historyCoverage.summarizeCoverage(
      asset,
      sourceRanges,
      rows,
      displayIntervals,
      now.toISOString()
    );
    if (asset.assetSubType == 'MMF') {
      summary.status = asset.priceFetchError ? 'FAILED' : 'UP_TO_DATE';
      summary.pendingCount = 0;
      summary.firstCompletedDate = '';
      summary.lastCompletedDate = '';
      summary.latestSnapshotDate = asset.latestPriceDate || '';
    } else if (publicationPendingCount) {
      summary.pendingCount += publicationPendingCount;
      if (summary.status == 'UP_TO_DATE') {
        summary.status = 'PENDING_PUBLICATION';
      }
    }
    var fundQuoteFailed = asset.assetType == 'FUND' && asset.priceFetchStatus == 'ERROR';
    if (asset.assetSubType != 'MMF' &&
      (fundQuoteFailed || asset.priceHistoryFetchStatus == 'ERROR' || asset.priceHistoryFetchStatus == 'RATE_LIMITED')) {
      summary.status = 'FAILED';
    }

    var failedIntervals = displayIntervals.filter(function (interval) { return interval.status == 'FAILED'; });
    var retryDates = failedIntervals.map(function (interval) { return interval.retryAfter; }).filter(Boolean).sort();
    var attemptDates = displayIntervals.map(function (interval) { return interval.lastAttemptAt; }).filter(Boolean).sort();
    return {
      symbol: row.symbol,
      code: row.code,
      name: row.name,
      assetType: row.assetType,
      assetSubType: row.assetSubType || '',
      currentPrice: asset.latestPrice != null ? asset.latestPrice : row.latestPrice,
      currentPriceDate: asset.latestPriceDate || row.latestPriceDate || '',
      currentPriceDateBasis: asset.latestPriceDateBasis || row.latestPriceDateBasis || '',
      currentPriceSourceTimezone: asset.latestPriceSourceTimezone || row.latestPriceSourceTimezone || '',
      priceStatus: asset.priceFetchStatus || row.priceFetchStatus || '',
      priceError: asset.priceFetchError || row.priceFetchError || '',
      historyStatus: asset.priceHistoryFetchStatus || '',
      historyError: asset.priceHistoryFetchError || '',
      firstCompletedDate: summary.firstCompletedDate,
      lastCompletedDate: summary.lastCompletedDate,
      latestSnapshotDate: summary.latestSnapshotDate,
      pendingCount: summary.pendingCount,
      deferredCount: summary.deferredCount,
      nextRetryAt: retryDates[0] || '',
      lastAttemptAt: attemptDates[attemptDates.length - 1] || asset.priceHistoryFetchedAt || '',
      status: summary.status,
      sources: sourceRanges.map(function (range) { return range.source; }).join(', ') || (asset.assetSubType == 'MMF' ? 'SBI CSV' : ''),
      intervals: displayIntervals.sort(function (a, b) {
        return b.startDate.localeCompare(a.startDate) || a.source.localeCompare(b.source);
      }),
      pendingWindows: summary.pendingWindows
    };
  });
}

function findLatestDailyReport(db, callback) {
  db.collection('dailyReports').find().sort({ reportDate: -1 }).limit(1).toArray(function (err, docs) {
    if (err) {
      callback(err);
      return;
    }
    callback(null, docs[0] || null);
  });
}

function findDailyReportForRequest(db, reportDate, callback) {
  if (reportDate) {
    db.collection('dailyReports').findOne({ reportDate: reportDate }, callback);
    return;
  }
  findLatestDailyReport(db, callback);
}

function saveDailyReport(db, report, callback) {
  db.collection('dailyReports').updateOne(
    { reportDate: report.reportDate },
    { $set: report },
    { upsert: true },
    callback
  );
}

function renderDailyReportPage(req, res, options) {
  options = options || {};
  withDb(function (err, db, close) {
    if (err) {
      res.status(500).send(err.message);
      return;
    }

    var requestedDate = req.query.date && getDailyReportDate(req.query.date);
    findDailyReportForRequest(db, requestedDate, function (reportErr, report) {
      if (reportErr) {
        close();
        res.status(500).send(reportErr.message);
        return;
      }

      buildDailyReportSnapshot(db, requestedDate || getDailyReportDate(), function (snapshotErr, snapshot) {
        close();
        if (snapshotErr) {
          res.status(500).send(snapshotErr.message);
          return;
        }

        res.render('daily-report.ejs', {
          report: options.report || report,
          snapshot: options.snapshot || snapshot,
          chatGptPrompt: buildChatGptReportPrompt(options.snapshot || snapshot),
          chatGptPromptCn: buildChineseChatGptReportPrompt(options.snapshot || snapshot),
          chatGptPromptJa: buildJapaneseChatGptReportPrompt(options.snapshot || snapshot),
          error: options.error || req.query.error || '',
          message: options.message || req.query.message || '',
          hasOpenAiKey: !!settings.get('OPENAI_API_KEY')
        });
      });
    });
  });
}

app.get('/daily-report', function (req, res) {
  renderDailyReportPage(req, res);
});

app.post('/daily-report/generate', function (req, res) {
  var reportDate = getDailyReportDate(req.body.reportDate);
  withDb(function (err, db, close) {
    if (err) {
      res.status(500).send(err.message);
      return;
    }

    buildDailyReportSnapshot(db, reportDate, function (snapshotErr, snapshot) {
      close();
      if (snapshotErr) {
        res.status(500).send(snapshotErr.message);
        return;
      }

      generateDailyReport(snapshot, function (generateErr, generated) {
        if (generateErr) {
          renderDailyReportPage(req, res, { snapshot: snapshot, error: generateErr.message });
          return;
        }

        var doc = {
          reportDate: reportDate,
          reportTimeZone: dateDomains.REPORT_TIME_ZONE,
          createdAt: new Date().toISOString(),
          model: generated.model,
          responseId: generated.responseId,
          markdown: generated.markdown,
          sources: generated.sources,
          snapshot: snapshot,
          disclaimer: 'For personal analysis only. Not tax, legal, or investment advice.'
        };

        withDb(function (saveOpenErr, saveDb, saveClose) {
          if (saveOpenErr) {
            res.status(500).send(saveOpenErr.message);
            return;
          }

          saveDailyReport(saveDb, doc, function (saveErr) {
            saveClose();
            if (saveErr) {
              res.status(500).send(saveErr.message);
              return;
            }
            res.redirect('/daily-report?date=' + encodeURIComponent(reportDate) + '&message=' + encodeURIComponent('Daily report generated.'));
          });
        });
      });
    });
  });
});
app.get('/prices', function (req, res) {
  withDb(function (err, db, close) {
    if (err) {
      res.status(500).send(err.message);
      return;
    }
    findAllTransactions(db, function (findErr, transactionDocs) {
      if (findErr) {
        close();
        res.status(500).send(findErr.message);
        return;
      }
      findGoldHolding(db, function (goldErr, goldHolding) {
        if (goldErr) {
          close();
          res.status(500).send(goldErr.message);
          return;
        }
        var docs = addGoldTransaction(transactionDocs, goldHolding);
        var summaryRows = buildPortfolioSummary(docs);
        var symbols = summaryRows.map(function (row) { return row.symbol; });
        loadSummaryAssets(db, summaryRows, function (assetErr, assetsBySymbol) {
          if (assetErr) {
            close();
            res.status(500).send(assetErr.message);
            return;
          }
          db.collection('priceHistory').find({ symbol: { $in: symbols } }).toArray(function (historyErr, historyRows) {
            if (historyErr) {
              close();
              res.status(500).send(historyErr.message);
              return;
            }
            db.collection('priceHistoryCoverage').find({ symbol: { $in: symbols } }).toArray(function (coverageErr, coverageRows) {
              if (coverageErr) { close(); res.status(500).send(coverageErr.message); return; }
              db.collection('stockSplits').find().toArray(function (splitErr, splitRows) {
                if (splitErr) { close(); res.status(500).send(splitErr.message); return; }
                db.collection('stockSplitScans').find().toArray(function (scanErr, scanRows) {
                  close();
                  if (scanErr) { res.status(500).send(scanErr.message); return; }
                  var pending = splitRows.filter(function (row) { return row.status == 'PENDING'; }).map(function (row) {
                    return Object.assign({}, row, { preview: stockSplitActions.previewCandidate(docs, assetsBySymbol[row.symbol], row, getReportDate(), historyRows) });
                  });
                  res.render('prices.ejs', {
                    rows: buildPriceUpdateRows(buildPortfolioSummary(docs, assetsBySymbol), assetsBySymbol, historyRows, coverageRows, docs),
                    reportDate: getReportDate(),
                    refreshStatus: getPriceRefreshStatus(),
                    stockSplitCandidates: pending,
                    confirmedSplits: splitRows.filter(function (row) { return row.status == 'CONFIRMED' && row.operation != 'REMOVE'; }),
                    splitScanAlerts: scanRows.filter(function (row) { return row.status == 'FAILED' || row.warning; }),
                    message: req.query.message || ''
                  });
                });
              });
            });
          });
        });
      });
    });
  });
});

function splitActionRedirect(res, message) {
  res.redirect('/prices?message=' + encodeURIComponent(message));
}

app.post('/prices/splits/manual', function (req, res) {
  withDb(function (err, db, close) {
    if (err) { res.status(500).send(err.message); return; }
    stockSplitActions.addManualCandidate(db, req.body).then(function () {
      close();
      splitActionRedirect(res, 'Manual split added as pending. Review its impact below and confirm it.');
    }, function (actionErr) {
      close();
      splitActionRedirect(res, actionErr.message);
    });
  });
});

app.post('/prices/splits/:id/confirm', function (req, res) {
  withDb(function (err, db, close) {
    if (err) { res.status(500).send(err.message); return; }
    stockSplitActions.changeStatus(db, req.params.id, 'CONFIRMED').then(function (event) {
      close();
      splitActionRedirect(res, 'Split confirmed for ' + event.symbol + ' on ' + event.exDate + '. Portfolio calculations now use it.');
    }, function (actionErr) {
      close();
      splitActionRedirect(res, actionErr.message);
    });
  });
});

app.post('/prices/splits/:id/dismiss', function (req, res) {
  withDb(function (err, db, close) {
    if (err) { res.status(500).send(err.message); return; }
    stockSplitActions.changeStatus(db, req.params.id, 'DISMISSED').then(function (event) {
      close();
      splitActionRedirect(res, 'Split dismissed for ' + event.symbol + '.');
    }, function (actionErr) {
      close();
      splitActionRedirect(res, actionErr.message);
    });
  });
});

app.get('/prices/status', function (req, res) {
  res.json(getPriceRefreshStatus());
});

app.get('/summary', function (req, res) {
  withDb(function (err, db, close) {
    if (err) {
      res.status(500).send(err.message);
      return;
    }

    findAllTransactions(db, function (findErr, transactionDocs) {
      if (findErr) {
        close();
        res.status(500).send(findErr.message);
        return;
      }

      findGoldHolding(db, function (goldErr, goldHolding) {
        if (goldErr) {
          close();
          res.status(500).send(goldErr.message);
          return;
        }

        var docs = addGoldTransaction(transactionDocs, goldHolding);
        var summaryRows = buildPortfolioSummary(docs);
        loadSummaryAssets(db, summaryRows, function (assetErr, assetsBySymbol) {
          if (assetErr) {
            close();
            res.status(500).send(assetErr.message);
            return;
          }

          var symbols = summaryRows.map(function (row) { return row.symbol; });
          db.collection('priceHistory').find({ symbol: { $in: symbols } }).toArray(function (historyErr, priceHistoryRows) {
            if (historyErr) {
              close();
              res.status(500).send(historyErr.message);
              return;
            }

            var report = buildPortfolioSummaryReport(docs, assetsBySymbol, mapPriceHistoryBySymbol(priceHistoryRows));
            findAllFxTrades(db, function (fxErr, fxTrades) {
              close();
              if (fxErr) {
                res.status(500).send(fxErr.message);
                return;
              }

              var fxSummary = buildFxSummary(fxTrades);
              res.render('summary.ejs', {
                listitem: report.rows,
                allocation: allocationByAssetClass(report.rows),
                totals: report.totals,
                fxSummary: fxSummary,
                combinedTotals: buildCombinedSummaryTotals(report.totals, fxSummary.totals),
                goldHolding: goldHolding,
                reportDate: getReportDate(),
                refreshStatus: getPriceRefreshStatus(),
                message: req.query.message || ''
              });
            });
          });
        });
      });
    });
  });
});

app.get('/history', function (req, res) {
  withDb(function (err, db, close) {
    if (err) {
      res.status(500).send(err.message);
      return;
    }

    findAllTransactions(db, function (findErr, transactionDocs) {
      if (findErr) {
        close();
        res.status(500).send(findErr.message);
        return;
      }

      findGoldHolding(db, function (goldErr, goldHolding) {
        if (goldErr) {
          close();
          res.status(500).send(goldErr.message);
          return;
        }

        var docs = addGoldTransaction(transactionDocs, goldHolding);
        var summaryRows = buildPortfolioSummary(docs);
        loadSummaryAssets(db, summaryRows, function (assetErr, assetsBySymbol) {
          if (assetErr) {
            close();
            res.status(500).send(assetErr.message);
            return;
          }

          var symbols = summaryRows.map(function (row) { return row.symbol; });
          db.collection('priceHistory').find({ symbol: { $in: symbols } }).toArray(function (historyErr, priceHistoryRows) {
            if (historyErr) {
              close();
              res.status(500).send(historyErr.message);
              return;
            }

            findAllFxTrades(db, function (fxErr, fxTrades) {
              close();
              if (fxErr) {
                res.status(500).send(fxErr.message);
                return;
              }

              var today = getLocalIsoDate();
              var currentReport = buildPortfolioSummaryReport(docs, assetsBySymbol, mapPriceHistoryBySymbol(priceHistoryRows));
              var currentFxSummary = buildFxSummary(fxTrades);
              res.render('history.ejs', {
                history: buildCombinedSummaryHistory({
                  transactions: docs,
                  fxTrades: fxTrades,
                  assetsBySymbol: assetsBySymbol,
                  priceHistoryBySymbol: mapPriceHistoryBySymbol(priceHistoryRows),
                  today: today
                }),
                currentCombinedTotals: buildCombinedSummaryTotals(currentReport.totals, currentFxSummary.totals),
                today: today
              });
            });
          });
        });
      });
    });
  });
});

app.get('/history/:type/:key', function (req, res) {
  var type = req.params.type == 'year' ? 'year' : 'month';
  var key = cleanCsvValue(req.params.key);

  withDb(function (err, db, close) {
    if (err) {
      res.status(500).send(err.message);
      return;
    }

    findAllTransactions(db, function (findErr, transactionDocs) {
      if (findErr) {
        close();
        res.status(500).send(findErr.message);
        return;
      }

      findGoldHolding(db, function (goldErr, goldHolding) {
        if (goldErr) {
          close();
          res.status(500).send(goldErr.message);
          return;
        }

        var docs = addGoldTransaction(transactionDocs, goldHolding);
        var summaryRows = buildPortfolioSummary(docs);
        loadSummaryAssets(db, summaryRows, function (assetErr, assetsBySymbol) {
          if (assetErr) {
            close();
            res.status(500).send(assetErr.message);
            return;
          }

          var symbols = summaryRows.map(function (row) { return row.symbol; });
          db.collection('priceHistory').find({ symbol: { $in: symbols } }).toArray(function (historyErr, priceHistoryRows) {
            if (historyErr) {
              close();
              res.status(500).send(historyErr.message);
              return;
            }

            findAllFxTrades(db, function (fxErr, fxTrades) {
              close();
              if (fxErr) {
                res.status(500).send(fxErr.message);
                return;
              }

              var detail = buildCombinedSummaryPeriodDetail({
                type: type,
                key: key,
                transactions: docs,
                fxTrades: fxTrades,
                assetsBySymbol: assetsBySymbol,
                priceHistoryBySymbol: mapPriceHistoryBySymbol(priceHistoryRows),
                today: getLocalIsoDate()
              });

              if (!detail) {
                res.status(404).send('History period was not found.');
                return;
              }

              res.render('history-detail.ejs', {
                detail: detail
              });
            });
          });
        });
      });
    });
  });
});

app.post('/assets/mapping', function (req, res) {
  var symbol = cleanCsvValue(req.body.symbol);
  var sourceUrl = normalizeSourceUrl(req.body.priceSourceUrl);

  if (!symbol) {
    res.redirect('/summary?message=' + encodeURIComponent('Missing asset symbol'));
    return;
  }

  withDb(function (err, db, close) {
    if (err) {
      res.status(500).send(err.message);
      return;
    }

    db.collection('assets').updateOne(
      { symbol: symbol },
      {
        $set: {
          priceSource: sourceUrl ? 'MAPPED_URL' : '',
          priceSourceUrl: sourceUrl,
          priceFetchStatus: sourceUrl ? 'MAPPED' : '',
          priceFetchError: ''
        }
      },
      { upsert: true },
      function (updateErr) {
        close();
        if (updateErr) {
          res.status(500).send(updateErr.message);
          return;
        }

        res.redirect('/summary?message=' + encodeURIComponent('Saved price mapping'));
      }
    );
  });
});

app.get('/prices/refresh', function (req, res) {
  res.redirect('/prices?message=' + encodeURIComponent('Use Update All to start a price refresh.'));
});

app.post('/prices/refresh', function (req, res) {
  var started = startPriceRefreshJob();
  if (req.body?.returnTo === 'summary') return res.redirect(303, '/summary');
  res.redirect('/prices?message=' + encodeURIComponent(started
    ? 'Price refresh started.'
    : 'Price refresh is already running.'));
});

app.post('/prices/:symbol/refresh', function (req, res) {
  var symbol = cleanCsvValue(req.params.symbol);
  var started = startPriceRefreshJob(symbol);
  res.redirect('/prices?message=' + encodeURIComponent(started
    ? 'Price refresh started for ' + symbol + '.'
    : 'Price refresh is already running.'));
});

var https = require('https');

if (require.main === module) {
  var startupAuthConfig = getAuthConfig();
  app.listen(PORT, startupAuthConfig.host, function () {
    setTimeout(calendarSync.checkDue, 5000).unref();
    setInterval(calendarSync.checkDue, 60 * 60 * 1000).unref();
    console.log('Server is running on ' + startupAuthConfig.host + ', PORT:', PORT);
  });
}
