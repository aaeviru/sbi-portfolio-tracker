import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

if (!process.env.SBI_TRACKER_URL) throw Error('Set SBI_TRACKER_URL to the Tracker LAN address.');
const origin = new URL(process.env.SBI_TRACKER_URL);
const token = process.env.SBI_READ_TOKEN;
if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password ||
    origin.pathname !== '/' || origin.search || origin.hash || !/^[\w-]{43}$/.test(token || '')) {
  throw Error('Set SBI_TRACKER_URL to the Tracker origin and SBI_READ_TOKEN to the token from Settings.');
}

const server = new McpServer({ name: 'sbi-portfolio-tracker', version: '1.0.0' });
const instrumentId = z.string().min(1).describe('Exact Tracker identifier, including .T or FUND: where applicable');
const accountCategory = z.string().min(1).optional().describe('Exact SBI category returned by holdings grouped by account');
const date = z.iso.date().describe('Inclusive YYYY-MM-DD');
const paging = {
  offset: z.number().int().nonnegative().optional().describe('Use nextOffset until null to retrieve all results'),
  limit: z.number().int().min(1).max(500).optional().describe('Page size, default 100')
};

function register(name, path, description, inputSchema) {
  server.registerTool(name, {
    description, inputSchema, annotations: { readOnlyHint: true, destructiveHint: false }
  }, async (args, { signal }) => {
    const url = new URL('/api/v1/' + path, origin);
    url.search = new URLSearchParams(args).toString();
    try {
      const response = await fetch(url, {
        headers: { Authorization: 'Bearer ' + token }, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
      });
      if (!response.ok) return failure('Tracker returned HTTP ' + response.status);
      const data = await response.json();
      if (!Array.isArray(data?.rows)) return failure('Unexpected Tracker response.');
      return { content: [{ type: 'text', text: JSON.stringify(data) }] };
    } catch {
      return failure('Cannot read Tracker at the configured LAN address.');
    }
  });
}

function failure(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

register('sbi_holdings', 'holdings',
  'Current SBI holdings, grouped by instrument or account. pricedValueJpy covers only priced positions in this selection. Check unpricedCount.',
  { instrumentId: instrumentId.optional(), accountCategory, groupBy: z.enum(['instrument', 'account']).optional() });
register('sbi_transactions', 'transactions',
  'Recorded trades, income and FX, including closed positions. Filter by SBI source dates. US domestic trade dates may differ from market dates. Follow nextOffset for all rows.',
  { instrumentId: instrumentId.optional(), accountCategory, from: date.optional(), to: date.optional(), ...paging });
register('sbi_price_history', 'price-history',
  'Stored daily prices by local market date, with optional indicators. For pre-trade analysis end before the trading session. Follow nextOffset for all rows.',
  { instrumentId, from: date, to: date, indicators: z.enum(['macd', 'all']).optional(), ...paging });

await server.connect(new StdioServerTransport());
