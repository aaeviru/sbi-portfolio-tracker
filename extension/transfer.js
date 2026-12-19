import { click, delay } from './flows.js';

// Register only around the expected click. Never enumerate the download history.
export async function downloadCsv(tabId, flow) {
  const origin = new URL(flow.start).origin;
  const filename = flow.id + '-' + crypto.randomUUID() + '.csv';
  let id;
  function rename(item, suggest) {
    if (id !== undefined || !/\.csv$/i.test(item.filename)) return;
    const source = new URL(item.finalUrl || item.url);
    if (source.origin !== origin) return;
    id = item.id;
    suggest({ filename: 'SBI-Sync/' + filename, conflictAction: 'uniquify' });
  }
  chrome.downloads.onDeterminingFilename.addListener(rename);
  try {
    await click(tabId, flow, ['CSVダウンロード', flow.download]);
    const until = Date.now() + 30000;
    do {
      await delay(300);
      if (id === undefined) continue;
      const [item] = await chrome.downloads.search({ id });
      if (!item || item.state === 'interrupted') throw Error('下载中断');
      if (item.state === 'complete') {
        if (!item.filename.replaceAll('\\', '/').endsWith('/SBI-Sync/' + filename)) {
          throw Error('文件保存在其他位置，请手动选取 CSV');
        }
        return filename;
      }
    } while (Date.now() < until);
    throw Error('未确认下载完成，请检查浏览器下载记录或手动选取 CSV');
  } finally {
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
