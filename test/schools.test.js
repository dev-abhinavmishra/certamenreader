// School search route: filtering, ranking, limits and the admin paged search.
import './support/use-fake-database.js';
import { accountInfo } from './support/fake-database.js';

import { assert } from 'chai';
import express from 'express';
import mocha from 'mocha';

const { default: schoolsRouter } = await import('../routes/api/schools.js');
const { default: adminSchoolsRouter } = await import('../routes/admin/schools.js');

const schools = accountInfo.collection('schools');

function listen (app) {
  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function appWith (router, path) {
  const app = express();
  app.use(express.json());
  app.use(path, router);
  return app;
}

const SEED = [
  { name: 'Lincoln High School', state: 'NE' },
  { name: 'Lincoln High School', state: 'CA' },
  { name: 'Lincolnwood Academy', state: 'IL' },
  { name: 'Lincoln East High School', state: 'NE' },
  { name: 'Abraham Lincoln High School', state: 'CA' },
  { name: 'North Lincoln High School', state: 'TX' },
  { name: 'Washington High School', state: 'DC' },
  { name: 'Austin High School', state: 'TX' }
];

const labels = list => list.map(s => `${s.name} (${s.state})`);

mocha.describe('schools API', () => {
  let publicServer;
  let publicBase;
  let adminServer;
  let adminBase;

  mocha.before(async () => {
    ({ server: publicServer, base: publicBase } = await listen(appWith(schoolsRouter, '/api/schools')));
    ({ server: adminServer, base: adminBase } = await listen(appWith(adminSchoolsRouter, '/admin/api/schools')));
  });

  mocha.after(() => {
    publicServer.close();
    adminServer.close();
  });

  mocha.beforeEach(async () => {
    await schools.deleteMany({});
    await schools.insertMany(SEED.map(school => ({ ...school })));
  });

  mocha.it('searches names and ranks prefix matches before contains matches, then by state', async () => {
    const res = await fetch(`${publicBase}/api/schools?q=lincoln&limit=30`);
    assert.equal(res.status, 200);
    const { schools: list } = await res.json();
    assert.deepEqual(labels(list), [
      'Lincoln High School (CA)',
      'Lincolnwood Academy (IL)',
      'Lincoln East High School (NE)',
      'Lincoln High School (NE)',
      'Abraham Lincoln High School (CA)',
      'North Lincoln High School (TX)'
    ]);
  });

  mocha.it('caps the result count with limit', async () => {
    const res = await fetch(`${publicBase}/api/schools?q=lincoln&limit=2`);
    const { schools: list } = await res.json();
    assert.deepEqual(labels(list), [
      'Lincoln High School (CA)',
      'Lincolnwood Academy (IL)'
    ]);
  });

  mocha.it('keeps the plain call returning every school sorted by state then name', async () => {
    const res = await fetch(`${publicBase}/api/schools`);
    assert.equal(res.status, 200);
    const { schools: list } = await res.json();
    assert.deepEqual(labels(list), [
      'Abraham Lincoln High School (CA)',
      'Lincoln High School (CA)',
      'Washington High School (DC)',
      'Lincolnwood Academy (IL)',
      'Lincoln East High School (NE)',
      'Lincoln High School (NE)',
      'Austin High School (TX)',
      'North Lincoln High School (TX)'
    ]);
  });

  mocha.it('returns no matches for an unknown query and treats regex characters literally', async () => {
    const none = await (await fetch(`${publicBase}/api/schools?q=zzzz`)).json();
    assert.deepEqual(none.schools, []);
    const literal = await fetch(`${publicBase}/api/schools?q=${encodeURIComponent('(High')}`);
    assert.equal(literal.status, 200);
    assert.deepEqual((await literal.json()).schools, []);
  });

  mocha.it('handles a one-letter query with the normal limit', async () => {
    const res = await fetch(`${publicBase}/api/schools?q=l&limit=30`);
    assert.equal(res.status, 200);
    const { schools: list } = await res.json();
    assert.isAbove(list.length, 0);
    assert.isAtMost(list.length, 30);
    assert.isTrue(list.every(s => s.name.toLowerCase().includes('l')));
  });

  mocha.it('pages the admin list and keeps admin search by name or state', async () => {
    const first = await (await fetch(`${adminBase}/admin/api/schools?limit=2`)).json();
    assert.equal(first.schools.length, 2);
    assert.isTrue(first.hasMore);
    assert.deepEqual(labels(first.schools), [
      'Abraham Lincoln High School (CA)',
      'Lincoln High School (CA)'
    ]);

    const next = await (await fetch(`${adminBase}/admin/api/schools?limit=2&skip=2`)).json();
    assert.deepEqual(labels(next.schools), [
      'Washington High School (DC)',
      'Lincolnwood Academy (IL)'
    ]);

    const byState = await (await fetch(`${adminBase}/admin/api/schools?q=texas&limit=10`)).json();
    assert.deepEqual(labels(byState.schools), [
      'Austin High School (TX)',
      'North Lincoln High School (TX)'
    ]);
    assert.isFalse(byState.hasMore);

    const byStateCode = await (await fetch(`${adminBase}/admin/api/schools?q=ne&limit=10`)).json();
    assert.deepEqual(labels(byStateCode.schools), [
      'Lincoln East High School (NE)',
      'Lincoln High School (NE)'
    ]);
    assert.isFalse(byStateCode.hasMore);

    const plain = await (await fetch(`${adminBase}/admin/api/schools`)).json();
    assert.equal(plain.schools.length, SEED.length);
    assert.isFalse(plain.hasMore);
  });
});
