import { moduleGraph, pagesMiddleware, renderPage } from '../server/pages.js';

import { assert } from 'chai';
import fs from 'fs';
import mocha from 'mocha';
import path from 'path';

function request (url) {
  const headers = {};
  const req = { url, get path () { return this.url.split('?')[0]; } };
  const res = {
    locals: {},
    getHeader: name => headers[name],
    setHeader: (name, value) => { headers[name] = value; },
    type () { return this; },
    send (body) { this.body = body; },
    sendFile () { this.passedOn = true; }
  };
  pagesMiddleware(req, res, () => {});
  return { req, res, headers };
}

mocha.describe('page serving', () => {
  const html = '<html lang="en"><head><link rel="stylesheet" href="/bootstrap/light.css"></head>' +
    '<body><a href="/db">Database</a><script type="module" src="/readers.js"></script>' +
    '<script src="https://cdn.example/x.js"></script></body></html>';
  const base = renderPage(html).match(/data-assets="([^"]+)"/)[1];

  mocha.it('versions the site\'s own scripts and styles, and nothing else', () => {
    const page = renderPage(html);
    assert.match(base, /^\/v-[0-9a-f]{10}$/);
    assert.include(page, `href="${base}/bootstrap/light.css"`);
    assert.include(page, `src="${base}/readers.js"`);
    assert.include(page, 'href="/db"');
    assert.include(page, 'src="https://cdn.example/x.js"');
  });

  mocha.it('preloads every module a page imports, and the set list when it is needed', () => {
    const page = renderPage(html);
    assert.include(page, `<link rel="modulepreload" href="${base}/api/index.js">`);
    assert.include(page, 'href="/api/set-list" as="fetch"');
    assert.notInclude(renderPage('<html><head></head></html>'), 'set-list');
  });

  mocha.it('finds only modules that exist', () => {
    const scripts = fs.readdirSync('client', { recursive: true })
      .filter(file => file.endsWith('.html'))
      .flatMap(file => [...fs.readFileSync(path.join('client', file), 'utf8').matchAll(/type="module"[^>]*src="(\/[^"]+\.js)"/g)].map(m => m[1]));
    for (const url of moduleGraph(scripts)) {
      if (!url.startsWith('/react')) assert.isTrue(fs.existsSync(path.join('client', url)), url);
    }
  });

  mocha.it('lets browsers keep the current version, but not an old one', () => {
    const current = request(`${base}/script.js`);
    assert.equal(current.req.url, '/script.js');
    assert.include(current.res.locals.assetCache, 'immutable');

    const old = request('/v-0000000000/script.js');
    assert.equal(old.req.url, '/script.js');
    assert.equal(old.res.locals.assetCache, 'no-cache');
  });

  mocha.it('only accepts asset files under the versioned path', () => {
    assert.equal(request(`${base}/admin`).req.url, `${base}/admin`);
    assert.equal(request(`${base}/api/set-list`).req.url, `${base}/api/set-list`);
  });

  mocha.it('renders pages from the client folder and passes other files on', () => {
    const page = request('/about');
    page.res.sendFile('about.html', { root: './client' });
    assert.include(page.res.body, 'data-assets=');
    assert.equal(page.headers['Cache-Control'], 'private, no-cache');

    const outside = request('/x');
    outside.res.sendFile('../package.html', { root: './client' });
    assert.isTrue(outside.res.passedOn);
  });
});

mocha.describe('page heads', () => {
  const pages = fs.readdirSync('client', { recursive: true }).filter(file => file.endsWith('.html'));

  // A stylesheet added with createElement doesn't hold back painting, so the
  // page flashes unstyled before it arrives.
  mocha.it('every page loads its theme before painting', () => {
    for (const file of pages) {
      const html = fs.readFileSync(path.join('client', file), 'utf8');
      assert.notInclude(html, "createElement('link')", file);
    }
  });
});
