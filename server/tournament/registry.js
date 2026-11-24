// Live round sessions, one per attempt, so the websocket handler can reattach a
// player and the REST endpoints (reset, reinstate, regrade) can reach a round
// that is being played right now. In memory: one server process.

export function sessionKey (tournamentId, roundId, username) {
  return `${String(tournamentId)}|${roundId}|${username}`;
}

export class SessionRegistry {
  constructor () {
    this.sessions = new Map();
    this.pending = new Map();
  }

  get (key) {
    return this.sessions.get(key) ?? null;
  }

  /**
   * The live session for key, or the one `create` makes. Two connections
   * arriving together share one creation. `create` may return null.
   */
  async getOrCreate (key, create) {
    const live = this.sessions.get(key);
    if (live) return live;
    if (this.pending.has(key)) return await this.pending.get(key);
    const promise = (async () => {
      const session = await create();
      if (session && !session.destroyed) this.sessions.set(key, session);
      return session;
    })();
    this.pending.set(key, promise);
    try {
      return await promise;
    } finally {
      this.pending.delete(key);
    }
  }

  /** Forgets a session, if it is still the one registered under its key. */
  remove (session) {
    if (this.sessions.get(session.key) === session) this.sessions.delete(session.key);
  }

  /** Every live session of a tournament (optionally one round, or one player). */
  find ({ tournamentId, roundId, username }) {
    const result = [];
    for (const session of this.sessions.values()) {
      if (String(session.tournamentId) !== String(tournamentId)) continue;
      if (roundId !== undefined && session.round.id !== roundId) continue;
      if (username !== undefined && session.username !== username) continue;
      result.push(session);
    }
    return result;
  }

  /** Ends the matching sessions, telling each player why. */
  killAll (filter, error) {
    for (const session of this.find(filter)) session.kill(error);
  }
}

export const registry = new SessionRegistry();
