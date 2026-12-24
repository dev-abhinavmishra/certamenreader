// Open websockets by signed-in username. A session is only checked when a
// socket connects, so a banned player who is already in a room has to be
// disconnected from here.
import { BANNED_MESSAGE } from '../lib/player-bans.js';

const socketsByUsername = new Map();

/** @param {import('ws').WebSocket} ws */
export function trackSocket (username, ws) {
  if (!username) return;
  if (!socketsByUsername.has(username)) socketsByUsername.set(username, new Set());
  const open = socketsByUsername.get(username);
  open.add(ws);
  ws.on('close', () => {
    open.delete(ws);
    if (open.size === 0 && socketsByUsername.get(username) === open) socketsByUsername.delete(username);
  });
}

/** Closes every socket a player has open. @returns how many were closed. */
export function disconnectPlayer (username) {
  const open = [...(socketsByUsername.get(username) ?? [])];
  for (const ws of open) {
    try {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', error: BANNED_MESSAGE, fatal: true }));
      ws.close();
    } catch (err) {
      console.error('live sockets: could not close a socket', err);
    }
  }
  return open.length;
}

export const connectedUsernames = () => [...socketsByUsername.keys()];
