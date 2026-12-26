import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const directory = mkdtempSync(join(tmpdir(), 'sbi-mcp-'));
process.env.SBI_PORTFOLIO_DB_PATH = join(directory, 'test.sqlite');
process.env.SBI_LOCAL_ONLY = 'true';
process.env.SBI_CALENDAR_MODE = 'local';
const { default: seed } = await import('../tests/helpers/portfolio-fixture.js');
const { default: settings } = await import('../lib/settings.js');
const { default: { app } } = await import('../app.js');
const client = new Client({ name: 'tracker-test', version: '1.0.0' });
const server = app.listen(0, '127.0.0.1');

async function query(name, args) {
  const response = await client.callTool({ name, arguments: args });
  assert(!response.isError, response.content[0].text);
  return JSON.parse(response.content[0].text);
}

try {
  await once(server, 'listening');
  await seed();
  await settings.initialize();
  const token = await settings.save('SBI_READ_TOKEN', 'save', null, null, settings.revision());
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./server.mjs', import.meta.url))],
    env: { SBI_TRACKER_URL: 'http://127.0.0.1:' + server.address().port, SBI_READ_TOKEN: token }
  }));
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(),
    ['sbi_holdings', 'sbi_price_history', 'sbi_transactions']);
  const portfolio = await query('sbi_holdings', {});
  const { instrumentId } = portfolio.rows.find(row => row.assetType === 'STOCK');
  const trades = await query('sbi_transactions', { instrumentId, accountCategory: 'NISA', limit: 1 });
  assert.equal(trades.rows[0].date, '2024-09-02');
  const prices = await query('sbi_price_history', {
    instrumentId, from: '2024-07-30', to: '2024-08-30', indicators: 'macd'
  });
  assert.equal(prices.rows[0].macd.line, 7);
  const fund = portfolio.rows.find(row => row.assetType === 'FUND');
  assert.equal((await query('sbi_transactions', { instrumentId: fund.instrumentId })).total, 1);
  await settings.save('SBI_READ_TOKEN', 'reset', null, null, settings.revision());
  assert.equal((await client.callTool({ name: 'sbi_holdings', arguments: {} })).isError, true);
  console.log('MCP client → stdio → Tracker → SQLite passed');
} finally {
  await client.close();
  server.close();
  rmSync(directory, { recursive: true, force: true });
}
