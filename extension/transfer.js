import { click, delay } from './flows.js';

// A download starts before Chrome necessarily knows its final filename.
export async function downloadCsv(tabId, flow, report) {
  const origin = new URL(flow.start).origin;
  const filename = flow.id + '-' + crypto.randomUUID() + '.csv';
  let id;
  const started = () => id !== undefined;
  function match(item) {
    try { return new URL(item.finalUrl || item.url).origin === origin; }
    catch { return false; }
  }
  function created(item) {
    if (!started() && match(item)) {
      id = item.id;
      report('浏览器已开始下载');
    }
  }
  function rename(item, suggest) {
    if (!match(item) || !/\.csv$/i.test(item.filename)) return;
    created(item);
    if (item.id === id) suggest({ filename: 'SBI-Sync/' + filename, conflictAction: 'uniquify' });
  }
  chrome.downloads.onCreated.addListener(created);
  chrome.downloads.onDeterminingFilename.addListener(rename);
  try {
    for (let attempt = 0; attempt < 2 && !started(); attempt++) {
      report(attempt ? '未检测到下载，重新检查按钮并重试一次' : '等待查询结果和下载按钮');
      const result = await click(tabId, flow, ['CSVダウンロード', flow.download], null, started);
      if (started()) break;
      report(result === 'clicked' ? '按钮已收到点击，等待浏览器下载' : '点击未确认，等待浏览器下载');
      const deadline = Date.now() + 5000;
      while (!started() && Date.now() < deadline) await delay(200);
      if (result !== 'clicked') break;
    }
    if (!started()) throw Error('未检测到匹配的下载任务，请查看 SBI 页面提示');
    const until = Date.now() + 30000;
    do {
      const [item] = await chrome.downloads.search({ id });
      if (!item || item.state === 'interrupted') throw Error('下载中断，请检查浏览器下载记录');
      if (item.state === 'complete') {
        if (!match(item) || !item.filename.replaceAll('\\', '/').endsWith('/SBI-Sync/' + filename)) {
          throw Error('文件来源或保存位置不符，请手动选取 CSV');
        }
        report('下载完成');
        return filename;
      }
      await delay(300);
    } while (Date.now() < until);
    throw Error('下载已开始，30 秒内未完成，请检查浏览器下载记录');
  } finally {
    chrome.downloads.onCreated.removeListener(created);
    chrome.downloads.onDeterminingFilename.removeListener(rename);
  }
}

export async function inspect(file, flows) {
  if (!/\.csv$/i.test(file.name) || !file.size || file.size > 8 * 1024 * 1024) {
    throw Error('只支持非空且不超过 8 MB 的 CSV');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const lines = new TextDecoder('shift_jis').decode(bytes).split(/\r?\n/);
  const matches = flows.filter(flow => lines.some(line =>
    line.replace(/"/g, '').startsWith(flow.header + ',')));
  if (matches.length !== 1) throw Error('无法识别 SBI 表头，未上传');
  return { flow: matches[0], bytes };
}

// This function runs only inside the tab granted by the toolbar click.
// The session and CSRF field stay inside the original tracker page.
async function trackerPage(expectedOrigin, kind, encoded) {
  if (location.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return;
  if (location.pathname !== '/import' || (expectedOrigin && expectedOrigin !== location.origin)) return;
  const endpoint = kind === 'fx' ? '/import/fx' : '/import/sbi';
  const form = document.querySelector('form[action="' + endpoint + '"]');
  if (!form?.querySelector('input[type=file][name=csv]') || !form.querySelector('[name=_csrf]') ||
      document.querySelector('h1')?.textContent.trim() !== 'SBI CSV Import') return;
  if (!encoded) return location.origin;
  const body = new FormData(form);
  const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  body.set('csv', new Blob([bytes], { type: 'text/csv' }), 'sbi-' + kind + '.csv');
  const response = await fetch(location.origin + endpoint, {
    method: 'POST', body, credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
    signal: AbortSignal.timeout(45000)
  });
  if (!response.ok) return { error: response.status };
  const html = await response.text();
  const result = html.match(/Imported\s+(\d+) rows from (?:SBI|FX) CSV\.\s+Inserted: (\d+)\.\s+Updated: (\d+)\./);
  if (result) return { total: +result[1], inserted: +result[2], updated: +result[3] };
}

export async function tracker(tabId, origin = null, kind = null, bytes = null) {
  let encoded = '';
  if (bytes) {
    for (let i = 0; i < bytes.length; i += 24576) {
      encoded += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)));
    }
  }
  const results = await chrome.scripting.executeScript({
    target: { tabId }, func: trackerPage, args: [origin, kind, encoded]
  }).catch(() => []);
  const result = results[0]?.result;
  if (!result) throw Error('请在已登录的 Tracker 导入页重新打开插件，未确认导入');
  if (result.error) throw Error('导入失败（HTTP ' + result.error + '），请检查文件和登录状态');
  return result;
}
