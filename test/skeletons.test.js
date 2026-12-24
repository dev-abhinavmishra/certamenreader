import { renderPage } from '../server/pages.js';

import { assert } from 'chai';
import fs from 'fs';
import mocha from 'mocha';

const pages = fs.readdirSync('client', { recursive: true }).filter(file => file.endsWith('.html'));

mocha.describe('loading placeholders', () => {
  mocha.it('are drawn into the page before any script runs', () => {
    const page = renderPage('<html><head></head><body><div id="a" data-skeleton="rows 3"></div><p>Hi</p></body></html>');
    assert.equal(page.match(/m-skeleton-row"/g).length, 3);
    assert.include(page, '<p>Hi</p>');
  });

  mocha.it('fill every element that asks for one', () => {
    for (const file of pages) {
      const html = fs.readFileSync(`client/${file}`, 'utf8');
      const asked = html.match(/data-skeleton="/g)?.length ?? 0;
      const drawn = renderPage(html).match(/data-skeleton="[^"]+"[^>]*>\s*<[^>]*(m-skeleton|settings-grid|profile-page-head|aria-hidden)/g)?.length ?? 0;
      assert.equal(drawn, asked, file);
    }
  });
});
