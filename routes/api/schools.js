import listSchools from '../../database/account-info/schools/list-schools.js';

import { Router } from 'express';

const router = Router();

function parseLimit (value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return Math.min(100, Math.floor(number));
}

// Public read-only listing — used by the settings school search. A plain call
// without `q` keeps the old full-list behaviour for existing clients. A search
// defaults to 30 results and can cap with `limit`.
router.get('/', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const limit = parseLimit(req.query.limit) ?? (q ? 30 : null);
  const list = await listSchools({ q, limit });
  res.json({ schools: list });
});

export default router;
