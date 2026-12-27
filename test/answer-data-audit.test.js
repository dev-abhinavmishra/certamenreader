import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { expect } from 'chai';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import checkAnswer from '../lib/answer-checker.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const bank = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'data/nsb-sample-packets.json.gz'))));
const itemsById = new Map();
for (const set of bank.sets || []) {
  for (const packet of set.packets || []) {
    for (const tossup of packet.tossups || []) {
      itemsById.set(`${set.key}#${packet.number}:T${tossup.n}`, tossup);
    }
    for (const bonus of packet.bonuses || []) {
      itemsById.set(`${set.key}#${packet.number}:B${bonus.tn}:${bonus.n}`, bonus);
    }
  }
}

function verdict (id, given) {
  const item = itemsById.get(id);
  if (!item) throw new Error(`Missing bank item ${id}`);
  return checkAnswer(item.a, given, {
    category: item.c || '',
    question: item.q || '',
    gradingMode: 'regular'
  }).directive;
}

function accepts (id, givens) {
  for (const given of givens) {
    expect(verdict(id, given), `${id} should accept ${JSON.stringify(given)}`).to.equal('accept');
  }
}

function rejects (id, givens) {
  for (const given of givens) {
    expect(verdict(id, given), `${id} should reject ${JSON.stringify(given)}`).to.not.equal('accept');
  }
}

// All 17 Kind 1 items were fixed in the answer field.
const EXPECTED_KIND1 = [];

// All listed accept variants now pass, including multiple-choice synonyms.
const EXPECTED_KIND2 = [];

describe('answer data audit', function () {
  this.timeout(120000);

  it('runs, reports zero dead/parenthetical entries, and only the known unsafe failures', function () {
    const result = spawnSync(process.execPath, ['scripts/answer-data-audit.js', '--json'], {
      cwd: ROOT,
      encoding: 'utf8'
    });
    expect(result.status, result.stderr).to.equal(0);
    const report = JSON.parse(result.stdout);

    expect(report.itemsScanned).to.be.greaterThan(34000);
    expect(report.kind1OfficialFailures).to.deep.equal(EXPECTED_KIND1);
    expect(report.kind2VariantFailures.map(row => ({ id: row.id, variant: row.variant }))).to.deep.equal(EXPECTED_KIND2);
    expect(report.kind4DeadAcceptEntries).to.deep.equal([]);
    expect(report.kind4ParentheticalAlternatives).to.deep.equal([]);
    expect(report.kind3Ambiguous).to.be.an('array');
  });
});

describe('narrowed answer accept lists', function () {
  it('keeps R and ohm for resistance and rejects resistivity', function () {
    accepts('HS-S7#2:T2', ['RESISTANCE', 'resistance', 'R', 'OHM', 'ohm', 'OHMS']);
    rejects('HS-S7#2:T2', ['RESISTIVITY', 'resistivity']);
  });

  it('keeps signed forms of 3+ and rejects plain 3 and THREE', function () {
    accepts('HS-S15#9:B13:13', ['3+', '+3', 'plus 3', 'positive 3', 'plus three', 'positive three']);
    rejects('HS-S15#9:B13:13', ['THREE', 'three', '3', '-3']);
  });

  it('keeps true names of vitamin A and rejects retinal', function () {
    for (const id of ['HS-S15#5:B1:1', 'MS-S14#3:B17:17']) {
      accepts(id, ['A', 'vitamin A', 'RETINOL', 'retinol', 'RETINALDEHYDE', 'retinaldehyde', 'VITAMIN A1', 'vitamin a1']);
      rejects(id, ['RETINAL', 'retinal']);
    }
  });

  it('keeps vaccine forms and rejects vaccination', function () {
    accepts('MS-S15#5:T7', ['VACCINE', 'vaccine', 'VACCINES']);
    rejects('MS-S15#5:T7', ['VACCINATION', 'vaccination']);
  });

  it('keeps mRNA for the specific retrotransposon intermediate and rejects DNA', function () {
    accepts('HS-S1#17:T22', ['RNA', 'mRNA', 'MESSENGER RNA', 'RIBONUCLEIC ACID']);
    rejects('HS-S1#17:T22', ['DNA']);
  });

  it('keeps andesitic for the magma adjective and rejects andesite', function () {
    accepts('HS-S1#17:B12:12', ['ANDESITIC', 'andesitic']);
    rejects('HS-S1#17:B12:12', ['ANDESITE', 'andesite']);
  });

  it('keeps NAD and NAD+ and rejects NADH', function () {
    accepts('HS-S15#13:T10', ['NAD', 'NAD+', 'nicotinamide adenine dinucleotide']);
    rejects('HS-S15#13:T10', ['NADH']);
  });
});
