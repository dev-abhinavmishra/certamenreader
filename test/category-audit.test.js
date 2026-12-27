// Built-in question bank categories and the category audit report.

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  getBuiltInSetList,
  getBuiltInPackets,
  getBuiltInPacket
} from '../server/nsb-packets.js';
import { SCIENCE_BOWL_CATEGORIES } from '../lib/science-bowl.js';
import { assert } from 'chai';
import mocha from 'mocha';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const AUDIT = fileURLToPath(new URL('../scripts/category-audit.js', import.meta.url));

mocha.describe('Science Bowl category audit', function () {
  this.timeout(60000);

  mocha.it('gives every built-in toss-up and bonus one of the six categories', () => {
    const allowed = new Set(SCIENCE_BOWL_CATEGORIES);
    let count = 0;
    for (const name of getBuiltInSetList()) {
      for (const packet of getBuiltInPackets(name)) {
        const { tossups, bonuses } = getBuiltInPacket({ setName: name, packetNumber: packet.number });
        for (const question of [...tossups, ...bonuses]) {
          count++;
          assert.isTrue(allowed.has(question.category), `${name} R${packet.number} ${question.number}: ${question.category}`);
          assert.isString(question.subcategory);
          assert.isAbove(question.subcategory.length, 0);
        }
      }
    }
    assert.isAbove(count, 34000);
  });

  mocha.it('runs the audit and exits cleanly when no high-confidence issues remain', () => {
    const result = spawnSync(process.execPath, [AUDIT], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Questions: 34398 \(17384 toss-ups \+ 17014 bonuses\)/);
    assert.match(result.stdout, /High confidence: 0/);
    assert.match(result.stdout, /Medium confidence: \d+/);
    assert.match(result.stdout, /Low confidence: \d+/);
  });
});
