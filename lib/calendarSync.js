const { urls, parse, download } = require('./calendarSources');

const DAY = 86400000;
const names = Object.keys(urls);
const modeNames = ['local', 'compare', 'official'];
const fresh = (entry, now) => entry?.success && now - entry.success < 14 * DAY && now >= entry.success;
const covers = (entry, date) => entry?.years?.includes(date.slice(0, 4));
const session = (entry, date) => entry.days[date] || 'Regular';

function createSync({ read, write, mode, now = () => Date.now(), fetchPage = download }) {
  let data = {};
  let loading, running, controller;

  function initialize() {
    if (!loading) loading = read().then(saved => { data = saved || {}; }).catch(error => {
      loading = undefined;
      throw error;
    });
    return loading;
  }

  function resolve(calendar, date) {
    if (mode() !== 'official' || !/^20\d\d-\d\d-\d\d$/.test(date)) return null;
    const sources = calendar === 'JPX' ? ['JPX'] : calendar === 'US_EQUITY' ? ['NYSE', 'Nasdaq'] : [];
    if (!sources.length || [0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay())) return null;
    const time = now();
    if (!sources.every(s => fresh(data[s], time) && covers(data[s], date))) return null;
    const value = session(data[sources[0]], date);
    return sources.every(s => session(data[s], date) === value) ? value : null;
  }

  async function update(source, signal) {
    const previous = data[source] || {};
    try {
      const next = parse(source, await fetchPage(source, signal));
      const time = now();
      const zone = source === 'JPX' ? 'Asia/Tokyo' : 'America/New_York';
      const year = Number(new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: zone }).format(time));
      if (!next.years.includes(String(year)) ||
          previous.years?.some(y => +y >= year && !next.years.includes(y))) {
        throw Error('Coverage missing');
      }
      // A missing exception might be a broken parser. Keep the last good
      // snapshot until the change can be verified rather than assuming open.
      for (const date of Object.keys(previous.days || {})) {
        if (covers(next, date) && !next.days[date]) throw Error('Missing prior dates');
      }
      return { ...next, attempt: time, success: time, successes: (previous.successes || 0) + 1, failures: 0 };
    } catch (error) {
      const reason = /^(HTTP \d{3}|Coverage missing|Missing prior dates|Unexpected or incomplete calendar)$/.test(error.message)
        ? error.message : 'Download failed';
      return { ...previous, attempt: now(), error: reason, successes: 0, failures: (previous.failures || 0) + 1 };
    }
  }

  async function sync(manual) {
    await initialize();
    if (mode() === 'local') return;
    const due = names.filter(name => {
      const entry = data[name];
      return manual || !entry || now() - entry.attempt >= (entry.failures ? DAY : 7 * DAY);
    });
    if (!due.length) return;
    controller = new AbortController();
    const signal = controller.signal;
    const results = await Promise.all(due.map(name => update(name, signal)));
    if (signal.aborted || mode() === 'local') return;
    const next = { ...data };
    due.forEach((name, i) => { next[name] = results[i]; });
    await write(next);
    data = next;
  }

  function refresh(manual = false) {
    if (!running) running = sync(manual).finally(() => { running = controller = undefined; });
    return running;
  }

  function status(local) {
    const time = now();
    const sources = names.map(name => {
      const entry = data[name] || {};
      return { ...entry, name, url: urls[name], fresh: !!fresh(entry, time), differences: [] };
    });
    const conflicts = [];
    const years = [...new Set(sources.flatMap(s => s.years || []))].sort();
    for (const year of years) {
      for (let t = Date.UTC(+year, 0, 1); t < Date.UTC(+year + 1, 0, 1); t += DAY) {
        const day = new Date(t);
        if ([0, 6].includes(day.getUTCDay())) continue;
        const date = day.toISOString().slice(0, 10);
        for (const s of sources) {
          if (!covers(s, date)) continue;
          const expected = (s.name === 'JPX' ? local.isJpxSession(date) : local.isUsEquitySession(date)) ? 'Regular' : 'Closed';
          const actual = session(s, date);
          if (actual !== expected) s.differences.push({ date, expected, actual,
            active: !!resolve(s.name === 'JPX' ? 'JPX' : 'US_EQUITY', date) });
        }
        if (covers(data.NYSE, date) && covers(data.Nasdaq, date) &&
            session(data.NYSE, date) !== session(data.Nasdaq, date)) {
          conflicts.push({ date, nyse: session(data.NYSE, date), nasdaq: session(data.Nasdaq, date) });
        }
      }
    }
    const [jp, ny, nas] = sources;
    return { mode: mode(), sources, conflicts,
      japan: jp.fresh ? jp.years : [],
      us: ny.fresh && nas.fresh ? ny.years.filter(y => nas.years.includes(y)) : [] };
  }

  return { initialize, refresh, resolve, status, cancel: () => controller?.abort() };
}

module.exports = { createSync, modeNames };
