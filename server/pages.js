// Fast page loads.
//
// Every page is a full HTML load, so what matters is how much the browser must
// re-fetch each time. Two things happen here:
//
//  - Scripts and stylesheets are linked under a versioned prefix
//    (/v-1a2b3c4d5e/script.js). The version changes whenever a client file
//    does, so browsers can keep the files forever and still get a new build on
//    the first page load after a deploy. Module imports and CSS urls are
//    relative, so they stay under the same prefix by themselves.
//  - Each page lists every module it will end up importing, so the browser
//    fetches them together instead of discovering them one import at a time.
//  - Loading placeholders are drawn into the page itself, so a slow connection
//    shows the shape of the page instead of a blank one until the scripts run.
//
// The HTML files themselves keep plain links (/script.js), which also work.

import { skeletonMarkup } from '../client/utilities/motion.js';

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const CLIENT_DIR = path.resolve('./client');
const PRODUCTION = process.env.NODE_ENV === 'production';
const VERSIONED = /^\/v-([0-9a-f]{10})(\/.+\.(?:js|jsx|css|map))$/;
const SET_LIST_MODULE = '/api/index.js';

function assetFiles (dir = CLIENT_DIR) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return assetFiles(full);
    return /\.(js|jsx|css)$/.test(entry.name) ? [full] : [];
  });
}

function computeVersion () {
  const hash = crypto.createHash('sha256');
  for (const file of assetFiles().sort()) {
    hash.update(path.relative(CLIENT_DIR, file));
    // File times are enough while developing, and quick enough to check on
    // every page; a deployed copy hashes the contents, once.
    hash.update(PRODUCTION ? fs.readFileSync(file) : String(fs.statSync(file).mtimeMs));
  }
  return hash.digest('hex').slice(0, 10);
}

let version = computeVersion();
const pages = new Map();
const imports = new Map();

function refreshVersion () {
  if (PRODUCTION) return;
  const current = computeVersion();
  if (current === version) return;
  version = current;
  pages.clear();
  imports.clear();
}

/** Site paths of the modules that `url` imports directly. */
function importsOf (url) {
  if (!imports.has(url)) {
    let source = '';
    try {
      source = fs.readFileSync(path.join(CLIENT_DIR, url), 'utf8');
    } catch { /* not one of ours (React, for one) */ }
    const found = [...source.matchAll(/^\s*(?:import|export)\b[^'";]*?(?:from\s*)?['"](\.{1,2}\/[^'"]+)['"]/gm)]
      .map(match => path.posix.join(path.posix.dirname(url), match[1]));
    imports.set(url, found);
  }
  return imports.get(url);
}

export function moduleGraph (entries) {
  const seen = new Set();
  const visit = url => {
    if (seen.has(url)) return;
    seen.add(url);
    importsOf(url).forEach(visit);
  };
  entries.forEach(visit);
  return [...seen];
}

// The navbar scripts hold back the first paint so the bar is complete when it
// appears. On a slow connection that left the whole screen blank, so after a
// moment the page shows without them.
export const PAINT_SCRIPT = "setTimeout(function(){document.querySelectorAll('script[blocking]').forEach(function(s){s.removeAttribute('blocking')})},250);";

// <div data-skeleton="rows 8"></div>: any empty element, filled in place.
const SKELETON = /(<([a-z]+)\b[^>]*\bdata-skeleton="([a-z-]+) (\d+)"[^>]*>)\s*(?=<\/\2>)/g;

export function renderPage (html) {
  html = html.replace(SKELETON, (_, open, tag, variant, count) => open + skeletonMarkup(variant, Number(count)));
  const base = `/v-${version}`;
  const entries = [...html.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="(\/[^"]+\.js)"/g)].map(match => match[1]);
  const modules = moduleGraph(entries);
  const hints = modules.map(url => `<link rel="modulepreload" href="${base}${url}">`);
  // api/index.js waits for the set list before anything that imports it runs.
  if (modules.includes(SET_LIST_MODULE)) {
    hints.push('<link rel="preload" href="/api/set-list" as="fetch" crossorigin="anonymous">');
  }
  return html
    .replace(/(<(?:script|link)\b[^>]*\b(?:src|href)=")(\/[^/"][^"]*\.(?:js|jsx|css)")/g, `$1${base}$2`)
    .replace(/<html\b/, `<html data-assets="${base}"`)
    .replace(/(?=[ \t]*<script\b[^>]*\bblocking="render")/, `    <script>${PAINT_SCRIPT}</script>\n`)
    .replace('</head>', `    ${hints.join('\n    ')}\n</head>`);
}

/**
 * Serves versioned asset links, and passes every HTML page sent with
 * res.sendFile() through renderPage().
 */
export function pagesMiddleware (req, res, next) {
  const asset = VERSIONED.exec(req.path);
  if (asset) {
    // An older version can still be asked for by a page opened before a
    // deploy. It gets today's file, which must not be kept under that name.
    res.locals.assetCache = asset[1] === version ? 'public, max-age=31536000, immutable' : 'no-cache';
    req.url = asset[2];
    return next();
  }

  const sendFile = res.sendFile;
  res.sendFile = function (file, options, ...rest) {
    const full = path.resolve(options?.root ?? '.', `./${file}`);
    if (!full.endsWith('.html') || !full.startsWith(CLIENT_DIR + path.sep)) {
      return sendFile.call(this, file, options, ...rest);
    }
    refreshVersion();
    if (!PRODUCTION || !pages.has(full)) {
      let html;
      try {
        html = fs.readFileSync(full, 'utf8');
      } catch {
        return sendFile.call(this, file, options, ...rest);
      }
      pages.set(full, renderPage(html));
    }
    if (!res.getHeader('Cache-Control')) res.setHeader('Cache-Control', 'private, no-cache');
    // Fetch a page when its link is hovered or pressed, before the click.
    res.setHeader('Speculation-Rules', '"/speculation-rules.json"');
    return res.type('html').send(pages.get(full));
  };
  next();
}

// Pages safe to fetch early: plain documents, the same for every visit. The
// home page is left out because it differs once someone signs in or out.
export const SPECULATION_RULES = {
  prefetch: [{
    where: {
      href_matches: ['/singleplayer/*', '/multiplayer', '/multiplayer/team', '/tournaments', '/tournaments/*', '/db', '/db/*',
        '/source-check', '/leaderboards', '/about', '/about/*', '/docs/*', '/settings', '/upload', '/admin', '/user/stats/*', '/user/profile/*']
    },
    eagerness: 'moderate'
  }]
};
