const express = require('express');
const settings = require('./settings');
const { readPortfolio } = require('./db');
const { dateOnlyKey } = require('./dateDomains');
const queries = require('./portfolioQueries');

const text = value => value.trim() && value.length <= 512;
const date = value => value && dateOnlyKey(value) === value;
const paging = {
  offset: value => /^\d{1,9}$/.test(value),
  limit: value => /^[1-9]\d{0,2}$/.test(value) && Number(value) <= 500
};

function parse(input, fields, required) {
  for (const name of required) {
    if (!Object.hasOwn(input, name)) return null;
  }
  const params = Object.create(null);
  for (const [name, value] of Object.entries(input)) {
    if (!Object.hasOwn(fields, name) || typeof value !== 'string' || !fields[name](value)) return null;
    params[name] = Object.hasOwn(paging, name) ? Number(value) : value;
  }
  if (params.from && params.to && params.from > params.to) return null;
  return params;
}

module.exports = function portfolioApi(gold) {
  const router = express.Router();
  router.use((req, res, next) => {
    const match = /^Bearer ([\w-]{43})$/i.exec(req.get('Authorization') || '');
    if (!match || !settings.tokenMatches(match[1])) return res.status(401).json({ error: 'Invalid API token' });
    if (req.method !== 'GET') return res.status(405).set('Allow', 'GET').json({ error: 'GET required' });
    next();
  });

  function route(path, read, fields, required = []) {
    router.get(path, async (req, res) => {
      const query = parse(req.query, fields, required);
      if (!query) return res.status(400).json({ error: 'Invalid query parameters' });
      try {
        const data = await readPortfolio((db, all) => read(db, all, query, gold));
        res.json(data);
      } catch {
        res.status(503).json({ error: 'Unable to read portfolio' });
      }
    });
  }

  route('/holdings', queries.holdings, {
    instrumentId: text, accountCategory: text, groupBy: value => ['instrument', 'account'].includes(value)
  });
  route('/transactions', queries.transactions, {
    instrumentId: text, accountCategory: text, from: date, to: date, ...paging
  });
  route('/price-history', queries.history, {
    instrumentId: text, from: date, to: date, indicators: value => ['macd', 'all'].includes(value), ...paging
  }, ['instrumentId', 'from', 'to']);
  router.use((req, res) => res.status(404).json({ error: 'Unknown query' }));
  return router;
};
