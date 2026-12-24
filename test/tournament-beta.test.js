import { createBetaGate } from '../server/tournament/beta-gate.js';
import { createTournamentConnectionHandler } from '../server/tournament/connection.js';

import { assert } from 'chai';
import { EventEmitter } from 'events';
import mocha from 'mocha';

const people = { boss: { admin: true, organizer: true }, organizer: { admin: false, organizer: true }, player: { admin: false, organizer: false } };
const options = { getAccess: async name => people[name], getUsername: session => session?.username ?? null };
const gate = createBetaGate({ ...options, isPublic: false });

async function visit (part, username, path = '/', method = 'GET') {
  const seen = {};
  const res = {
    setHeader () {},
    redirect: to => { seen.redirect = to; },
    sendStatus: status => { seen.status = status; },
    status (status) { seen.status = status; return this; },
    json () {}
  };
  await gate[part]({ session: { username }, path, method }, res, () => { seen.allowed = true; });
  return seen;
}

mocha.describe('tournaments beta', () => {
  mocha.it('lets admins through', async () => {
    assert.isTrue((await visit('pages', 'boss')).allowed);
    assert.isTrue((await visit('api', 'boss')).allowed);
  });

  mocha.it('turns away players, organizers and signed-out visitors', async () => {
    for (const name of ['player', 'organizer', undefined]) {
      assert.deepEqual(await visit('pages', name), { redirect: '/' });
      assert.deepEqual(await visit('pages', name, '/play.js'), { status: 404 });
      assert.deepEqual(await visit('api', name), { status: 404 });
      assert.deepEqual(await visit('api', name, '/', 'POST'), { status: 404 });
    }
  });

  mocha.it('still takes Google Forms sign-ups, which carry their own key', async () => {
    const path = `/${'a'.repeat(24)}/import/form-response`;
    assert.isTrue((await visit('api', undefined, path, 'POST')).allowed);
    assert.deepEqual(await visit('api', undefined, path), { status: 404 });
  });

  mocha.it('opens to everyone once it is public', async () => {
    assert.isTrue(await createBetaGate({ ...options, isPublic: true }).mayUse('player'));
  });

  mocha.it('refuses live connections, team rooms included', async () => {
    let entered = 0;
    const connect = async username => {
      const ws = new EventEmitter();
      Object.assign(ws, { readyState: 1, sent: [], send: m => ws.sent.push(JSON.parse(m)), close: () => { ws.closed = true; } });
      await createTournamentConnectionHandler({ store: {}, registry: {}, getUsername: () => username, mayUse: gate.mayUse, roomHandler: async () => { entered++; } })(
        ws, { headers: {} }, new URL('http://localhost/tournament-ws?matchId=1'));
      return ws;
    };
    const refused = await connect('organizer');
    assert.isTrue(refused.closed);
    assert.isTrue(refused.sent[0].fatal);
    assert.equal(entered, 0);
    await connect('boss');
    assert.equal(entered, 1);
  });
});
