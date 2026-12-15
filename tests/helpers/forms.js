var assert = require('assert');
var requestApp = require('./request-app');

function formToken(page) {
  var forms = page.body.match(/<form\b[^>]*method="post"[\s\S]*?<\/form>/gi);
  assert.ok(forms, 'expected a POST form');
  var tokens = forms.map(function (form) {
    var match = form.match(/name="_csrf" value="([^"]+)"/);
    assert.ok(match, 'missing CSRF field in ' + form.split('>')[0]);
    return match[1];
  });
  assert.strictEqual(new Set(tokens).size, 1);
  return tokens[0];
}

function postForm(app, path, cookie, fields, options = {}) {
  return requestApp(app, path, {
    remoteAddress: options.remoteAddress,
    method: 'POST',
    headers: Object.assign({ Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, options.headers),
    body: new URLSearchParams(fields).toString()
  });
}

async function login(app, password, options = {}) {
  var page = await requestApp(app, '/login', options);
  assert.strictEqual(page.status, 200);
  var cookie = page.headers['set-cookie'][0].split(';')[0];
  return postForm(app, '/login', cookie, { _csrf: formToken(page), password: password }, options);
}

module.exports = { formToken, postForm, login };
