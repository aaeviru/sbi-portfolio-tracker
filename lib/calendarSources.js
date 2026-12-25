const urls = Object.freeze({
  JPX: 'https://www.jpx.co.jp/corporate/about-jpx/calendar/index.html',
  NYSE: 'https://www.nyse.com/trade/hours-calendars',
  Nasdaq: 'https://www.nasdaq.com/market-activity/stock-market-holiday-schedule'
});

// Fetch public schedules only. Don't follow redirects to an unreviewed source.
async function download(source, signal) {
  const response = await fetch(urls[source], {
    redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
  });
  if (!response.ok) throw Error('HTTP ' + response.status);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 2 * 1024 * 1024) throw Error('Unexpected page size');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function check(ok) {
  if (!ok) throw Error('Unexpected or incomplete calendar');
}

function text(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&mdash;|&#8212;/gi, '—').replace(/\s+/g, ' ').trim();
}

// A JPX row currently has a malformed closing td. Bound cells by the
// next cell tag, then validate the values independently of the markup.
function tables(html) {
  return Array.from(html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi), table =>
    Array.from(table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), row =>
      Array.from(row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)(?=<\/?t[hd]\b|$)/gi), cell => text(cell[1]))));
}

const months = 'January February March April May June July August September October November December'.split(' ');
function dateKey(year, month, day) {
  const key = [year, String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
  const date = new Date(key + 'T00:00:00Z');
  check(/^20\d\d$/.test(year) && Number.isFinite(+date) && date.toISOString().startsWith(key));
  return key;
}

function put(days, date, value) {
  check(!Object.hasOwn(days, date));
  days[date] = value;
}

function parseJapan(rows, days) {
  for (const [header, ...body] of rows) {
    if (header?.join('|') !== '日付|名称') continue;
    for (const [label, name] of body) {
      const match = /^(\d{4})\/(\d{2})\/(\d{2})（[日月火水木金土]）$/.exec(label);
      check(match && name);
      const date = dateKey(...match.slice(1));
      check(label.includes('日月火水木金土'[new Date(date).getUTCDay()]));
      put(days, date, 'Closed');
    }
  }
}

function parseNasdaq(rows, days) {
  for (const [header, ...body] of rows) {
    if (header?.join('|') !== 'Holiday|Date|Market Status') continue;
    for (const [name, label, status] of body) {
      const match = /^([A-Z][a-z]+) (\d{1,2}), (20\d\d)$/.exec(label);
      const early = name === 'Early Close';
      check(match && (early ? /^1:00 p\.m\.( ET)?$/.test(status) : status === 'Closed'));
      put(days, dateKey(match[3], months.indexOf(match[1]) + 1, match[2]), early ? '13:00' : 'Closed');
    }
  }
}

function parseNyse(rows, html, days) {
  const table = rows.find(row => /^Holiday\b/.test(row[0]?.[0]));
  check(table);
  const years = table[0].slice(1);
  check(years.length && years.every(year => /^20\d\d$/.test(year)));
  for (const [name, ...cells] of table.slice(1)) {
    check(cells.length === years.length);
    cells.forEach((cell, index) => {
      const year = years[index];
      // NYSE does not move a Saturday New Year's Day to December 31.
      if (/^—( \d+)?$/.test(cell) && /^New Year/.test(name) && new Date(year + '-01-01').getUTCDay() === 6) return;
      const match = /^([A-Z][a-z]+), ([A-Z][a-z]+) (\d{1,2})(?: \d+)?(?: \([^)]+\))?$/.exec(cell);
      check(match);
      const date = dateKey(year, months.indexOf(match[2]) + 1, match[3]);
      check(new Date(date).toUTCString().startsWith(match[1].slice(0, 3)));
      put(days, date, 'Closed');
    });
  }
  // The page repeats its footnotes. Ignore options and late-session times.
  const notes = text(html).matchAll(/Each market will close early at ([^.]+p\.m\.) (?:\([^)]*\) )?on ([^.]+)/g);
  const early = new Set();
  for (const [, time, dates] of notes) {
    check(time === '1:00 p.m.');
    for (const [, month, day, year] of dates.matchAll(/([A-Z][a-z]+) (\d{1,2}), (20\d\d)/g)) {
      check(years.includes(year));
      early.add(dateKey(year, months.indexOf(month) + 1, day));
    }
  }
  for (const day of early) put(days, day, '13:00');
}

function parse(source, html) {
  const clean = html.replace(/<!--[^]*?-->|<script\b[^>]*>[^]*?<\/script>/gi, '');
  const days = {};
  const rows = tables(clean);
  if (source === 'JPX') parseJapan(rows, days);
  else if (source === 'Nasdaq') parseNasdaq(rows, days);
  else if (source === 'NYSE') parseNyse(rows, clean, days);
  else throw Error('Unknown source');

  // Only complete years can turn an unlisted weekday into a trading day.
  const years = [...new Set(Object.keys(days).map(d => d.slice(0, 4)))].sort();
  check(years.length > 0 && years.length <= 10);
  for (const year of years) {
    const dates = Object.keys(days).filter(date => date.startsWith(year));
    const closed = dates.filter(date => days[date] === 'Closed');
    if (source === 'JPX') {
      check(closed.length >= 19 && closed.length <= 32);
      for (const month of ['02','03','04','07','08','09','10','11']) {
        check(closed.some(date => date.slice(5, 7) === month));
      }
      for (const suffix of ['01-01','01-02','01-03','05-03','05-04','05-05','12-31']) {
        check(days[year + '-' + suffix] === 'Closed');
      }
    } else {
      const saturdayNewYear = new Date(year + '-01-01').getUTCDay() === 6;
      check(closed.length >= (saturdayNewYear ? 9 : 10) && closed.length <= 18);
      check(dates.every(d => ![0, 6].includes(new Date(d).getUTCDay())));
      check(closed.some(d => d.slice(5, 7) === '01') && closed.some(d => d.slice(5, 7) === '12'));
      check(dates.some(d => d.slice(5, 7) === '11' && days[d] === '13:00'));
      // Never treat a truncated Christmas Eve footnote as a normal session.
      const eve = year + '-12-24';
      if (![0, 6].includes(new Date(eve).getUTCDay())) check(days[eve]);
    }
  }
  return { years, days };
}

module.exports = { urls, parse, download };
