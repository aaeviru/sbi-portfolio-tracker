// Run with Playwright (Chromium), project dependencies and an isolated TMPDIR.
// No live broker requests or existing profiles. The temporary manifest grants
// loopback access in place of the interactive permission prompt.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright');
const { encode } = require('iconv-lite');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sbi-chrome-'));
const extension = path.join(tmp, 'extension');
const profile = path.join(tmp, 'profile');
const downloads = path.join(tmp, 'downloads');
const csv = path.join(downloads, 'SBI-Sync');
const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures/synthetic-' + name + '.csv'));
const data = {
  jp: encode('約定日,銘柄,銘柄コード,取引,約定数量,約定単価,受渡日,受渡金額/決済損益\n2026/06/10,テスト投信,,買付,10000,9000,2026/06/12,9000\n', 'shift_jis'),
  us: fixture('payment-records'), fx: fixture('fx-settlements'), div: fixture('distributions')
};

function mockSite(url) {
  const jp = [
    '<nav class="slc-global-nav"><a href="?1">口座状況 &#xf101;</a></nav>',
    '<nav id="account-local-nav"><a href="?2">取引履歴</a></nav>',
    '<table>' + '<tr></tr>'.repeat(5) + '<tr><td><input type=button value="照会" onclick="location.search=3"></td></tr></table>',
    '<div id="csvlink"><a href="/mock.csv">CSVダウンロード</a></div>'
  ];
  if (url.pathname === '/ETGate/') return jp[Number(url.search.slice(1))];
  const id = url.pathname.includes('foreign') ? 'us' : url.pathname.includes('assets') ? 'div' : 'fx';
  const result = { us: 'account-history', div: 'results', fx: 'settlements' }[id];
  return `<input id="period" value="default" onchange="throw Error('Changed date')">
    <div id="${result}" class="justify-end" hidden><button onclick="downloadFile()">&#xe920; CSVダウンロード</button></div>
    <script>
    window.clicks = 0;
    function downloadFile() {
      window.clicks++;
      if (window.ignoreExport) return;
      if ('${id}' === 'fx' && window.clicks === 1) return;
      if (document.querySelector('[aria-busy=true]')) throw Error('Clicked while loading');
      if(document.querySelector('#period').value !== 'default') throw Error('Changed date');
      const link = document.createElement('a');
      link.download='export.csv';
      link.href=URL.createObjectURL(new Blob([Uint8Array.from(atob('${data[id].toString('base64')}'), c=>c.charCodeAt(0))],{type:'text/csv'}));
      link.click();
    }
    function query(){
      const panel = document.getElementById('${result}');
      panel.hidden = false;
      if ('${id}' === 'div') {
        panel.setAttribute('aria-busy','true');
        setTimeout(() => panel.removeAttribute('aria-busy'), 1800);
      }
    }
    </script>` + (id === 'fx' ? '<nav><a onclick="query()"><div>決済明細</div></a></nav>' :
      '<div id="' + (id === 'us' ? 'search-button' : 'search-condition') + '"><button onclick="query()">照会</button></div>');
}

async function test(server) {
  fs.cpSync(path.join(__dirname, '../extension'), extension, { recursive: true });
  const manifest = require(path.join(extension, 'manifest.json'));
  manifest.host_permissions.push('http://127.0.0.1/*');
  fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest));
  fs.mkdirSync(path.join(profile, 'Default'), { recursive: true });
  fs.mkdirSync(downloads);
  fs.writeFileSync(path.join(profile, 'Default/Preferences'), JSON.stringify({
    download: { default_directory: downloads, prompt_for_download: false }
  }));
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, env: { ...process.env, TMPDIR: '/tmp' },
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-extensions-except=' + extension, '--load-extension=' + extension]
  });
  const errors = [];
  ctx.on('weberror', error => errors.push(error.error().message));
  try {
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    const base = 'http://127.0.0.1:' + server.address().port;
    const page = ctx.pages()[0];
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
    await ctx.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === base || url.protocol === 'chrome-extension:') return route.continue();
      if (!url.hostname.endsWith('.sbisec.co.jp')) return route.abort();
      if (url.pathname === '/mock.csv') return route.fulfill({ headers: {'Content-Disposition':'attachment; filename=trades.csv'}, contentType: 'text/csv', body: data.jp });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: mockSite(url) });
    });
    await page.goto(base + '/import');
    await page.fill('[name=password]', process.env.SBI_AUTH_PASSWORD);
    await page.click('button[type=submit]');
    await page.waitForURL('**/import');
    const main = await ctx.newPage();
    await main.goto('https://site3.sbisec.co.jp/ETGate/');
    const sync = await ctx.newPage();
    await sync.goto(new URL('sync.html', worker.url()).href);
    sync.setDefaultTimeout(12000);
    await sync.fill('#domain','http://tracker.example.com');
    await sync.click('#configure button');
    await sync.getByText('请使用 HTTPS').waitFor();
    await sync.fill('#domain',base);
    await sync.click('#configure button');
    await sync.waitForSelector('#run:enabled');
    assert.equal(await sync.evaluate(()=>localStorage.destination),base);
    // Let Playwright attach to every new tab before its first site request.
    const attach = () => sync.evaluate(() => {
      const create = chrome.tabs.create.bind(chrome.tabs);
      chrome.tabs.create = async options => {
        const tab = await create({...options, url: 'about:blank'});
        await new Promise(resolve=>setTimeout(resolve,350));
        return chrome.tabs.update(tab.id, {url: options.url});
      };
    });
    await attach();
    // Hold completion past the retry window after Chrome has created a download.
    await sync.evaluate(() => {
      const search = chrome.downloads.search.bind(chrome.downloads);
      let first;
      chrome.downloads.search = async query => {
        const items = await search(query);
        first ??= performance.now();
        if (performance.now() - first < 5500) return [{state:'in_progress'}];
        return items;
      };
    });
    await sync.click('#run');
    await sync.waitForSelector('#run:enabled', { timeout: 85000 });
    const progress = () => sync.locator('.progress span').allTextContents();
    console.log('Exports', await progress(), fs.readdirSync(downloads), errors);
    assert.equal(main.url(), 'https://site3.sbisec.co.jp/ETGate/');
    assert.equal((await progress()).filter(s => s.includes('已下载')).length, 4);
    const broker = part => ctx.pages().find(p => p.url().includes(part));
    assert.equal(await broker('site.fx.').evaluate(() => window.clicks), 2);
    assert.equal(await broker('/assets/dividends').evaluate(() => window.clicks), 1);
    const events = await sync.textContent('#events');
    assert.equal(events.match(/重试一次/g)?.length, 1);
    assert.equal(events.match(/浏览器已开始下载/g)?.length, 4);
    assert.doesNotMatch(events, /https?:|\.csv|TEST-ORDER|NVDA/);
    // Substitute a browser-local folder for the native system picker.
    const files = fs.readdirSync(csv);
    assert.equal(files.length, 4);
    await sync.evaluate(async entries => {
      const root = await navigator.storage.getDirectory();
      const folder = await root.getDirectoryHandle('SBI-Sync', {create: true});
      for (const [name, encoded] of entries) {
        const file = await folder.getFileHandle(name, {create:true});
        const out = await file.createWritable();
        await out.write(Uint8Array.from(atob(encoded), c=>c.charCodeAt(0)));
        await out.close();
      }
      window.showDirectoryPicker = async () => folder;
    }, files.map(name => [name, fs.readFileSync(path.join(csv,name)).toString('base64')]));
    await sync.click('#folder');
    await sync.waitForSelector('#run:enabled');
    console.log('Imports', await progress(), errors);
    assert((await progress()).every(s => /^新增 [1-9]/.test(s)));
    await sync.screenshot({path:path.join(tmp,'sample.png')});
    await page.goto(base + '/import');
    assert.equal(await page.locator('.receipts td a').count(), 4);
    await page.locator('.receipts td a').nth(2).click();
    assert.match(await page.innerText('#added'), /10:00:00/);
    await page.locator('.receipts td a').nth(1).click();
    assert.doesNotMatch(await page.innerText('#added'), /T09:00:00/);
    assert.match(await page.innerText('#added'), /NVDA/);
    await page.screenshot({path:path.join(tmp,'imports.png'),fullPage:true});
    await page.goto(base + '/import');
    await sync.setInputFiles('#files', files.map(name=>path.join(csv, name)));
    await sync.waitForSelector('#run:enabled');
    console.log('Replay', await progress());
    assert((await progress()).every(s => s.startsWith('新增 0 条')));
    await page.goto(base + '/import');
    assert.equal(await page.locator('.receipts td a').count(), 0);
    assert.deepEqual(await page.locator('.receipts tbody td:last-child').allTextContents(), ['1', '4', '1', '4']);
    await sync.setInputFiles('#files', {name:'invalid.csv',mimeType:'text/csv',buffer:Buffer.from('oops')});
    await sync.waitForSelector('#run:enabled');
    assert.match(await sync.innerText('#status'), /未上传/);
    // Reopen the assistant. Reuse the saved handle and supply fresh bytes
    // through the test folder, leaving previous downloads in place.
    await page.close();
    await sync.reload();
    await attach();
    await sync.waitForSelector('#run:enabled');
    assert.equal(await sync.innerText('#run'), '同步所选记录');
    assert.equal(await sync.locator('.progress').getByText(/上次导入/).count(), 4);
    await sync.exposeFunction('readNew', (name, wrongType) => {
      assert(!files.includes(name));
      assert.equal(path.basename(name), name);
      assert(fs.existsSync(path.join(csv, name)));
      return (wrongType ? data.fx : fs.readFileSync(path.join(csv, name))).toString('base64');
    });
    await sync.evaluate(() => {
      const proto = FileSystemDirectoryHandle.prototype;
      const original = proto.getFileHandle;
      proto.getFileHandle = async function (name) {
        const encoded = await window.readNew(name, window.wrongType === true);
        const handle = await original.call(this, name, {create: true});
        const out = await handle.createWritable();
        await out.write(Uint8Array.from(atob(encoded), c=>c.charCodeAt(0)));
        await out.close();
        return handle;
      };
    });
    for (const index of [0, 1, 2]) await sync.getByRole('checkbox').nth(index).uncheck();
    await sync.click('#run');
    await sync.waitForSelector('#run:enabled');
    assert.deepEqual(await progress(), ['', '', '', '新增 0 条 · 更新 0 条']);
    await sync.evaluate(() => { window.wrongType = true; });
    await sync.click('#run');
    await sync.waitForSelector('#run:enabled');
    assert.match((await progress())[3], /不一致，未上传/);
    console.log('Saved folder, selective replay and wrong-type rejection passed');
    await ctx.addInitScript(() => { window.ignoreExport = true; });
    await sync.click('#run');
    await sync.waitForSelector('#run:enabled', {timeout: 27000});
    assert.match((await progress())[3], /未检测到匹配的下载任务/);
    const lastTab = ctx.pages().filter(p=>p.url().includes('/assets/dividends')).at(-1);
    assert.equal(await lastTab.evaluate(() => window.clicks), 2);
    assert.equal(await sync.evaluate(() => chrome.downloads.onDeterminingFilename.hasListeners() ||
      chrome.downloads.onCreated.hasListeners()), false);
    console.log('Bounded retry and download listener cleanup passed');
    await ctx.clearCookies();
    await sync.setInputFiles('#files', path.join(csv, files[0]));
    await sync.waitForSelector('#run:enabled');
    assert.match(await sync.innerText('#status'), /未确认导入/);
    const reopened = ctx.pages().find(tab => tab.url() === base + '/import');
    assert(reopened);
    await reopened.goto(base + '/login');
    await sync.click('#run');
    await sync.waitForSelector('#run:enabled');
    assert.match(await sync.innerText('#status'), /登录/);
    assert.deepEqual(errors, []);
    console.log('PASS', tmp);
  } finally { await ctx.close(); }
}

Object.assign(process.env, {
  SBI_LOCAL_ONLY: 'true', SBI_PORTFOLIO_DB_PATH: path.join(tmp, 'demo.sqlite'),
  SBI_AUTH_PASSWORD: randomUUID(), SBI_JWT_SECRET: randomUUID()
});
require('../lib/stockSplitScan').scanSymbol = (...args) => args.at(-1)(null, {});
const server = require('../app').app.listen(0, '127.0.0.1', () => {
  test(server).catch(err => { console.error(err); process.exitCode = 1; }).finally(() => server.close());
});
