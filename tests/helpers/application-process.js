var childProcess = require('node:child_process');
var fs = require('node:fs');
var os = require('node:os');
var path = require('node:path');

function runApplication(args, options) {
  options = options || {};
  var directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sbi-application-process-'));
  var stdoutPath = path.join(directory, 'stdout');
  var stderrPath = path.join(directory, 'stderr');
  var childEnv = Object.assign({}, process.env);
  delete childEnv.SBI_LOCAL_ONLY;
  delete childEnv.SBI_AUTH_PASSWORD;
  delete childEnv.SBI_JWT_SECRET;
  delete childEnv.SBI_TRUSTED_PROXY_IPS;
  delete childEnv.SBI_HSTS_HOST;
  childEnv.SBI_PORTFOLIO_DB_PATH = path.join(directory, 'test.sqlite');
  Object.assign(childEnv, options.env, {
    PORT: '0',
    SBI_TEST_EXPECTED_LISTEN_HOST: options.expectedHost || ''
  });

  var stdoutFd;
  var stderrFd;
  try {
    stdoutFd = fs.openSync(stdoutPath, 'w');
    stderrFd = fs.openSync(stderrPath, 'w');
    var result = childProcess.spawnSync(process.execPath,
      ['--require', path.join(__dirname, 'expect-listen.js')].concat(args), {
        cwd: path.join(__dirname, '..', '..'),
        env: childEnv,
        stdio: ['ignore', stdoutFd, stderrFd],
        timeout: 10000
      });
    return Object.assign(result, {
      stdout: fs.readFileSync(stdoutPath, 'utf8'),
      stderr: fs.readFileSync(stderrPath, 'utf8')
    });
  } finally {
    if (stdoutFd !== undefined) fs.closeSync(stdoutFd);
    if (stderrFd !== undefined) fs.closeSync(stderrFd);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

module.exports = { runApplication: runApplication };
