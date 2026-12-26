const crypto = require('node:crypto');
const fs = require('node:fs');
const { DB_PATH, withDb } = require('./db');
const { loadTrustedProxyIps } = require('./authConfig');

const { modeNames } = require('./calendarSync');

const fields = {
  SBI_GAIN_COLOR: ['Display', 'Gains and losses', 'green', 'color'],
  SBI_CALENDAR_MODE: ['Market calendars', 'Calendar source', 'compare', 'calendar'],
  SBI_READ_TOKEN: ['Portfolio queries', 'Read-only API token', '', 'token'],
  JQUANTS_API_KEY: ['API keys', 'J-Quants API key', '', 'key'],
  OPENAI_API_KEY: ['API keys', 'OpenAI API key', '', 'key'],
  OPENAI_REPORT_MODEL: ['Daily report', 'OpenAI model', 'gpt-4.1-mini', 'model'],
  OPENAI_WEB_SEARCH_TOOL: ['Daily report', 'Web search tool', 'web_search', 'tool'],
  OPENAI_REPORT_TIMEOUT_MS: ['Daily report', 'Request timeout (ms)', '120000', 'number'],
  PRICE_HISTORY_MAX_REQUESTS: ['Price history', 'Requests per refresh', '40', 'number'],
  PRICE_HISTORY_MAX_DURATION_MS: ['Price history', 'Refresh time limit (ms)', '600000', 'number'],
  SBI_AUTH_PASSWORD: ['Security', 'Login password', '', 'password'],
  SBI_TRUSTED_PROXY_IPS: ['Security', 'Trusted proxy IPs', '', 'proxy'],
  SBI_HSTS_HOST: ['Security', 'HSTS host', '', 'host']
};

const overrides = new Map();
let ready;
let writing = false;
let revision = '';
const keys = new Map();

function database(action) {
  return new Promise((resolve, reject) => {
    withDb((err, db, close) => {
      if (err) return reject(err);
      action(db, (error, result) => {
        close();
        if (error) reject(error);
        else resolve(result);
      });
    });
  });
}

// Keep the API key encryption domain separate from session signing.
function cipherKey() {
  const secret = process.env.SBI_JWT_SECRET;
  if (!secret || secret.length < 32 || secret === 'local-development-jwt-secret-not-for-production') {
    throw Error('Set a private SBI_JWT_SECRET before saving API keys.');
  }
  return crypto.hkdfSync('sha256', secret, '', 'sbi-tracker/settings/api-key/v1', 32);
}

function encrypt(name, value) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', cipherKey(), nonce);
  cipher.setAAD(Buffer.from(name));
  const data = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64');
}

function decrypt(name, stored) {
  const data = Buffer.from(stored, 'base64');
  const cipher = crypto.createDecipheriv('aes-256-gcm', cipherKey(), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(name));
  cipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString();
}

function apply(name, stored) {
  if (stored === null) overrides.delete(name);
  else overrides.set(name, stored);
  if (fields[name][3] === 'key') {
    keys.delete(name);
    if (stored) {
      try { keys.set(name, decrypt(name, stored)); }
      catch { /* Changing the signing secret requires re-entering saved keys. */ }
    }
  }
}

function initialize() {
  if (!ready) ready = (async () => {
    if (!fs.statSync(DB_PATH, { throwIfNoEntry: false })) return;
    const rows = await database((db, done) => db.readSettings(done));
    for (const { name, value, revision: version } of rows) {
      if (name === 'SBI_AUTH_PASSWORD') revision = version;
      if (Object.hasOwn(fields, name)) apply(name, value);
    }
  })().catch(error => {
    ready = undefined;
    throw error;
  });
  return ready;
}

function get(name) {
  const [, , fallback, type] = fields[name];
  if (type === 'calendar') {
    const mode = overrides.get(name) || process.env[name] || fallback;
    return modeNames.includes(mode) ? mode : 'local';
  }
  if (type === 'token' || type === 'password') throw Error('This setting is write-only.');
  if (!overrides.has(name)) return process.env[name] || fallback;
  return type === 'key' ? keys.get(name) || '' : overrides.get(name);
}

function describe() {
  return Object.entries(fields).map(([name, [group, label, fallback, type]]) => {
    const saved = overrides.has(name);
    if (type === 'token') return { name, group, label, type, saved, source: saved ? 'Enabled' : 'Off' };
    const secret = type === 'password' || type === 'key';
    const source = saved ? 'Web' : process.env[name] ? 'Environment' : 'Default';
    return { name, group, label, type, saved, source,
      value: secret ? '' : get(name),
      configured: type === 'password' || (type === 'key' && !!get(name)),
      locked: type === 'key' && saved && !keys.has(name),
      inherited: secret ? (process.env[name] ? 'Environment' : 'Default') : process.env[name] || fallback || 'Off' };
  });
}

function tokenDigest(token) {
  return crypto.createHash('sha256').update(token).digest();
}

function tokenMatches(token) {
  const stored = overrides.get('SBI_READ_TOKEN');
  if (!stored || !/^[a-f0-9]{64}$/.test(stored)) return false;
  return crypto.timingSafeEqual(tokenDigest(token), Buffer.from(stored, 'hex'));
}

function passwordMatches(value, original) {
  if (typeof value !== 'string') return false;
  const saved = overrides.get('SBI_AUTH_PASSWORD');
  let expected = Buffer.from(original);
  let actual = Buffer.from(value.trim());
  if (overrides.has('SBI_AUTH_PASSWORD')) {
    if (!/^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(saved)) return false;
    const [salt, digest] = saved.split('.');
    expected = Buffer.from(digest, 'hex');
    actual = crypto.scryptSync(actual, salt, 32);
  }
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function validate(name, input, auth) {
  if (typeof input !== 'string' || !input.trim() || input.length > 2048) throw Error('Enter a valid value.');
  const value = input.trim();
  const type = fields[name][3];
  if (type === 'key') {
    if (!/^[!-~]+$/.test(value)) throw Error('Invalid API key format.');
    return encrypt(name, value);
  }
  if (type === 'password') {
    if (value.length < 12 || value !== input || value === auth.jwtSecret ||
        ['change-this-password','change-me','your-password'].includes(value.toLowerCase())) {
      throw Error('Use at least 12 characters without leading or trailing spaces or a placeholder.');
    }
    const salt = crypto.randomBytes(16).toString('hex');
    return salt + '.' + crypto.scryptSync(value, salt, 32).toString('hex');
  }
  if (type === 'calendar' && modeNames.includes(value)) return value;
  if (type === 'color' && ['red','green'].includes(value)) return value;
  if (type === 'model' && /^[a-zA-Z0-9][a-zA-Z0-9.:_-]{0,199}$/.test(value)) return value;
  if (type === 'tool' && ['web_search','web_search_preview'].includes(value)) return value;
  if (type === 'number' && /^[1-9]\d*$/.test(value) && Number(value) <= 2147483647) return value;
  if (type === 'proxy') return loadTrustedProxyIps(value).join(', ');
  if (type === 'host' && validHost(value)) return value.toLowerCase();
  throw Error('Check the value for ' + fields[name][1] + '.');
}

function validHost(host) {
  return host.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host);
}

async function save(name, action, value, auth, sessionRevision) {
  if (writing || sessionRevision !== revision) throw Error('Reload the page before saving.');
  if (!Object.hasOwn(fields, name) || !['save','reset'].includes(action)) throw Error('Unknown setting.');
  const token = name === 'SBI_READ_TOKEN' && action === 'save' ? crypto.randomBytes(32).toString('base64url') : null;
  const stored = action === 'reset' ? null : token ? tokenDigest(token).toString('hex') : validate(name, value, auth);
  const next = name === 'SBI_AUTH_PASSWORD' ? crypto.randomUUID() : revision;
  writing = true;
  try {
    await database((db, done) => db.writeSetting(name, stored, next, done));
    apply(name, stored);
    revision = next;
    return token;
  } finally { writing = false; }
}

module.exports = { initialize, get, describe, tokenMatches, passwordMatches, save, validHost, revision: () => revision,
  protected: name => Object.hasOwn(fields, name) && ['Security','API keys'].includes(fields[name][0]) };
