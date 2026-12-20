// Only the labels and stable paths are reused. ETGate URLs include session data.
export const flows = [
  {
    id: 'jp', name: '日股与投资信托', note: '包含基金定投',
    start: 'https://site3.sbisec.co.jp/ETGate/',
    steps: [
      ['口座状況', 'nav.slc-global-nav a'],
      ['取引履歴', '#account-local-nav a'],
      ['照会', 'tr:nth-of-type(6) input']
    ],
    download: '#csvlink a', header: '約定日,銘柄,銘柄コード'
  },
  {
    id: 'us', name: '美股', note: '外国株式 · 約定履歴',
    start: 'https://member.c.sbisec.co.jp/foreign/account/trade-history',
    steps: [['照会', '#search-button button']],
    download: '#account-history button', header: '国内約定日,銘柄,銘柄コード'
  },
  {
    id: 'fx', name: 'FX', note: '独立站点 · 決済明細',
    start: 'https://site.fx.sbisec.co.jp/pcweb/home',
    steps: [['決済明細', 'nav a, li.open a, nav [role=button]']],
    download: 'div.justify-end > button', header: '注文番号,約定日,建玉番号,通貨ペア'
  },
  {
    id: 'div', name: '股息与分配金', note: '默认当月，跨月可能漏掉上月记录',
    start: 'https://site.sbisec.co.jp/account/assets/dividends',
    steps: [['照会', '#search-condition button, #search button']],
    download: '#results button', header: '受渡日,口座,商品,銘柄名,数量'
  }
];

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function openSource(flow) {
  return (await chrome.tabs.create({ url: flow.start, active: false })).id;
}

// This function runs in the isolated world of a single broker tab.
function press(id, start, label, selector, download, previousPage) {
  const entry = new URL(start);
  if (location.origin !== entry.origin ||
      !(location.pathname === entry.pathname ||
        (id === 'fx' && download && location.pathname.startsWith('/pcweb/')))) return;
  if (document.readyState === 'loading' || [...document.querySelectorAll('input[type=password]')].some(el => el.getClientRects().length)) return;
  if (previousPage === performance.timeOrigin) return;
  const clean = s => s?.replace(/[\s\uE000-\uF8FF]/g, '');
  const find = query => [...document.querySelectorAll(query)].filter(el =>
    !el.matches(':disabled, [aria-disabled=true]') &&
    [el.innerText, el.textContent, el.value, el.alt, el.getAttribute('aria-label')]
      .some(text => clean(text) === label));
  let options = find(selector);
  // Some navigation links live inside hover menus even on the desktop site.
  if (!options.length && !download && label !== '照会') options = find('nav a, nav button');
  if (!options.length && id === 'jp' && label === '照会' && document.querySelector('#account-local-nav')) {
    options = find('input[type=submit], input[type=image], button');
  }
  const visible = options.filter(el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
  if (visible.length || download || label === '照会') options = visible;
  if (options.length > 1) return 'ambiguous';
  if (!options.length) return;
  const button = options[0];
  if (download) {
    const last = globalThis.sbiDownloadCandidate;
    delete globalThis.sbiDownloadCandidate;
    if (document.readyState !== 'complete' || button.closest('[aria-busy=true], [inert]') ||
        [...document.querySelectorAll('main [aria-busy=true], main [role=progressbar]')]
          .some(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')) return 'busy';
    // The extension's isolated world survives successive checks of this document.
    const now = performance.now();
    if (last?.button !== button || now - last.checked > 1500) {
      globalThis.sbiDownloadCandidate = { button, since: now, checked: now };
      return 'settling';
    }
    last.checked = now;
    if (now - last.since < 900) {
      globalThis.sbiDownloadCandidate = last;
      return 'settling';
    }
    let delivered = false;
    const observe = () => { delivered = true; };
    button.addEventListener('click', observe, { capture: true, once: true });
    try { button.click(); }
    finally { button.removeEventListener('click', observe, true); }
    return delivered ? 'clicked' : 'unconfirmed';
  }
  // Return before a full-page navigation destroys the execution context.
  setTimeout(() => button.click(), 0);
  return performance.timeOrigin;
}

export async function click(tabId, flow, step, previousPage, started = () => false) {
  const [label, selector] = step;
  const download = label === 'CSVダウンロード';
  const until = Date.now() + 14000;
  let waiting = false;
  do {
    if (started()) return 'started';
    const result = await chrome.scripting.executeScript({
      target: { tabId }, func: press,
      args: [flow.id, flow.start, label, selector, download, previousPage ?? null]
    }).catch(() => {
      // A download may have navigated away during dispatch. Never blindly repeat it.
      if (download) return [{ result: 'unconfirmed' }];
      return [];
    });
    const value = result[0]?.result;
    if (value === 'ambiguous') throw Error('有多个「' + label + '」，已停止');
    if (value === 'busy' || value === 'settling') waiting = true;
    else if (value) return value;
    await delay(300);
  } while (Date.now() < until);
  if (waiting) throw Error('查询结果未就绪，未点击下载');
  throw Error('未找到「' + label + '」，请检查登录、查询结果和页面布局');
}
