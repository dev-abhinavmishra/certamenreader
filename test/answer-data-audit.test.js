import { spawnSync } from 'node:child_process';
import { expect } from 'chai';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
