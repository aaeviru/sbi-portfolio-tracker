const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const request = require('./helpers/request-app');
const { formToken, login, postForm } = require('./helpers/forms');

const folder = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tracker-settings-'));
const password = crypto.randomUUID();
const envKey = crypto.randomUUID();
const key = crypto.randomUUID();
const db = path.join(folder, 'test.sqlite');
Object.assign(process.env, {
  NODE_ENV: 'production', SBI_LOCAL_ONLY: 'false', SBI_PORTFOLIO_DB_PATH: db,
  SBI_AUTH_PASSWORD: password, SBI_JWT_SECRET: crypto.randomUUID(), SBI_GAIN_COLOR: 'red',
  SBI_TRUSTED_PROXY_IPS: '', SBI_HSTS_HOST: '', OPENAI_API_KEY: envKey,
  OPENAI_REPORT_MODEL: 'test-model', PRICE_HISTORY_MAX_REQUESTS: '12'
});
const { app } = require('../app');
const settings = require('../lib/settings');

async function main() {
  assert.deepStrictEqual([-1, 0, 1].map(app.locals.changeClass), ['negative', '', 'positive']);
  assert.equal((await request(app, '/settings')).status, 302);
  const session = async pass => (await login(app, pass)).headers['set-cookie'][0].split(';')[0];
  let cookie = await session(password);
  const get = (route = '/settings') => request(app, route, {
    remoteAddress: '2001:db8::1',
    headers: { Cookie: cookie, Host: 'example.org', 'X-Forwarded-Proto': 'https' }
  });
  const page = await get();
  assert.equal(page.status, 200);
  assert(!page.body.includes(envKey));
  assert(!page.body.includes(password));
  let token = formToken(page);
  let client = "2001:db8:7::1";
  const set = (name, value, extra = {}) => postForm(app, '/settings', cookie, {
    _csrf: token, action: 'save', name, value, ...extra
  }, { remoteAddress: client });
  assert.equal((await set('SBI_GAIN_COLOR', 'green', { _csrf: 'invalid' })).status, 403);
  assert.equal((await set('SBI_JWT_SECRET', 'invalid')).status, 400);
  assert.equal((await set('SBI_GAIN_COLOR', 'blue')).status, 400);
  assert.match((await get('/summary')).body, /data-gains="red"/);
  assert.equal((await set('SBI_GAIN_COLOR', 'green')).status, 303);
  for (const route of ['/summary', '/history', '/daily-report', '/trade-chart']) {
    assert.match((await get(route)).body, /data-gains="green"/);
  }
  assert.equal((await set('SBI_GAIN_COLOR', '', { action: 'reset' })).status, 303);
  assert.equal(settings.get('SBI_GAIN_COLOR'), 'red');
  for (const name of ['PRICE_HISTORY_MAX_REQUESTS','PRICE_HISTORY_MAX_DURATION_MS','OPENAI_REPORT_TIMEOUT_MS']) {
    for (const bad of ['0','-1','2.6','Infinity','2147483648']) assert.equal((await set(name, bad)).status, 400);
    assert.equal((await set(name, '99')).status, 303);
    assert.equal(settings.get(name), '99');
  }
  assert.equal((await set('OPENAI_REPORT_MODEL', 'my-model')).status, 303);
  assert.equal((await set('OPENAI_WEB_SEARCH_TOOL', 'web_search_preview')).status, 303);
  assert.equal((await set('OPENAI_WEB_SEARCH_TOOL', 'other')).status, 400);
  const auth = { currentPassword: password };
  for (const name of ['OPENAI_API_KEY','JQUANTS_API_KEY','SBI_AUTH_PASSWORD','SBI_HSTS_HOST','SBI_TRUSTED_PROXY_IPS']) {
    assert.equal((await set(name, key)).status, 403);
  }
  assert.equal((await set('OPENAI_API_KEY',key,auth)).status,429);
  client = "2001:db8:8::1";
  for (const name of ['JQUANTS_API_KEY','OPENAI_API_KEY']) {
    assert.equal((await set(name, key, auth)).status, 303);
    assert.equal(settings.get(name), key);
  }
  assert(!(await get()).body.includes(key));
  assert(!fs.readFileSync(db).includes(key));
  assert.equal((await set('OPENAI_API_KEY', '', {...auth,action:'reset'})).status, 303);
  assert.equal(settings.get('OPENAI_API_KEY'), envKey);
  assert.equal((await set('SBI_TRUSTED_PROXY_IPS','2001:db8::/32',auth)).status, 400);
  assert.equal((await set('SBI_TRUSTED_PROXY_IPS','2001:db8::1',auth)).status, 303);
  assert.equal((await set('SBI_HSTS_HOST','https://example.org',auth)).status, 400);
  assert.equal((await set('SBI_HSTS_HOST','example.org',auth)).status, 303);
  assert.equal((await get('/network')).headers['strict-transport-security'],'max-age=86400');
  assert.equal((await set('SBI_TRUSTED_PROXY_IPS','',{...auth,action:'reset'})).status,303);
  assert.equal((await get('/network')).headers['strict-transport-security'], undefined);
  const next = crypto.randomUUID();
  assert.equal((await set('SBI_AUTH_PASSWORD', next, auth)).status,400);
  assert.equal((await set('SBI_AUTH_PASSWORD', next, {...auth, confirmPassword: next})).status,303);
  assert(!fs.readFileSync(db).includes(next));
  assert.equal((await get()).status,302);
  assert.match((await login(app,password)).headers.location,/Invalid/);
  cookie = await session(next);
  token = formToken(await get());
  delete require.cache[require.resolve('../lib/settings')];
  const fresh = require('../lib/settings');
  await fresh.initialize();
  assert.equal(fresh.get('JQUANTS_API_KEY'),key);
  assert.equal(fresh.get('OPENAI_REPORT_MODEL'),'my-model');
  assert(fresh.passwordMatches(next,password));
  assert.equal((await set('SBI_AUTH_PASSWORD','',{action:'reset', currentPassword:next})).status,303);
  assert.equal((await get()).status,302);
  assert.equal((await login(app,password)).headers.location,'/summary');
  console.log('settings tests passed');
}
main().catch(err => { console.error(err.stack); process.exitCode = 1; })
  .finally(() => fs.rmSync(folder, {recursive:true,force:true}));
