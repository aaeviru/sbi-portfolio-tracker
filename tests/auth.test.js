var assert = require('assert');
var runApplication = require('./helpers/application-process').runApplication;
var requestApp = require('./helpers/request-app');
var forms = require('./helpers/forms');

var productionAuth = {
  NODE_ENV: 'production',
  SBI_HSTS_HOST: 'portfolio.example.org',
  SBI_LOCAL_ONLY: 'false',
  SBI_AUTH_PASSWORD: 'production-password',
  SBI_JWT_SECRET: 'production-jwt-secret-that-is-long-enough'
};
Object.assign(process.env, productionAuth, { SBI_PORTFOLIO_DB_PATH: ':memory:', SBI_TRUSTED_PROXY_IPS: '2001:db8::10, 192.0.2.10' });

var app = require('../app');

function productionStartup(env) {
  var result = runApplication(['app.js'], {
    env: Object.assign({ NODE_ENV: 'production' }, env)
  });
  assert.ifError(result.error);
  assert.strictEqual(result.signal, null);
  return result;
}

function acceptedStartup(env, host) {
  var result = runApplication(['app.js'], { env: env, expectedHost: host });
  assert.ifError(result.error);
  assert.strictEqual(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes('Server is running on ' + host));
}

var missingCredentials = productionStartup();
assert.notStrictEqual(missingCredentials.status, 0);
assert.match(missingCredentials.stderr, /SBI_AUTH_PASSWORD is required/);

var credentialFreeImport = runApplication(['-e', "require('./app'); process.stdout.write('imported')"]);
assert.ifError(credentialFreeImport.error);
assert.strictEqual(credentialFreeImport.status, 0, credentialFreeImport.stderr);
assert.strictEqual(credentialFreeImport.stdout, 'imported');

var implicitDevelopment = productionStartup({ NODE_ENV: 'development' });
assert.notStrictEqual(implicitDevelopment.status, 0);
assert.match(implicitDevelopment.stderr, /SBI_AUTH_PASSWORD is required/);

var weakPassword = productionStartup({
  SBI_AUTH_PASSWORD: 'admin',
  SBI_JWT_SECRET: 'production-jwt-secret-that-is-long-enough'
});
assert.notStrictEqual(weakPassword.status, 0);
assert.match(weakPassword.stderr, /SBI_AUTH_PASSWORD is insecure/);
assert.doesNotMatch(weakPassword.stderr, /production-jwt-secret-that-is-long-enough/);

var missingJwtSecret = productionStartup({
  SBI_AUTH_PASSWORD: 'production-password'
});
assert.notStrictEqual(missingJwtSecret.status, 0);
assert.match(missingJwtSecret.stderr, /SBI_JWT_SECRET is required/);
assert.doesNotMatch(missingJwtSecret.stderr, /production-password/);

var weakJwtSecret = productionStartup({
  SBI_AUTH_PASSWORD: 'production-password',
  SBI_JWT_SECRET: 'secret'
});
assert.notStrictEqual(weakJwtSecret.status, 0);
assert.match(weakJwtSecret.stderr, /SBI_JWT_SECRET is insecure/);
assert.doesNotMatch(weakJwtSecret.stderr, /production-password/);

var sharedCredential = 'one-long-credential-must-not-be-reused';
var equalSecrets = productionStartup({
  SBI_AUTH_PASSWORD: sharedCredential,
  SBI_JWT_SECRET: sharedCredential
});
assert.notStrictEqual(equalSecrets.status, 0);
assert.match(equalSecrets.stderr, /SBI_JWT_SECRET must differ/);
assert.doesNotMatch(equalSecrets.stderr, new RegExp(sharedCredential));

assert.strictEqual(app.appVersion, require('../package.json').version);

var now = Math.floor(Date.now() / 1000);
var token = app.signJwt({ sub: 'tester', exp: now + 60 }, 'secret');
var payload = app.verifyJwt(token, 'secret');
assert(payload);
assert.strictEqual(payload.sub, 'tester');

assert.strictEqual(app.verifyJwt(token, 'wrong-secret'), null);

var expired = app.signJwt({ sub: 'tester', exp: now - 1 }, 'secret');
assert.strictEqual(app.verifyJwt(expired, 'secret'), null);

assert.strictEqual(app.normalizeNextPath('/summary'), '/summary');
assert.strictEqual(app.normalizeNextPath('https://example.com'), '/summary');
assert.strictEqual(app.normalizeNextPath('//example.com'), '/summary');

acceptedStartup({
  NODE_ENV: 'development',
  SBI_LOCAL_ONLY: 'true'
}, '127.0.0.1');

acceptedStartup(Object.assign({ NODE_ENV: 'production', SBI_TRUSTED_PROXY_IPS: '2001:db8::10' }, productionAuth), '0.0.0.0');

['true', '2001:db8::/64', 'fe80::10%eth0', 'proxy.local', '2001:db8::10,'].forEach(function (invalidProxy) {
  var startup = productionStartup(Object.assign({}, productionAuth, { SBI_TRUSTED_PROXY_IPS: invalidProxy }));
  assert.notStrictEqual(startup.status, 0);
  assert.match(startup.stderr, /SBI_TRUSTED_PROXY_IPS must contain/);
});

async function verifyHeaders() {
  var proxy = '2001:db8::10';
  var host = productionAuth.SBI_HSTS_HOST;
  function visit(path, address, proto, hostname) {
    return requestApp(app.app, path, {
      remoteAddress: address,
      headers: { 'X-Forwarded-Host': hostname, 'X-Forwarded-Proto': proto }
    });
  }

  var login = await visit('/login', proxy, 'https', host);
  var css = await visit('/menu.css', proxy, 'https', host);
  var redirect = await visit('/summary', proxy, 'https', host);
  assert.strictEqual(login.status, 200);
  assert.strictEqual(css.status, 200);
  assert.strictEqual(redirect.status, 302);
  for (var response of [login, css, redirect]) {
    var headers = response.headers;
    assert.strictEqual(headers['x-powered-by'], undefined);
    assert.strictEqual(headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(headers['x-frame-options'], 'DENY');
    assert.strictEqual(headers['referrer-policy'], 'no-referrer');
    assert.strictEqual(headers['strict-transport-security'], 'max-age=86400');
    assert.match(headers['content-security-policy'], /frame-ancestors 'none'/);
  }

  var cookie = 'sbi_auth=' + app.signJwt({ sub: 'tester', exp: now + 60 }, productionAuth.SBI_JWT_SECRET);
  var imported = await requestApp(app.app, '/import', { headers: { Cookie: cookie } });
  assert.strictEqual(imported.status, 200);
  var csp = imported.headers['content-security-policy'];
  var nonce = csp.match(/script-src 'nonce-([^']+)'/)[1];
  assert.match(csp, /form-action 'self'/);
  assert.ok(csp.includes("style-src 'self' 'nonce-" + nonce + "'"));
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.ok(imported.body.includes('<script nonce="' + nonce + '"'));
  assert.ok(imported.body.includes('<style nonce="' + nonce + '"'));
  assert.ok(!login.headers['content-security-policy'].includes(nonce));
  assert.strictEqual(imported.headers['cache-control'], 'no-store');

  for (var request of [
    visit('/login', proxy, 'http', host),
    visit('/login', proxy, 'https', 'lan.example.org'),
    visit('/login', '2001:db8::11', 'https', host)
  ]) {
    assert.strictEqual((await request).headers['strict-transport-security'], undefined);
  }
  for (var overrides of [
    { NODE_ENV: 'development' }, { SBI_LOCAL_ONLY: 'true' },
    { SBI_HSTS_HOST: '' }, { SBI_HSTS_HOST: '*.example.org' }
  ]) {
    var server = require('express')();
    server.set('trust proxy', [proxy]);
    server.use(require('../lib/securityHeaders')(Object.assign({}, productionAuth, overrides)));
    server.get('/', function (req, res) { res.sendStatus(200); });
    var disabled = await requestApp(server, '/', {
      remoteAddress: proxy, headers: { Host: host, 'X-Forwarded-Proto': 'https' }
    });
    assert.strictEqual(disabled.status, 200);
    assert.strictEqual(disabled.headers['strict-transport-security'], undefined);
  }

  for (var path of ['/data/sbi-portfolio-tracker.sqlite', '/snapshot.sqlite', '/snapshot', '/download']) {
    var guest = await requestApp(app.app, path);
    assert.strictEqual(guest.status, 302);
    assert.match(guest.headers.location, /^\/login\?/);
    var user = await requestApp(app.app, path, { headers: { Cookie: cookie } });
    assert.strictEqual(user.status, 404);
  }
}

async function verifyNetworkPage() {
  var guest = await requestApp(app.app, '/network');
  assert.strictEqual(guest.status, 302);
  assert.strictEqual(guest.headers.location, '/login?next=%2Fnetwork');
  var login = await forms.login(app.app, productionAuth.SBI_AUTH_PASSWORD);
  var cookie = login.headers['set-cookie'][0].split(';')[0];
  var menu = await requestApp(app.app, '/import', { headers: { Cookie: cookie } });
  assert.match(menu.body, /href="\/network"/);

  async function visit(peer, forwarded) {
    var page = await requestApp(app.app, '/network', {
      remoteAddress: peer,
      headers: Object.assign({
        Cookie: cookie + '; extra=private-marker',
        Authorization: 'Bearer private-marker'
      }, forwarded)
    });
    assert.strictEqual(page.status, 200);
    assert.strictEqual(page.headers['cache-control'], 'no-store');
    assert.strictEqual(page.headers['set-cookie'], undefined);
    assert.ok(!page.body.includes(cookie.split('=')[1]));
    assert.ok(!page.body.includes(productionAuth.SBI_JWT_SECRET));
    assert.doesNotMatch(page.body, /private-marker/);
    assert.strictEqual(forms.formToken(page), forms.formToken(menu));
    return page;
  }
  function expectRow(page, label, value) {
    assert.ok(page.body.includes('<dt>' + label + '</dt><dd>' + value + '</dd>'), label + ' expected ' + value);
  }

  var forwarding = {
    'X-Forwarded-Host': productionAuth.SBI_HSTS_HOST,
    'X-Forwarded-Proto': 'https',
    'X-Forwarded-For': '2001:db8:1::42'
  };
  var trusted = await visit('2001:db8::10', forwarding);
  expectRow(trusted, 'TCP peer', '2001:db8::10');
  expectRow(trusted, 'Client IP', '2001:db8:1::42');
  expectRow(trusted, 'Trusted proxy', 'Yes');
  expectRow(trusted, 'X-Forwarded-Proto', 'HTTPS');
  expectRow(trusted, 'Express protocol', 'HTTPS');
  expectRow(trusted, 'Secure on new cookies', 'Yes');
  expectRow(trusted, 'HSTS on this response', 'Sent');
  assert.ok(trusted.headers['strict-transport-security']);
  assert.ok(!trusted.body.includes('192.0.2.10'));

  var ignored = await visit('2001:db8::11', forwarding);
  expectRow(ignored, 'Client IP', '2001:db8::11');
  expectRow(ignored, 'Trusted proxy', 'No');
  expectRow(ignored, 'X-Forwarded-Proto', 'HTTPS (ignored)');
  expectRow(ignored, 'Express protocol', 'HTTP');
  expectRow(ignored, 'Secure on new cookies', 'No');
  expectRow(ignored, 'HSTS on this response', 'Not sent');
  assert.ok(!ignored.body.includes('2001:db8:1::42'));

  var lan = await visit('192.0.2.50');
  expectRow(lan, 'X-Forwarded-Proto', 'Absent');
  expectRow(lan, 'Express protocol', 'HTTP');
  var mapped = await visit('::ffff:192.0.2.10', { 'X-Forwarded-Proto': 'https' });
  expectRow(mapped, 'Trusted proxy', 'Yes');
  expectRow(mapped, 'Secure on new cookies', 'Yes');
  expectRow(mapped, 'HSTS on this response', 'Not sent');
  var multiple = await visit('2001:db8::10', { 'X-Forwarded-Proto': 'https, http' });
  expectRow(multiple, 'X-Forwarded-Proto', 'Multiple values');
  expectRow(multiple, 'Express protocol', 'HTTPS');
  var scoped = await visit('2001:db8::10', { 'X-Forwarded-For': '2001:db8::42%private-marker' });
  expectRow(scoped, 'Client IP', 'Invalid');
  var malformed = await visit('2001:db8::10', {
    'X-Forwarded-For': 'private-marker', 'X-Forwarded-Proto': '<private-marker>'
  });
  expectRow(malformed, 'Client IP', 'Invalid');
  expectRow(malformed, 'Express protocol', 'Invalid');
}

async function verifyProxyCookies() {
  var cases = [
    { address: '2001:db8::11', protocol: 'https', secure: false },
    { address: '2001:db8::10', protocol: 'https', secure: true },
    { address: '::ffff:192.0.2.10', protocol: 'https', secure: true },
    { address: '2001:db8::10', protocol: 'http', secure: false },
    { address: '192.0.2.11', protocol: 'http', secure: false }
  ];
  for (var scenario of cases) {
    var forwarded = { 'X-Forwarded-Proto': scenario.protocol, 'X-Forwarded-For': '2001:db8::10' };
    var options = { remoteAddress: scenario.address, headers: forwarded };
    var login = await forms.login(app.app, productionAuth.SBI_AUTH_PASSWORD, options);
    assert.strictEqual(login.status, 302);
    assert.strictEqual(login.headers.location, '/summary');
    var cookie = login.headers['set-cookie'][0];
    assert.match(cookie, /; HttpOnly; SameSite=Lax/);
    assert.strictEqual(cookie.includes('; Secure'), scenario.secure, scenario.address + ' via ' + scenario.protocol);

    var session = cookie.split(';')[0];
    var page = await requestApp(app.app, '/import', {
      remoteAddress: scenario.address,
      headers: Object.assign({ Cookie: session }, forwarded)
    });
    var logout = await forms.postForm(app.app, '/logout', session, { _csrf: forms.formToken(page) }, options);
    assert.strictEqual(logout.status, 302);
    assert.match(logout.headers['set-cookie'][0], /Max-Age=0/);
    assert.strictEqual(logout.headers['set-cookie'][0].includes('; Secure'), scenario.secure);
  }
}

verifyHeaders().then(verifyNetworkPage).then(verifyProxyCookies).then(function () {
  console.log('auth tests passed');
}).catch(function (err) {
  console.error(err);
  process.exitCode = 1;
});
