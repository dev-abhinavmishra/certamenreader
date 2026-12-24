import { COOKIE_MAX_AGE } from '../../constants.js';
import { reactivateAccount } from '../../database/account-info/account-deletion.js';
import { users } from '../../database/account-info/collections.js';
import { BANNED_MESSAGE, isLockedOut } from '../../lib/player-bans.js';
import { generateToken } from '../../server/authentication.js';
import { emailKey, normalizeEmail } from '../../server/email-address.js';

import crypto from 'crypto';
import jsonwebtoken from 'jsonwebtoken';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';

// Sign in with Apple for the iOS / iPadOS / macOS app.
// Verifies Apple's identityToken JWT against Apple's public JWKS using Node's
// built-in crypto, links to any existing account sharing the verified email,
// and starts the same cookie-session the website uses.
const router = Router();

const APPLE_KEYS_URL = 'https://appleid.apple.com/auth/keys';
const KEYS_TTL_MS = 60 * 60 * 1000;
const ALLOWED_AUDIENCES = (process.env.APPLE_CLIENT_IDS || process.env.APPLE_CLIENT_ID || 'org.certamenreader.app')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

users.createIndex({ appleId: 1 }, { unique: true, sparse: true }).catch(() => {});

let jwksCache = { keys: [], fetchedAt: 0 };

async function getApplePublicKey (kid) {
  const fresh = Date.now() - jwksCache.fetchedAt < KEYS_TTL_MS;
  let jwk = fresh ? jwksCache.keys.find(k => k.kid === kid) : null;
  if (!jwk) {
    const res = await fetch(APPLE_KEYS_URL, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Apple JWKS fetch failed (${res.status})`);
    const data = await res.json();
    jwksCache = { keys: Array.isArray(data.keys) ? data.keys : [], fetchedAt: Date.now() };
    jwk = jwksCache.keys.find(k => k.kid === kid);
  }
  if (!jwk) throw new Error('Unknown Apple signing key.');
  return crypto.createPublicKey({ key: jwk, format: 'jwk' });
}

async function verifyAppleIdentityToken (identityToken, rawNonce) {
  const decodedHeader = jsonwebtoken.decode(identityToken, { complete: true });
  const kid = decodedHeader?.header?.kid;
  if (!kid) throw new Error('Malformed Apple identity token.');

  const publicKey = await getApplePublicKey(kid);
  const payload = jsonwebtoken.verify(identityToken, publicKey, {
    algorithms: ['RS256'],
    issuer: 'https://appleid.apple.com',
    audience: ALLOWED_AUDIENCES
  });

  if (rawNonce) {
    const expected = crypto.createHash('sha256').update(String(rawNonce)).digest('hex');
    const actual = String(payload.nonce || '');
    const a = Buffer.from(expected);
    const b = Buffer.from(actual);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error('Apple sign-in nonce mismatch.');
    }
  }

  return payload;
}

const appleLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many sign-in attempts. Try again later.' }
});

router.post('/', appleLimiter, async (req, res) => {
  const identityToken = typeof req.body?.identityToken === 'string' ? req.body.identityToken.trim() : '';
  const nonce = typeof req.body?.nonce === 'string' ? req.body.nonce : undefined;
  const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim().slice(0, 120) : '';

  if (!identityToken) {
    return res.status(400).json({ error: 'Missing Apple identity token.' });
  }

  let payload;
  try {
    payload = await verifyAppleIdentityToken(identityToken, nonce);
  } catch (err) {
    console.error('/auth/apple: token verification failed:', err.message);
    return res.status(401).json({ error: 'Could not verify Sign in with Apple. Please try again.' });
  }

  const appleId = String(payload.sub || '');
  if (!appleId) {
    return res.status(401).json({ error: 'Apple token did not include a user identifier.' });
  }

  const rawEmail = typeof payload.email === 'string' ? normalizeEmail(payload.email) : '';
  const emailVerified = payload.email_verified === true || payload.email_verified === 'true';

  try {
    let user = await users.findOne({ appleId });

    if (user) {
      const updates = { lastAppleLoginAt: new Date() };
      if (rawEmail && !user.email) {
        updates.email = rawEmail;
        updates.emailKey = emailKey(rawEmail);
      }
      if (fullName && (!user.name || user.name === user.email)) {
        updates.name = fullName;
      }
      await users.updateOne({ _id: user._id }, { $set: updates });
      user = { ...user, ...updates };
    } else if (rawEmail && emailVerified) {
      // Link to an existing account with the same verified email instead of
      // creating a duplicate account (same policy as Google OAuth).
      const key = emailKey(rawEmail);
      const existing = await users.findOne({ $or: [{ emailKey: key }, { email: rawEmail }] });
      if (existing) {
        const updates = { appleId, verifiedEmail: true, lastAppleLoginAt: new Date() };
        if (!existing.emailKey) updates.emailKey = key;
        await users.updateOne(
          { _id: existing._id },
          { $set: updates, $unset: { verifyTokenHash: '', verifyTokenExpires: '' } }
        );
        user = { ...existing, ...updates };
      }
    }

    if (!user) {
      const fallbackEmail = rawEmail || `${appleId}@privaterelay.appleid.com`;
      const displayName = fullName || rawEmail.split('@')[0] || 'Certamen Player';
      const doc = {
        appleId,
        username: fallbackEmail,
        usernameSet: false,
        // Left out, not null, without an email: emailKey is a unique index.
        ...(rawEmail && { email: rawEmail, emailKey: emailKey(rawEmail) }),
        name: displayName,
        verifiedEmail: true,
        admin: false,
        createdAt: new Date(),
        lastAppleLoginAt: new Date()
      };
      const result = await users.insertOne(doc);
      user = { _id: result.insertedId, ...doc };
    }

    if (isLockedOut(user)) {
      return res.status(403).json({ error: BANNED_MESSAGE });
    }

    const username = user.username || user.email;
    await reactivateAccount(user);
    req.session.username = username;
    req.session.token = generateToken(username);
    req.session.expires = Date.now() + COOKIE_MAX_AGE;

    console.log(`/auth/apple: LOGIN: User ${username} (${user.name}) successfully logged in.`);
    res.json({
      ok: true,
      username,
      needsUsername: user.usernameSet !== true
    });
  } catch (err) {
    console.error('/auth/apple: database error:', err);
    res.status(500).json({ error: 'Something went wrong signing in with Apple.' });
  }
});

export default router;
