var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var requestApp = require('./helpers/request-app');
var { formToken, postForm, login } = require('./helpers/forms');

var password = 'test-password-for-http';
var directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sbi-http-'));
Object.assign(process.env, {
  SBI_PORTFOLIO_DB_PATH: path.join(directory, 'test.sqlite'),
  SBI_LOCAL_ONLY: 'false',
  SBI_AUTH_PASSWORD: password,
  SBI_JWT_SECRET: 'test-only-independent-secret-for-http',
  SBI_TRUSTED_PROXY_IPS: '2001:db8::10'
});
var app = require('../app').app;

async function session(options) {
  var response = await login(app, password, options);
  assert.strictEqual(response.headers.location, '/summary');
  return response.headers['set-cookie'][0].split(';')[0];
}

function upload(type, cookie, token, fixture) {
  var file = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic-' + fixture + '.csv'));
  return requestApp(app, '/import/' + type, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'multipart/form-data; boundary=csv-test' },
    body: Buffer.concat([
      Buffer.from('--csv-test\r\nContent-Disposition: form-data; name="_csrf"\r\n\r\n' + token + '\r\n' +
        '--csv-test\r\nContent-Disposition: form-data; name="csv"; filename="test.csv"\r\nContent-Type: text/csv\r\n\r\n'),
      file, Buffer.from('\r\n--csv-test--\r\n')
    ])
  });
}

function storedAssets() {
  return new Promise(function (resolve, reject) {
    require('../lib/db').withDb(function (err, db, close) {
      if (err) return reject(err);
      db.collection('assets').find().toArray(function (err, docs) {
        close();
        if (err) return reject(err);
        resolve(docs);
      });
    });
  });
}

async function verifyForms() {
  var anonymous = await requestApp(app, '/summary?date=2026-02-03');
  assert.strictEqual(anonymous.headers.location, '/login?next=%2Fsummary%3Fdate%3D2026-02-03');
  var missing = await postForm(app, '/login', '', { password });
  assert.strictEqual(missing.status, 403);
  var page = await requestApp(app, '/login');
  assert.strictEqual((await postForm(app, '/login', '', { password, _csrf: formToken(page) })).status, 403);
  var other = await requestApp(app, '/login');
  assert.match(page.headers['set-cookie'][0], /^sbi_login=.*; HttpOnly; SameSite=Lax/);
  assert.strictEqual(page.headers['cache-control'], 'no-store');
  var preLogin = page.headers['set-cookie'][0].split(';')[0];
  assert.strictEqual((await postForm(app, '/login', preLogin, { password, _csrf: formToken(other) })).status, 403);
  var signedIn = await postForm(app, '/login', preLogin, { password, _csrf: formToken(page), next: '/import' });
  assert.strictEqual(signedIn.headers.location, '/import');
  assert.match(signedIn.headers['set-cookie'][1], /^sbi_login=; Max-Age=0/);
  var cookie = signedIn.headers['set-cookie'][0].split(';')[0];
  var options = { headers: { Cookie: cookie } };
  var imports = await requestApp(app, '/import', options);
  var token = formToken(imports);
  var second = await session();
  assert.notStrictEqual(second, cookie);
  assert.strictEqual((await postForm(app, '/logout', second, { _csrf: token })).status, 403);
  assert.strictEqual((await postForm(app, '/logout', cookie, { _csrf: formToken(page) })).status, 403);
  assert.strictEqual((await postForm(app, '/logout?_csrf=' + token, cookie, {})).status, 403);
  for (var route of ['/logout', '/assets/mapping', '/daily-report/generate', '/prices/refresh',
    '/prices/7203.T/refresh', '/prices/splits/manual', '/prices/splits/1/confirm',
    '/prices/splits/1/dismiss', '/fx/import-sample']) {
    var denied = await postForm(app, route, cookie, {});
    assert.strictEqual(denied.status, 403, route);
    assert.strictEqual(denied.headers['set-cookie'], undefined);
  }
  var fixtures = { sbi: 'payment-records', fx: 'fx-settlements', gold: 'gold-orders' };
  for (var type in fixtures) {
    var rejected = await upload(type, cookie, 'invalid', fixtures[type]);
    assert.strictEqual(rejected.status, 403);
  }
  assert.ok(!fs.existsSync(process.env.SBI_PORTFOLIO_DB_PATH));
  for (var type in fixtures) {
    var result = await upload(type, cookie, token, fixtures[type]);
    assert.strictEqual(result.status, 200, type);
    assert.match(result.body, /Imported \d+ rows/);
    assert.strictEqual(formToken(result), token);
  }
  assert.deepStrictEqual(await storedAssets(), []);
  for (var route of ['/summary', '/prices', '/daily-report', '/trade-chart', '/history', '/history/year/2026']) {
    var rendered = await requestApp(app, route, options);
    assert.strictEqual(rendered.status, 200, route);
    assert.strictEqual(formToken(rendered), token);
    assert.deepStrictEqual(await storedAssets(), [], route + ' must not create assets');
  }
  var mapping = await postForm(app, '/assets/mapping', cookie, {
    _csrf: token, symbol: 'AAPL', priceSourceUrl: 'https://example.org/quote'
  });
  assert.strictEqual(mapping.status, 302);
  var saved = await storedAssets();
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].priceSourceUrl, 'https://example.org/quote');
  var head = await requestApp(app, '/summary', { method: 'HEAD', headers: options.headers });
  assert.strictEqual(head.status, 200);
  assert.deepStrictEqual(await storedAssets(), saved);
}

async function verifyLimits() {
  var originalNow = Date.now;
  var now = originalNow();
  Date.now = function () { return now; };
  function proxy(client) {
    return { remoteAddress: '2001:db8::10', headers: { 'X-Forwarded-For': client } };
  }
  try {
    await login(app, 'incorrect', proxy('2001:db8:1::1'));
    now += 60000;
    for (var i = 1; i <= 5; i++) {
      if (i === 4) now += 14 * 60000;
      var failed = await login(app, 'incorrect', proxy('2001:db8:1::' + i));
      assert.match(failed.headers.location, /^\/login\?error=Invalid%20password/);
    }
    var blocked = await login(app, password, proxy('2001:db8:1::20'));
    assert.strictEqual(blocked.status, 429);
    assert.strictEqual(blocked.headers['retry-after'], '900');
    assert.ok(!blocked.headers['set-cookie']);
    assert.match(blocked.body, /Try again in 900 seconds/);
    await session(proxy('2001:db8:2::1'));
    now += 899999;
    assert.strictEqual((await login(app, password, proxy('2001:db8:1::1'))).headers['retry-after'], '1');
    now += 1;
    await session(proxy('2001:db8:1::1'));

    var direct = { remoteAddress: '192.0.2.4' };
    for (var i = 0; i < 4; i++) await login(app, 'incorrect', direct);
    await session(direct);
    for (var i = 0; i < 5; i++) {
      var failed = await login(app, 'incorrect', {
        remoteAddress: '::ffff:192.0.2.4', headers: { 'X-Forwarded-For': '192.0.2.' + i }
      });
      assert.strictEqual(failed.status, 302);
    }
    assert.strictEqual((await login(app, password, direct)).status, 429);
  } finally {
    Date.now = originalNow;
  }
}

verifyForms().then(verifyLimits).then(function () {
  console.log('HTTP security tests passed');
}).catch(function (err) {
  console.error(err);
  process.exitCode = 1;
}).finally(function () {
  fs.rmSync(directory, { recursive: true, force: true });
});
