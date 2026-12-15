var http = require('node:http');
var duplexPair = require('node:stream').duplexPair;

function requestApp(app, path, options = {}) {
  return new Promise(function (resolve, reject) {
    var [clientSocket, serverSocket] = duplexPair();
    serverSocket.remoteAddress = options.remoteAddress || '127.0.0.1';
    var server = http.createServer(app);
    var headers = Object.assign({ Connection: 'close' }, options.headers);
    if (options.body !== undefined) {
      headers['Content-Length'] = Buffer.byteLength(options.body);
    }
    var request = http.request({
      method: options.method || 'GET',
      path: path,
      headers: headers,
      createConnection: function () { return clientSocket; }
    });
    var timer = setTimeout(function () { finish(new Error('Request timed out: ' + path)); }, 5000);

    function finish(err, result) {
      clearTimeout(timer);
      clientSocket.destroy();
      serverSocket.destroy();
      if (err) reject(err);
      else resolve(result);
    }

    request.on('error', finish);
    request.on('response', function (response) {
      var body = '';
      response.setEncoding('utf8');
      response.on('data', function (chunk) { body += chunk; });
      response.on('error', finish);
      response.on('end', function () {
        finish(null, { status: response.statusCode, headers: response.headers, body: body });
      });
    });

    server.emit('connection', serverSocket);
    request.end(options.body);
  });
}

module.exports = requestApp;
