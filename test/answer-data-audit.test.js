import { spawnSync } from 'node:child_process';
import { expect } from 'chai';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// These items contain malformed/math/legacy answerlines. Fixing them would
// reword official answers or change the grader, so they are left as-is.
const EXPECTED_KIND1 = [
  'HS-S3#14:B23:23',
  'HS-S4#9:B6:6',
  'HS-S4#10:B3:3',
  'HS-S5#11:B2:2',
  'HS-S6#4:B24:24',
  'HS-S7#15:B14:14',
  'HS-S8#5:T21',
  'HS-S15#17:B7:7',
  'MS-S6#14:B22:22',
  'HS-SBP-MIT-2022#10:B6:6',
  'HS-SDB-98NATS-RR#6:B18:18',
  'HS-SDB-HW#6:T46',
  'HS-SDB-16EX-STUY#3:B49:47',
  'HS-SDB-16EX-STUY#5:B38:38',
  'HS-SDB-16EX-STUY#6:B11:11',
  'HS-SDB-16EX-TEAMS#6:B5:5',
  'HS-SDB-16EX-TEAMS#30:B5:5'
];

// The parser splits "+ or -" into a bare "+" variant. Rewording the accept
// directive would change official data meaning, so these are left as-is.
const EXPECTED_KIND2 = [
  'MS-S2#10:B3:3',
  'HS-SDB-CSUB#16:T2',
  'HS-SDB-HW#3:T41'
];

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
    expect(report.kind1OfficialFailures.map(row => row.id)).to.deep.equal(EXPECTED_KIND1);
    expect(report.kind2VariantFailures.map(row => row.id)).to.deep.equal(EXPECTED_KIND2);
    expect(report.kind4DeadAcceptEntries).to.deep.equal([]);
    expect(report.kind4ParentheticalAlternatives).to.deep.equal([]);
    expect(report.kind3Ambiguous).to.be.an('array');
  });
});
