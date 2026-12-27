import reportQuestion from '../../database/sciencebowlreader/report-question.js';
import { getVerifiedUsername } from '../../server/authentication.js';

import { Router } from 'express';

const router = Router();

// Anyone can report, and report text is later read by admins and by the
// nightly AI reviewer, so only well-formed, bounded input is stored.
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const MAX_REASONS = 10;
const MAX_REASON = 100;
const MAX_DESCRIPTION = 1000;

function cleanText (value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

router.post('/', async (req, res) => {
  res.header('Access-Control-Allow-Origin', '*');
  const _id = req.body?._id;
  const rawReason = req.body?.reason;
  const reasons = (Array.isArray(rawReason) ? rawReason : [rawReason])
    .map(reason => cleanText(reason, MAX_REASON))
    .filter(Boolean);
  const description = req.body?.description ?? req.body?.note ?? '';

  // A malformed id used to throw inside reportQuestion (after the report was
  // stored), and an unhandled async error crashes the whole server.
  if (typeof _id !== 'string' || !OBJECT_ID.test(_id) ||
      rawReason === undefined || reasons.length === 0 || reasons.length > MAX_REASONS ||
      typeof description !== 'string') {
    return res.status(400).json({ error: 'Invalid report.' });
  }

  const rawKind = cleanText(req.body?.kind ?? req.body?.type, 20).toLowerCase();
  const packetNumber = Number(req.body?.packetNumber ?? req.body?.packet);
  const reporter = getVerifiedUsername(req.session) || 'guest';

  try {
    const successful = await reportQuestion(
      _id,
      reasons,
      description.trim().slice(0, MAX_DESCRIPTION),
      true,
      {
        reporter,
        setName: cleanText(req.body?.setName ?? req.body?.set, 200),
        round: cleanText(req.body?.round, 120),
        packetNumber: Number.isFinite(packetNumber) && packetNumber > 0 ? packetNumber : undefined,
        kind: rawKind
      }
    );
    if (!successful) return res.status(400).json({ error: 'Invalid report.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('report-question failed:', err);
    res.status(500).json({ error: 'Could not save the report. Try again.' });
  }
});

export default router;
