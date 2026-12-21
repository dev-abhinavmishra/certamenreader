// Websocket connections to a team room: /tournament-ws?tournamentId=…&matchId=….
// connection.js has already checked the session cookie and the Origin and
// passes the verified username. Dependencies are injected (see ./index.js for
// the real ones) so this can be tested without MongoDB.

import { RoomError, RoomSession } from './room-session.js';
import { roomOpensAt } from './room-logic.js';
import { staffRole } from './shape.js';
import { isVoiceAvailable, VOICE_UNAVAILABLE_MESSAGE } from './voice.js';

const OPEN = 1;
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const MESSAGES_PER_SECOND = 20;

/** How staff appear in a room. Email addresses are never shown. */
export function staffDisplayName (username) {
  return typeof username === 'string' && username && !username.includes('@') ? username : 'Staff';
}

/**
 * @param {object} deps
 * @param {object} deps.store - { getTournament, getMatch, getMatchRoster, updateMatch, loadRoundQuestions, linkRosterAccount }
 * @param {object} deps.registry - { get, getOrCreate, remove } keyed by match id string
 * @param {(username: string) => Promise<{ admin: boolean, organizer: boolean }>} deps.getAccess - tournamentAccess()
 * @param {(id: string) => unknown} [deps.parseId] - turns an id string into the stored id type
 * @param {object} [deps.clock]
 * @param {Function} [deps.grade]
 * @param {Function} [deps.log]
 * @param {object} [deps.roomOptions] - extra RoomSession options (tests)
 */
export function createRoomConnectionHandler ({ store, registry, getAccess = async () => ({ admin: false, organizer: false }), parseId = id => id, clock, grade, log = console.error, roomOptions = {} }) {
  const now = () => clock ? clock.now() : Date.now();

  /**
   * @param {object} ws
   * @param {object} req
   * @param {URL} url
   * @param {string} username - verified from the session cookie
   */
  return async function handleRoomConnection (ws, req, url, username) {
    const fail = (error, extra = {}) => {
      if (ws.readyState === OPEN) ws.send(JSON.stringify({ type: 'error', error, fatal: true, ...extra }));
      try { ws.close(); } catch {}
    };

    try {
      const tournamentIdParam = url.searchParams.get('tournamentId');
      const matchIdParam = url.searchParams.get('matchId');
      if (!OBJECT_ID.test(tournamentIdParam ?? '') || !OBJECT_ID.test(matchIdParam ?? '')) {
        return fail('This room link is not valid.');
      }

      const tournament = await store.getTournament(parseId(tournamentIdParam));
      if (!tournament || tournament.status === 'draft' || tournament.format !== 'team') return fail('This room does not exist.');
      const match = await store.getMatch(parseId(matchIdParam));
      if (!match || String(match.tournamentId) !== String(tournament._id)) return fail('This room does not exist.');
      const round = (tournament.rounds ?? []).find(r => r.id === match.roundId);
      if (!round) return fail('This room does not exist.');
      if (tournament.status !== 'open' && match.status !== 'finished') return fail('This tournament is not open.');
      if ((tournament.mode === 'voice' || tournament.answerMode === 'voice') && !isVoiceAvailable()) {
        return fail(VOICE_UNAVAILABLE_MESSAGE);
      }

      // Admins, and the organizer while they hold the tournament organizer role.
      const staff = Boolean(staffRole(tournament, username, await getAccess(username)));
      try {
        await store.linkRosterAccount(username, tournament._id);
      } catch (err) {
        log('[TOURNAMENT] could not link a roster account:', err?.code ?? '', err?.message ?? err);
      }

      const key = String(match._id);
      if (!registry.get(key)) {
        // Nobody else is here yet: only people in the match may open the room.
        if (!staff) {
          const roster = await store.getMatchRoster(match);
          const member = (roster ?? []).some(team => (team.members ?? []).some(m => m.username && m.username === username));
          if (!member) return fail('You are not in this match.');
        }
        if (match.status === 'scheduled') {
          const opensAt = roomOpensAt(round);
          if (!Number.isFinite(opensAt)) return fail('This round has no start time yet.');
          if (now() < opensAt) {
            const at = new Date(opensAt).toISOString();
            return fail(`This room opens at ${at}.`, { opensAt: at });
          }
        }
      }

      const room = await registry.getOrCreate(key, async () => {
        const created = new RoomSession({
          match,
          tournament,
          store,
          clock,
          grade,
          log,
          ...roomOptions,
          onEnd: r => registry.remove(r)
        });
        await created.load();
        return created;
      });
      if (!room || room.destroyed) return fail('This room is not available. Reload the page to try again.');

      if (ws.readyState !== OPEN) {
        if (room.clients.size === 0 && (room.phase === 'lobby' || room.phase === 'finished')) room.destroy();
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
        room.handleMessage(ws, message);
      });
      ws.on('close', () => room.leave(ws));
      const joined = await room.join(ws, { username, staff, name: staff ? staffDisplayName(username) : null });
      if (!joined && room.clients.size === 0 && (room.phase === 'lobby' || room.phase === 'finished')) room.destroy();
    } catch (err) {
      if (err instanceof RoomError) return fail(err.message);
      log('[TOURNAMENT] room connection failed:', err?.code ?? '', err?.message ?? err);
      fail('Something went wrong. Reload the page to try again.');
    }
  };
}
