var assert = require('assert');
var runApplication = require('./helpers/application-process').runApplication;

async function main() {
  var verifyLinuxRuntime = require('../scripts/verify-linux-runtime').verifyLinuxRuntime;
  var result = await verifyLinuxRuntime(function (databasePath) {
    var startup = runApplication(['app.js'], {
      env: { SBI_LOCAL_ONLY: 'true', SBI_PORTFOLIO_DB_PATH: databasePath },
      expectedHost: '127.0.0.1'
    });
    assert.ifError(startup.error);
    assert.strictEqual(startup.status, 0, startup.stderr);
    assert.match(startup.stdout, /Server is running on 127\.0\.0\.1/);
    return true;
  });

  assert.strictEqual(result.sqliteValue, 'linux-ok');
  assert.strictEqual(result.applicationStarted, true);
}

main().then(function () {
  console.log('linux runtime tests passed');
}).catch(function (err) {
  console.error(err.stack || err);
  process.exitCode = 1;
});
