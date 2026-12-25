const fs = require('node:fs');
const settings = require('./settings');
const { withDb, DB_PATH } = require('./db');
const { createSync } = require('./calendarSync');

function query(operation) {
  return new Promise((resolve, reject) => withDb((err, db, close) => {
    if (err) return reject(err);
    operation(db, (error, result) => {
      close();
      if (error) reject(error);
      else resolve(result);
    });
  }));
}

const mode = () => settings.get('SBI_CALENDAR_MODE');
const service = createSync({
  mode,
  async read() {
    if (!fs.existsSync(DB_PATH)) return {};
    try {
      const row = await query((db, done) => db.readCalendar(done));
      return row ? JSON.parse(row.snapshot) : {};
    } catch {
      console.warn('Cannot load calendar cache. Using local calendars.');
      return {};
    }
  },
  write: data => query((db, done) => db.writeCalendar(JSON.stringify(data), done))
});

async function checkDue() {
  try {
    await settings.initialize();
    if (mode() !== 'local') await service.refresh();
  } catch {
    console.warn('Calendar sync failed. Will retry at the next check.');
  }
}

module.exports = { ...service, checkDue };
