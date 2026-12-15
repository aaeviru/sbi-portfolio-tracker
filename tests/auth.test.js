var assert = require('assert');
var runApplication = require('./helpers/application-process').runApplication;
var requestApp = require('./helpers/request-app');
var forms = require('./helpers/forms');

var productionAuth = {
  SBI_LOCAL_ONLY: 'false',
  SBI_AUTH_PASSWORD: 'production-password',
  SBI_JWT_SECRET: 'production-jwt-secret-that-is-long-enough'
};
Object.assign(process.env, productionAuth, { SBI_TRUSTED_PROXY_IPS: '2001:db8::10, 192.0.2.10' });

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

['true', '2001:db8::/64', 'proxy.local', '2001:db8::10,'].forEach(function (invalidProxy) {
  var startup = productionStartup(Object.assign({}, productionAuth, { SBI_TRUSTED_PROXY_IPS: invalidProxy }));
  assert.notStrictEqual(startup.status, 0);
  assert.match(startup.stderr, /SBI_TRUSTED_PROXY_IPS must contain/);
});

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

verifyProxyCookies().then(function () {
  console.log('auth tests passed');
}).catch(function (err) {
  console.error(err);
  process.exitCode = 1;
});
