// Websocket connections to /tournament-ws. Identity comes from the session
// cookie only; the query string just says which round (individual format) or
// which match (team rooms, handed to `roomHandler`). Dependencies are
// injected (see ./index.js for the real ones) so this can be tested without
// MongoDB.

import { windowState } from './logic.js';
import { RoundSession } from './session.js';
import { sessionKey } from './registry.js';
import { isVoiceAvailable, VOICE_UNAVAILABLE_MESSAGE } from './voice.js';

const OPEN = 1;
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const ROUND_ID = /^[0-9a-f]{12}$/;
const MESSAGES_PER_SECOND = 20;

/**
 * @param {object} deps
 * @param {object} deps.store - { getTournament, getEntry, getAttempt, createAttempt, updateAttempt, loadRoundQuestions }
 * @param {object} deps.registry - a SessionRegistry
 * @param {(req) => string | null} deps.getUsername - the verified username of the upgrade request
 * @param {(id: string) => unknown} deps.parseId - turns a tournament id string into the stored id type
 * @param {object} [deps.clock]
 * @param {Function} [deps.grade]
 * @param {Function} [deps.log]
 * @param {Function} [deps.roomHandler] - (ws, req, url, username) for a `matchId` connection (team rooms)
 */
export function createTournamentConnectionHandler ({ store, registry, getUsername, mayUse = async () => true, parseId = id => id, clock, grade, log = console.error, roomHandler = null }) {
  const now = () => clock ? clock.now() : Date.now();

  return async function handleTournamentConnection (ws, req, url) {
    const fail = error => {
      if (ws.readyState === OPEN) ws.send(JSON.stringify({ type: 'error', error, fatal: true }));
      try { ws.close(); } catch {}
    };
    ws.on('error', () => { try { ws.close(); } catch {} });

    try {
      const username = getUsername(req);
      if (!username) return fail('Sign in to play this round.');

      // Only pages on this site may open a round for the signed-in user.
      const origin = req.headers?.origin;
      if (origin) {
        let host = null;
        try { host = new URL(origin).host; } catch {}
        if (host !== req.headers.host) return fail('This connection is not allowed.');
      }

      if (!(await mayUse(username))) return fail('This round does not exist.');

      // A team room (?matchId=…) has its own protocol.
      if (url.searchParams.has('matchId') && roomHandler) {
        return await roomHandler(ws, req, url, username);
      }

      const tournamentIdParam = url.searchParams.get('tournamentId');
      const roundId = url.searchParams.get('roundId');
      if (!OBJECT_ID.test(tournamentIdParam ?? '') || !ROUND_ID.test(roundId ?? '')) {
        return fail('This round link is not valid.');
      }
      const tournamentId = parseId(tournamentIdParam);

      const tournament = await store.getTournament(tournamentId);
      const round = tournament?.rounds?.find(r => r.id === roundId);
      if (!tournament || !round || tournament.status === 'draft') return fail('This round does not exist.');
      if (tournament.status !== 'open') return fail('This tournament is not open.');
      if ((tournament.mode === 'voice' || tournament.answerMode === 'voice') && !isVoiceAvailable()) {
        return fail(VOICE_UNAVAILABLE_MESSAGE);
      }
      const entry = await store.getEntry(tournament._id, username);
      if (!entry || entry.removed) return fail('You are not registered for this tournament.');

      const key = sessionKey(tournament._id, roundId, username);
      let ended = null;
      const makeSession = () => new RoundSession({
        key,
        tournament,
        round,
        username,
        store,
        clock,
        grade,
        log,
        onEnd: session => registry.remove(session)
      });

      const session = await registry.getOrCreate(key, async () => {
        const attempt = await store.getAttempt(tournament._id, roundId, username);
        if (!attempt) {
          const state = windowState(round, now());
          if (state === 'before') throw new ConnectionError('This round has not started yet.');
          if (state === 'closed') throw new ConnectionError('The window to begin this round has closed.');
          return makeSession();
        }
        if (attempt.status !== 'in-progress') {
          ended = attempt;
          return null;
        }
        const questions = await store.loadRoundQuestions(round);
        if (!questions?.length) throw new ConnectionError('This round has no questions.');
        const resumed = makeSession();
        await resumed.resume(attempt, questions);
        return resumed;
      });

      if (!session) {
        // Already finished or disqualified: say so and stop.
        const summary = makeSession();
        summary.attempt = ended;
        summary.phase = ended.status === 'disqualified' ? 'disqualified' : 'finished';
        summary.destroyed = true;
        summary.ws = ws;
        summary.send(summary.stateMessage());
        summary.send({ type: 'finished', score: ended.score ?? 0, status: ended.status });
        try { ws.close(); } catch {}
        return;
      }

      if (ws.readyState !== OPEN) {
        if (!session.ws && session.phase === 'ready') session.destroy();
        return;
      }

      let windowStart = 0;
      let count = 0;
      ws.on('message', data => {
        const t = Date.now();
        if (t - windowStart >= 1000) {
          windowStart = t;
          count = 0;
        }
        if (++count > MESSAGES_PER_SECOND) {
          try { ws.close(4008, 'too many messages'); } catch {}
          return;
        }
        let message;
        try {
          message = JSON.parse(data.toString());
        } catch {
          return;
        }
        session.handleMessage(ws, message);
      });
      ws.on('close', () => session.detach(ws));
      session.attach(ws);
    } catch (err) {
      if (err instanceof ConnectionError) return fail(err.message);
      log('[TOURNAMENT] connection failed:', err?.code ?? '', err?.message ?? err);
      fail('Something went wrong. Reload the page to try again.');
    }
  };
}

class ConnectionError extends Error {}
