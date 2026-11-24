// Live team-match rooms, one per match, so websocket connections join the
// same room and REST endpoints (lineups, roster changes, deletes) can reach a
// room that is open right now. In memory: one server process. The room
// objects themselves are built by the room engine; each has matchId,
// tournamentId, roundId, destroyed, phase, kill(reason), liveSummary() and
// reloadLineups().

export class RoomRegistry {
  constructor () {
    this.rooms = new Map();
    this.pending = new Map();
  }

  /** The live room of a match, or null. */
  get (matchId) {
    return this.rooms.get(String(matchId)) ?? null;
  }

  /**
   * The live room for matchId, or the one `create` makes. Calls arriving
   * together share one creation. `create` may return null.
   */
  async getOrCreate (matchId, create) {
    const key = String(matchId);
    const live = this.rooms.get(key);
    if (live) return live;
    if (this.pending.has(key)) return await this.pending.get(key);
    const promise = (async () => {
      const room = await create();
      if (room && !room.destroyed) this.rooms.set(key, room);
      return room;
    })();
    this.pending.set(key, promise);
    try {
      return await promise;
    } finally {
      this.pending.delete(key);
    }
  }

  /** Forgets a room, if it is still the one registered for its match. */
  remove (room) {
    const key = String(room?.matchId);
    if (this.rooms.get(key) === room) this.rooms.delete(key);
  }

  /** Every live room of a tournament (optionally one round). */
  find ({ tournamentId, roundId } = {}) {
    const result = [];
    for (const room of this.rooms.values()) {
      if (String(room.tournamentId) !== String(tournamentId)) continue;
      if (roundId !== undefined && String(room.roundId) !== String(roundId)) continue;
      result.push(room);
    }
    return result;
  }

  /** Ends the matching rooms, telling everyone in them why. */
  killAll (filter, reason) {
    for (const room of this.find(filter)) room.kill(reason);
  }
}

export const roomRegistry = new RoomRegistry();
