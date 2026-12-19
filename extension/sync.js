import { flows, openSource, click, delay } from './flows.js';
import { downloadCsv, inspect, tracker } from './transfer.js';

const $ = id => document.getElementById(id);
const tabId = Number(location.hash.slice(1));
const pending = new Map();
const rows = new Map();
let origin;
let folder;

// Keep just the directory handle in extension-local storage. No CSV contents.
async function savedFolder(handle) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('sbi-sync', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('settings');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const data = db.transaction('settings', handle ? 'readwrite' : 'readonly').objectStore('settings');
      const req = handle ? data.put(handle, origin) : data.get(origin);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally { db.close(); }
}

function history(flow, success = false) {
  const key = origin + '/' + flow.id;
  if (success) localStorage.setItem(key, new Date().toISOString());
  const date = localStorage.getItem(key);
  rows.get(flow).last.textContent = date ? '上次导入 ' + new Date(date).toLocaleString('zh-CN') : '暂无导入记录';
}

function status(flow, text, error = false) {
  const el = rows.get(flow).progress;
  el.textContent = text;
  el.classList.toggle('error', error);
}

function waiting() {
  return [...pending.keys()].filter(flow => rows.get(flow).box.checked);
}

function controls(busy) {
  for (const el of document.querySelectorAll('input, button')) el.disabled = busy;
  $('folder').hidden = !waiting().length;
  $('run').textContent = folder ? '同步所选记录' : '下载所选 CSV';
}

async function run(task) {
  controls(true);
  $('status').textContent = '';
  try {
    await navigator.locks.request('sbi-sync', { ifAvailable: true }, lock => {
      if (!lock) throw Error('另一个标签页正在同步，请等它完成');
      return task();
    });
  } catch (error) {
    $('status').textContent = error.name === 'AbortError' ? '已取消选择，可以重新选择。' : error.message;
  } finally {
    controls(false);
  }
}

async function upload(file, expected) {
  const { flow, bytes } = await inspect(file, flows);
  if (expected && expected !== flow) throw Error('文件类型和下载入口不一致，未上传');
  status(flow, '正在导入…');
  try {
    const result = await tracker(tabId, origin, flow.id, bytes);
    if (result.total) history(flow, true);
    status(flow, result.total ? '新增 ' + result.inserted + ' 条 · 更新 ' + result.updated + ' 条' : '没有可导入的记录');
    pending.delete(flow);
  } catch (error) {
    status(flow, error.message, true);
    throw error;
  }
}

async function fromFolder(flow) {
  let file;
  try {
    const handle = await folder.getFileHandle(pending.get(flow));
    file = await handle.getFile();
  } catch {
    throw Error('请重新选择本次下载所在的 SBI-Sync 文件夹');
  }
  await upload(file, flow);
}

async function downloadSelected() {
  const selected = flows.filter(flow => rows.get(flow).box.checked);
  if (!selected.length) throw Error('请至少选择一项');
  await tracker(tabId, origin);
  for (const flow of selected) {
    pending.delete(flow);
    try {
      status(flow, '正在打开页面…');
      const source = await openSource(flow);
      let previous;
      for (const step of flow.steps) {
        status(flow, '正在查找「' + step[0] + '」');
        const page = await click(source, flow, step, previous);
        if (flow.id === 'jp') previous = page;
        else await delay(1000);
      }
      status(flow, '正在下载…');
      pending.set(flow, await downloadCsv(source, flow));
      status(flow, '已下载 · 等待导入');
      if (folder) await fromFolder(flow);
    } catch (error) {
      status(flow, error.message, true);
    }
  }
  if (waiting().length) $('status').textContent = '请选择下载目录里的 SBI-Sync 文件夹，导入已勾选的待处理文件。';
}

$('run').onclick = () => run(downloadSelected);
$('folder').onclick = () => run(async () => {
  const chosen = await showDirectoryPicker({ id: 'sbi-sync', startIn: 'downloads', mode: 'read' });
  if (chosen.name !== 'SBI-Sync') throw Error('请只选择 SBI-Sync 子文件夹');
  folder = chosen;
  for (const flow of waiting()) {
    try { await fromFolder(flow); }
    catch (error) { status(flow, error.message, true); }
  }
  if (!waiting().length) await savedFolder(folder).catch(() => {});
});
$('manual').onclick = () => $('files').click();
$('files').onchange = () => run(async () => {
  const files = [...$('files').files];
  $('files').value = '';
  const failures = [];
  for (const [index, file] of files.entries()) {
    try { await upload(file); }
    catch (error) { failures.push('文件 ' + (index + 1) + ' · ' + error.message); }
  }
  $('status').textContent = failures.join(' / ');
});

async function init() {
  try {
    origin = await tracker(tabId);
  } catch {
    $('target').textContent = '请先打开并登录 sbi-portfolio-tracker 的 /import 页面，然后点击工具栏里的插件。';
    return;
  }
  $('target').textContent = '将导入 ' + origin + ' · 请保持导入页和本页打开';
  for (const flow of flows) {
    const label = document.createElement('label');
    label.innerHTML = '<input type="checkbox" checked><span class="info"><b></b><small></small></span>' +
      '<span class="progress"><span></span><small></small></span>';
    label.querySelector('b').textContent = flow.name;
    label.querySelector('small').textContent = flow.note;
    rows.set(flow, {
      box: label.querySelector('input'), progress: label.querySelector('.progress span'),
      last: label.querySelector('.progress small')
    });
    rows.get(flow).box.onchange = () => controls(false);
    $('sources').append(label);
    history(flow);
  }
  const saved = await savedFolder().catch(() => null);
  if (saved && await saved.queryPermission().catch(() => null) === 'granted') folder = saved;
  controls(false);
}

init();
