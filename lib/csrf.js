var crypto = require('node:crypto');
var formidable = require('formidable');

function token(session, secret) {
  return crypto.createHmac('sha256', secret).update('csrf:' + session).digest('hex');
}

function matches(value, expected) {
  return typeof expected === 'string' && typeof value === 'string' &&
    /^[a-f0-9]{64}$/.test(value) &&
    crypto.timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}

function protect(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) ||
      matches(req.body && req.body._csrf, res.locals.csrfToken)) {
    return next();
  }
  res.status(403).send('Invalid or expired form. Reload the page and try again.');
}

// The hidden field precedes the file input. Do not spool an unverified file to disk.
function parseCsvUpload(req, res, next) {
  if (!req.is('multipart/form-data')) return next();

  // Formidable 1 checks the entire Content-Type for these modes before multipart.
  if (/octet-stream|urlencoded/i.test(req.headers['content-type'])) return res.sendStatus(400);
  var form = new formidable.IncomingForm({ maxFieldsSize: 1024 });
  var verified = false;
  var accepted = false;
  form.on('field', function (name, value) {
    verified = matches(value, res.locals.csrfToken);
  });
  form.onPart = function (part) {
    if (part.filename === undefined && part.name === '_csrf' && !accepted) {
      form.handlePart(part);
    } else if (part.name === 'csv' && part.filename !== undefined && verified && !accepted) {
      accepted = true;
      form.handlePart(part);
    }
  };
  form.parse(req, function (err, fields, files) {
    if (err) {
      return res.status(400).render('import.ejs', { result: null, error: err.message });
    }
    req.body = fields;
    req.csvFile = files.csv;
    next();
  });
}

module.exports = { token, protect, parseCsvUpload };
