var ipaddr = require('ipaddr.js');

var MAX_FAILURES = 5;
var WINDOW_MS = 15 * 60 * 1000;
var MAX_CLIENTS = 4096;
var failures = new Map();

function clientKey(ip) {
  if (!ipaddr.isValid(ip)) return 'unknown';
  var address = ipaddr.process(ip);
  // Group IPv6 privacy addresses on the same /64. Mapped IPv4 uses the IPv4 key.
  return address.kind() === 'ipv6' ? address.parts.slice(0, 4).join(':') : address.toString();
}

function check(ip, verify) {
  var key = clientKey(ip);
  var now = Date.now();
  var attempts = failures.get(key) || [];
  if (attempts.length === MAX_FAILURES) {
    var remaining = attempts[MAX_FAILURES - 1] + WINDOW_MS - now;
    if (remaining > 0) return { retryAfter: Math.ceil(remaining / 1000) };
  }
  var ok = verify();
  failures.delete(key);
  if (ok) return { ok: true };

  attempts = attempts.filter(function (time) { return time > now - WINDOW_MS; });
  attempts.push(now);
  if (failures.size >= MAX_CLIENTS) failures.delete(failures.keys().next().value);
  failures.set(key, attempts);
  return { ok: false };
}

module.exports = { check };
