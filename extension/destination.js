import { tracker } from './transfer.js';
import { delay } from './flows.js';

export function destination(value) {
  const raw = value.trim();
  if (!/^(?:https?:\/\/)?[a-z0-9.-]+(?::\d+)?(?:\/import)?\/?$/i.test(raw)) {
    throw Error('请填写 Tracker 域名，不要包含账号、路径或查询参数');
  }
  const url = new URL(raw.includes('://') ? raw : 'https://' + raw);
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) {
    throw Error('请使用 HTTPS');
  }
  if (url.hostname.endsWith('.sbisec.co.jp')) throw Error('请填写自己的 Tracker 地址');
  return url.origin;
}

export function permission(origin) {
  const url = new URL(origin);
  return { origins: [url.protocol + '//' + url.hostname + '/*'] };
}

export async function connect(origin) {
  if (!await chrome.permissions.contains(permission(origin))) throw Error('请在设置中授权 Tracker 网站');
  const url = origin + '/import';
  const tabs = await chrome.tabs.query({ currentWindow: true, url: permission(origin).origins });
  const target = tabs.find(tab => tab.url?.split(/[?#]/)[0] === url) ||
    await chrome.tabs.create({ url, active: false });
  for (let i = 0; i < 24; i++) {
    try {
      if (await tracker(target.id, origin) === origin) return target.id;
    } catch { /* The form may still be loading. */ }
    await delay(300);
  }
  throw Error('请先在 Tracker 标签页完成登录，打开导入页，再点「验证并保存」');
}
