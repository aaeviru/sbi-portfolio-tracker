var randomBytes = require('node:crypto').randomBytes;

function securityHeaders(env) {
  var host = (env.SBI_HSTS_HOST || '').trim().toLowerCase();
  var enableHsts = env.NODE_ENV === 'production' && env.SBI_LOCAL_ONLY !== 'true' &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host);

  return function (req, res, next) {
    var nonce = randomBytes(18).toString('base64');
    res.locals.cspNonce = nonce;
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': [
        "default-src 'self'",
        "script-src 'nonce-" + nonce + "'",
        "style-src 'self' 'nonce-" + nonce + "'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'"
      ].join('; '),
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
    });
    if (enableHsts && req.secure && (req.hostname || '').toLowerCase() === host) {
      res.set('Strict-Transport-Security', 'max-age=86400');
    }
    next();
  };
}

module.exports = securityHeaders;
