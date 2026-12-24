import { initSegmented } from '../utilities/motion.js';
import { loadPlayers } from './players.js';
import { loadReports } from './reports.js';
import { loadSchools } from './schools.js';
import { loadUploads } from './uploads.js';

// Each tab loads the first time it is opened. The open tab is kept in the
// address, so /admin#reports links straight to it.
const LOADERS = { players: loadPlayers, reports: loadReports, uploads: loadUploads, schools: loadSchools };
const opened = new Set();

function show (tab) {
  for (const name of Object.keys(LOADERS)) {
    document.getElementById(`panel-${name}`).hidden = name !== tab;
  }
  if (!opened.has(tab)) {
    opened.add(tab);
    LOADERS[tab]();
  }
}

const tabs = initSegmented(document.getElementById('admin-tabs'), tab => {
  window.history.replaceState(null, '', tab === 'players' ? window.location.pathname : `#${tab}`);
  show(tab);
});

function openFromAddress () {
  const wanted = window.location.hash.slice(1);
  const tab = Object.hasOwn(LOADERS, wanted) ? wanted : 'players';
  tabs.setValue(tab, { silent: true });
  show(tab);
}

window.addEventListener('hashchange', openFromAddress);
openFromAddress();
