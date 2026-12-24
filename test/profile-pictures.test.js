import './support/use-fake-database.js';
import { accountInfo } from './support/fake-database.js';
import { MAX_PICTURE_BYTES, PICTURE_SIZE, pictureType, processPicture } from '../server/profile-pictures/image.js';
import { bucketStore, folderStore, newPictureName, PICTURE_NAME } from '../server/profile-pictures/store.js';

import { CRC32C, Storage } from '@google-cloud/storage';
import { assert } from 'chai';
import express from 'express';
import fs from 'fs';
import { createServer } from 'http';
import mocha from 'mocha';
import { ObjectId } from 'mongodb';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

const { after, afterEach, before, beforeEach, describe, it } = mocha;

// Kept from the start: accounts.test.js deletes the global one when it is done.
const { fetch } = globalThis;

const blank = (width, height, background = '#c33') => sharp({ create: { width, height, channels: 3, background } });
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

async function rejection (promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected this to be rejected');
}

/** A store that fails to delete until `broken` is cleared. */
function unreliable (store) {
  const failing = { ...store, broken: true };
  for (const method of ['remove', 'removeAll']) {
    failing[method] = async arg => {
      if (failing.broken) throw new Error('storage is down');
      return await store[method](arg);
    };
  }
  return failing;
}

describe('profile pictures: checking the file', () => {
  it('turns JPEG, PNG and WebP into a square WebP', async () => {
    for (const type of ['jpeg', 'png', 'webp']) {
      const file = await blank(600, 300)[type]().toBuffer();
      assert.equal(pictureType(file), type);
      const { format, width, height } = await sharp(await processPicture(file)).metadata();
      assert.deepEqual({ format, width, height }, { format: 'webp', width: PICTURE_SIZE, height: PICTURE_SIZE });
    }
  });

  it('drops all metadata, after applying the camera orientation', async () => {
    // Left half red, right half blue, tagged "rotate a quarter turn clockwise".
    const file = await blank(400, 400, '#f00')
      .composite([{ input: await blank(200, 400, '#00f').png().toBuffer(), left: 200, top: 0 }])
      .withExif({ IFD0: { Make: 'SecretCam' }, IFD3: { GPSLatitude: '33/1 57/1 0/1' } })
      .withMetadata({ orientation: 6 })
      .jpeg().toBuffer();
    assert.isDefined((await sharp(file).metadata()).exif);

    const output = await processPicture(file);
    const { exif, icc, xmp, iptc, orientation } = await sharp(output).metadata();
    assert.deepEqual([exif, icc, xmp, iptc, orientation], [undefined, undefined, undefined, undefined, undefined]);
    assert.notInclude(output.toString('latin1'), 'SecretCam');

    const { data, info } = await sharp(output).raw().toBuffer({ resolveWithObject: true });
    const pixel = (x, y) => data.subarray((y * info.width + x) * info.channels);
    assert.isAbove(pixel(128, 40)[0], 200, 'the red half is on top once turned');
    assert.isAbove(pixel(128, 216)[2], 200, 'the blue half is at the bottom');
  });

  it('refuses other files, whatever they are called', async () => {
    const files = [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'),
      Buffer.from('<html><script>alert(1)</script></html>'),
      await blank(50, 50).gif().toBuffer(),
      await blank(50, 50).tiff().toBuffer(),
      Buffer.alloc(0)
    ];
    for (const file of files) assert.match((await rejection(processPicture(file))).message, /JPEG, PNG or WebP/);
  });

  it('refuses damaged files and files that only start like a picture', async () => {
    const jpeg = await blank(600, 600).jpeg().toBuffer();
    const fakePng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('<script>alert(1)</script>')]);
    for (const file of [jpeg.subarray(0, jpeg.length / 2), fakePng]) {
      assert.match((await rejection(processPicture(file))).message, /could not be read/);
    }
  });

  it('refuses a small file that would unpack to a huge picture, then keeps working', async () => {
    const bomb = await blank(6000, 6000).png().toBuffer();
    assert.isBelow(bomb.length, MAX_PICTURE_BYTES);
    assert.match((await rejection(processPicture(bomb))).message, /too many pixels/);
    assert.equal(pictureType(await processPicture(await blank(80, 80).png().toBuffer())), 'webp');
  });
});

describe('profile pictures: storage', () => {
  it('names are unguessable and hold nothing but the user id', () => {
    const id = new ObjectId();
    assert.match(newPictureName(id), PICTURE_NAME);
    assert.notEqual(newPictureName(id), newPictureName(id));
    for (const name of ['../../.env', `${id}/../x.webp`, `${id}/a.webp`]) assert.notMatch(name, PICTURE_NAME);
  });

  // The real Cloud Storage client against a local stand-in for its API.
  it('saves, reads and deletes through the Cloud Storage client', async () => {
    const objects = new Map();
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://x');
      const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const name = decodeURIComponent(url.pathname.split('/o/')[1] ?? '');
      if (req.method === 'POST') {
        const body = Buffer.concat(chunks).toString('latin1');
        const uploaded = url.searchParams.get('name') ?? JSON.parse(body.match(/\{.*?\}/s)[0]).name;
        objects.set(uploaded, body);
        const crc32c = new CRC32C();
        crc32c.update(Buffer.from('picture bytes'));
        return json(200, { name: uploaded, crc32c: crc32c.toString() }); // the client checks this
      }
      if (!name) {
        const prefix = url.searchParams.get('prefix');
        return json(200, { items: [...objects.keys()].filter(key => key.startsWith(prefix)).map(key => ({ name: key })) });
      }
      if (!objects.has(name)) return json(404, { error: { code: 404, message: 'No such object' } });
      if (req.method === 'DELETE') {
        objects.delete(name);
        return res.writeHead(204).end();
      }
      res.writeHead(200, { 'Content-Type': 'image/webp' }).end('stored bytes');
    });
    try {
      const storage = new Storage({ apiEndpoint: await listen(server), projectId: 'test', retryOptions: { autoRetry: false } });
      const store = bucketStore(storage.bucket('pictures'));
      const [mine, other] = [new ObjectId(), new ObjectId()];
      const names = [newPictureName(mine), newPictureName(mine), newPictureName(other)];
      for (const name of names) await store.save(name, Buffer.from('picture bytes'));
      assert.sameMembers([...objects.keys()], names);
      assert.include(objects.get(names[0]), 'picture bytes');
      assert.include(objects.get(names[0]), 'image/webp');

      assert.equal(String(await store.read(names[0])), 'stored bytes');
      assert.isNull(await store.read(newPictureName(mine)));
      await store.remove(newPictureName(mine)); // already gone: not an error

      await store.removeAll(mine);
      assert.deepEqual([...objects.keys()], [names[2]]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe('profile pictures: accounts', () => {
  const users = accountInfo.collection('users');
  const picture = Buffer.from('webp');
  let folder, store, pictures, deletion, player;
  const stored = () => fs.readdirSync(folder, { recursive: true }).map(String).filter(name => name.endsWith('.webp')).sort();
  const row = () => users.docs.find(doc => doc._id === player._id);

  before(async () => {
    pictures = await import('../database/account-info/profile-picture.js');
    deletion = await import('../database/account-info/account-deletion.js');
  });

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pictures-'));
    store = folderStore(folder);
    player = { _id: new ObjectId(), username: 'marcus', usernameSet: true };
    users.docs = [player];
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  it('replacing a picture deletes the old one', async () => {
    const first = await pictures.setProfilePicture('marcus', picture, store);
    const second = await pictures.setProfilePicture('marcus', picture, store);
    assert.notEqual(first, second);
    assert.equal(row().picture, second);
    assert.deepEqual(stored(), [second]);
  });

  it('stores nothing for an account that does not exist', async () => {
    assert.isNull(await pictures.setProfilePicture('nobody', picture, store));
    assert.deepEqual(stored(), []);
  });

  it('removing a picture deletes every file, including leftovers', async () => {
    await store.save(newPictureName(player._id), picture); // left by a failed replacement
    await pictures.setProfilePicture('marcus', picture, store);
    assert.isTrue(await pictures.removeProfilePicture(player._id, store));
    assert.deepEqual(stored(), []);
    assert.notProperty(row(), 'picture');
  });

  it('a removal that fails can be tried again', async () => {
    const name = await pictures.setProfilePicture('marcus', picture, store);
    const failing = unreliable(store);
    await rejection(pictures.removeProfilePicture(player._id, failing));
    assert.equal(row().picture, name);
    failing.broken = false;
    assert.isTrue(await pictures.removeProfilePicture(player._id, failing));
    assert.deepEqual(stored(), []);
  });

  describe('deleting the account', () => {
    const expired = () => Object.assign(player, { deactivatedAt: new Date(0), deleteAfter: new Date(1) });
    const { error } = console;
    afterEach(() => { console.error = error; });

    it('keeps the picture through the grace period', async () => {
      const name = await pictures.setProfilePicture('marcus', picture, store);
      await deletion.deactivateAccount('marcus');
      assert.equal(await deletion.purgeExpiredAccounts(store), 0);
      assert.deepEqual(stored(), [name]);
    });

    it('deletes the picture with the account, and nobody else\'s', async () => {
      const other = { _id: new ObjectId(), username: 'livia' };
      users.docs.push(other);
      await pictures.setProfilePicture('marcus', picture, store);
      const kept = await pictures.setProfilePicture('livia', picture, store);
      expired();
      assert.equal(await deletion.purgeExpiredAccounts(store), 1);
      assert.deepEqual(users.docs.map(doc => doc.username), ['livia']);
      assert.deepEqual(stored(), [kept]);
    });

    it('keeps the account for the next sweep when the picture can\'t be deleted', async () => {
      console.error = () => {};
      await pictures.setProfilePicture('marcus', picture, store);
      expired();
      const failing = unreliable(store);
      assert.equal(await deletion.purgeExpiredAccounts(failing), 0);
      assert.equal(await deletion.purgeExpiredAccounts(null), 0);
      assert.isDefined(row());
      failing.broken = false;
      assert.equal(await deletion.purgeExpiredAccounts(failing), 1);
      assert.deepEqual(stored(), []);
    });

    it('still deletes accounts without a picture when pictures are switched off', async () => {
      expired();
      assert.equal(await deletion.purgeExpiredAccounts(null), 1);
    });
  });
});

describe('profile pictures: requests', () => {
  const users = accountInfo.collection('users');
  let server, site, session, player, auth;

  before(async () => {
    process.env.GOOGLE_CLIENT_ID ??= 'test';
    process.env.GOOGLE_CLIENT_SECRET ??= 'test';
    auth = await import('../server/authentication.js');
    const app = express();
    app.use(express.json(), (req, res, next) => { req.session = session; next(); });
    app.use('/auth/profile-picture', (await import('../routes/auth/profile-picture.js')).default);
    app.use('/auth/favorite-category', (await import('../routes/auth/favorite-category.js')).default);
    app.use('/profile-pictures', (await import('../routes/profile-pictures.js')).default);
    app.use('/admin/users', (await import('../routes/admin/users.js')).default);
    server = createServer(app);
    site = await listen(server);
  });
  after(() => { server.closeAllConnections(); server.close(); });

  beforeEach(() => {
    player = { _id: new ObjectId(), username: 'cornelia', usernameSet: true };
    users.docs = [player];
    session = { username: 'cornelia', token: auth.generateToken('cornelia') };
  });
  afterEach(async () => {
    const { pictureStore } = await import('../server/profile-pictures/store.js');
    await pictureStore.removeAll(player._id);
  });

  const upload = (data, field = 'picture') => {
    const body = new FormData();
    body.append(field, new Blob([data], { type: 'image/png' }), 'me.png');
    return fetch(`${site}/auth/profile-picture`, { method: 'POST', body });
  };

  it('uploads, serves and removes a picture', async () => {
    const { picture } = await (await upload(await blank(300, 300).png().toBuffer())).json();
    assert.equal(player.picture, picture);
    const served = await fetch(`${site}/profile-pictures/${picture}`);
    assert.equal(served.headers.get('content-type'), 'image/webp');
    assert.equal(pictureType(Buffer.from(await served.arrayBuffer())), 'webp');

    assert.equal((await fetch(`${site}/auth/profile-picture`, { method: 'DELETE' })).status, 200);
    assert.notProperty(player, 'picture');
    assert.equal((await fetch(`${site}/profile-pictures/${picture}`)).status, 404);
  });

  it('refuses signed-out, oversized, missing and fake uploads', async () => {
    assert.equal((await upload(Buffer.alloc(MAX_PICTURE_BYTES + 1))).status, 413);
    assert.equal((await upload('x', 'other')).status, 400);
    assert.equal((await upload('<script>alert(1)</script>')).status, 400);
    session = {};
    assert.equal((await upload(await blank(9, 9).png().toBuffer())).status, 401);
    session = { username: 'cornelia', token: 'forged' };
    assert.equal((await fetch(`${site}/auth/profile-picture`, { method: 'DELETE' })).status, 401);
    assert.notProperty(player, 'picture');
  });

  it('lets an admin clear a picture', async () => {
    const { log } = console;
    console.log = () => {};
    try {
      await upload(await blank(30, 30).png().toBuffer());
      assert.isDefined(player.picture);
      assert.equal((await fetch(`${site}/admin/users/${player._id}/picture`, { method: 'DELETE' })).status, 200);
      assert.notProperty(player, 'picture');
      assert.equal((await fetch(`${site}/admin/users/${new ObjectId()}/picture`, { method: 'DELETE' })).status, 404);
      assert.equal((await fetch(`${site}/admin/users/nonsense/picture`, { method: 'DELETE' })).status, 404);
    } finally {
      console.log = log;
    }
  });

  it('accepts only the site\'s categories as a favorite', async () => {
    const choose = async category => (await fetch(`${site}/auth/favorite-category`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category })
    })).status;
    assert.equal(await choose('Mythology'), 200);
    assert.equal(player.favoriteCategory, 'Mythology');
    for (const bad of ['Biology', { $ne: 1 }, ['Mythology'], null, undefined]) assert.equal(await choose(bad), 400);
    assert.equal(player.favoriteCategory, 'Mythology');
    assert.equal(await choose(''), 200);
    assert.notProperty(player, 'favoriteCategory');
  });
});
