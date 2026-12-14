var assert = require('node:assert/strict');
var net = require('node:net');

var expectedHost = process.env.SBI_TEST_EXPECTED_LISTEN_HOST;
var called = false;

net.Server.prototype.listen = function (port, host, callback) {
  assert.ok(expectedHost, 'Application requested a listener when none was expected');
  assert.strictEqual(called, false, 'Application requested a second listener');
  assert.strictEqual(port, 0);
  assert.strictEqual(host, expectedHost);
  called = true;
  this.once('listening', callback);
  process.nextTick(() => this.emit('listening'));
  return this;
};
