import listSchools from '../../database/account-info/schools/list-schools.js';
import createSchool from '../../database/account-info/schools/create-school.js';
import deleteSchool from '../../database/account-info/schools/delete-school.js';

import { Router } from 'express';

const router = Router();

function parseLimit (value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return Math.min(200, Math.floor(number));
}

function parseSkip (value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.floor(number);
}

router.get('/', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const limit = parseLimit(req.query.limit);
  const skip = parseSkip(req.query.skip);
  // Fetch one extra row to tell the page whether another page exists.
  const rows = await listSchools({
    q,
    limit: limit ? limit + 1 : null,
    skip,
    includeStateSearch: true
  });
  const hasMore = Boolean(limit && rows.length > limit);
  res.json({ schools: limit ? rows.slice(0, limit) : rows, hasMore });
});

router.post('/', async (req, res) => {
  const { name, state } = req.body || {};
  const result = await createSchool(name, state);
  if (result.ok) {
    res.status(201).json({ _id: result._id });
    return;
  }
  res.status(400).json({ error: result.error });
});

router.delete('/:schoolId', async (req, res) => {
  const ok = await deleteSchool(req.params.schoolId);
  res.sendStatus(ok ? 200 : 404);
});

export default router;
