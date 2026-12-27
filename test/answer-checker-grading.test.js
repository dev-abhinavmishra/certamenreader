// Grading modes, official ALSO ACCEPT / ACCEPT / OR answerline forms, and the
// one-letter tolerance shared by both modes.

import checkAnswer, { parseAnswerline } from '../lib/answer-checker.js';
import zlib from 'node:zlib';
import fs from 'node:fs';

import { assert } from 'chai';
import mocha from 'mocha';

const REGULAR = { gradingMode: 'regular' };
const STRICT = { gradingMode: 'strict' };

const accepts = (line, given, options) =>
  assert.equal(checkAnswer(line, given, options).directive, 'accept',
    `expected "${given}" to be accepted for "${line}" (${options?.gradingMode || 'regular'})`);

const rejects = (line, given, options) =>
  assert.notEqual(checkAnswer(line, given, options).directive, 'accept',
    `expected "${given}" to be rejected for "${line}" (${options?.gradingMode || 'regular'})`);

mocha.describe('answer-checker grading modes and official alternates', () => {
  mocha.describe('regular and strict agree on case and one wrong letter', () => {
    for (const [mode, options] of [['regular', REGULAR], ['strict', STRICT]]) {
      mocha.it(`${mode}: ignores capitalization`, () => {
        accepts('MITOCHONDRIA', 'mitochondria', options);
        accepts('Deoxyribonucleic acid', 'DEOXYRIBONUCLEIC ACID', options);
      });

      mocha.it(`${mode}: allows one wrong letter`, () => {
        accepts('Tungsten', 'Tungstun', options);
        accepts('MITOCHONDRIA', 'mitochondira', options);
        accepts('Mars', 'Mors', options);
      });

      mocha.it(`${mode}: does not fuzz digits or formulas`, () => {
        rejects('25', '26', options);
        rejects('H2SO4', 'H2SO3', options);
      });
    }
  });

  mocha.describe('regular vs strict on extra words and alternate forms', () => {
    const sentence = 'Photosynthesis converts light energy into chemical energy';

    mocha.it('regular accepts an extra word in a long sentence answer', () => {
      accepts(sentence, `${sentence} matter`, REGULAR);
    });

    mocha.it('strict rejects extra words and articles', () => {
      rejects(sentence, `${sentence} matter`, STRICT);
      rejects('Tungsten', 'Tungsten metal', STRICT);
      rejects('Tungsten', 'the Tungsten', STRICT);
    });

    mocha.it('regular accepts slash and optional-parenthesis alternates', () => {
      accepts('basalt / granite', 'granite', REGULAR);
      accepts('Sodium chloride (NaCl)', 'NaCl', REGULAR);
    });

    mocha.it('strict rejects alternates that are not on the official line', () => {
      rejects('basalt / granite', 'granite', STRICT);
      rejects('Sodium chloride (NaCl)', 'NaCl', STRICT);
    });

    mocha.it('both modes accept explicit ACCEPT / ALSO ACCEPT forms', () => {
      for (const options of [REGULAR, STRICT]) {
        accepts('Tungsten (accept wolfram)', 'wolfram', options);
        accepts('NORTH STAR (ACCEPT: POLARIS or ALPHA URSA MINORIS)', 'polaris', options);
        accepts('NORTH STAR (ACCEPT: POLARIS or ALPHA URSA MINORIS)', 'alpha ursa minoris', options);
      }
    });
  });

  mocha.describe('real bank answerlines with ALSO ACCEPT / ACCEPT / OR', () => {
    const dinitorgen = 'DINITROGEN TETROXIDE (ALSO ACCEPT: NITROGEN TETROXIDE, NITROGEN PEROXIDE)';
    const innerHair = 'INNER HAIR (ALSO ACCEPT STEREOCILIA OR HAIR CELLS)';
    const northStar = 'NORTH STAR (ACCEPT: POLARIS or ALPHA URSA MINORIS)';
    const permafrost = 'PERMAFROST (ALSO ACCEPT: PERENNIALLY CRYOTIC SOIL; DO NOT ACCEPT: CRYOTIC SOIL OR CRYSOL)';
    const respiration = 'RESPIRATION AND PHOTOSYNTHESIS (IN THIS ORDER) ALSO ACCEPT: SOURCE IS RESPIRATION AND SINK IS PHOTOSYNTHESIS (IN ANY ORDER)';

    mocha.it('parses main answer separately from ALSO ACCEPT text', () => {
      assert.equal(parseAnswerline(dinitorgen).main, 'DINITROGEN TETROXIDE');
      assert.deepEqual(parseAnswerline(dinitorgen).alternates, ['NITROGEN TETROXIDE', 'NITROGEN PEROXIDE']);
      assert.equal(parseAnswerline(innerHair).main, 'INNER HAIR');
      assert.deepEqual(parseAnswerline(innerHair).alternates, ['STEREOCILIA', 'HAIR CELLS']);
      assert.equal(parseAnswerline(respiration).main, 'RESPIRATION AND PHOTOSYNTHESIS');
      assert.deepEqual(parseAnswerline(respiration).alternates, ['SOURCE IS RESPIRATION AND SINK IS PHOTOSYNTHESIS']);
    });

    mocha.it('accepts the main answer and comma / OR / ACCEPT variants in both modes', () => {
      for (const options of [REGULAR, STRICT]) {
        accepts(dinitorgen, 'Dinitrogen Tetroxide', options);
        accepts(dinitorgen, 'nitrogen tetroxide', options);
        accepts(dinitorgen, 'NITROGEN PEROXIDE', options);

        accepts(innerHair, 'inner hair', options);
        accepts(innerHair, 'stereocilia', options);
        accepts(innerHair, 'HAIR CELLS', options);

        accepts(northStar, 'north star', options);
        accepts(northStar, 'Polaris', options);
        accepts(northStar, 'Alpha Ursa Minoris', options);

        accepts(permafrost, 'permafrost', options);
        accepts(permafrost, 'PERENNIALLY CRYOTIC SOIL', options);

        accepts(respiration, 'RESPIRATION AND PHOTOSYNTHESIS', options);
        accepts(respiration, 'source is respiration and sink is photosynthesis', options);
      }
    });

    mocha.it('keeps DO NOT ACCEPT directives working inside ALSO ACCEPT', () => {
      for (const options of [REGULAR, STRICT]) {
        rejects(permafrost, 'CRYOTIC SOIL', options);
        rejects(permafrost, 'CRYSOL', options);
      }
      rejects('TRANSMISSION ELECTRON MICROSCOPY (ACCEPT: TEM) (DO NOT ACCEPT: SCANNING ELECTRON MICROSCOPY OR SEM)', 'SEM');
      accepts('TRANSMISSION ELECTRON MICROSCOPY (ACCEPT: TEM) (DO NOT ACCEPT: SCANNING ELECTRON MICROSCOPY OR SEM)', 'TEM');
    });

    mocha.it('accepts every real bank ALSO ACCEPT alternate in both modes', () => {
      const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL('../data/nsb-sample-packets.json.gz', import.meta.url))));
      let checked = 0;
      for (const set of data.sets) {
        for (const packet of set.packets || []) {
          const lines = [
            ...(packet.tossups || []).map(t => t.a || ''),
            ...(packet.bonuses || []).flatMap(b => Array.isArray(b.a) ? b.a : String(b.a || '').split(/\n/).filter(Boolean))
          ];
          for (const line of lines) {
            if (!/also accept/i.test(line)) continue;
            for (const alternate of parseAnswerline(line).alternates) {
              checked++;
              for (const options of [REGULAR, STRICT]) {
                accepts(line, alternate, options);
              }
            }
          }
        }
      }
      assert.isAbove(checked, 50, 'expected real bank lines with ALSO ACCEPT');
    });
  });

  mocha.describe('regular-mode leniency with real bank answers (strict stays exact)', () => {
    const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL('../data/nsb-sample-packets.json.gz', import.meta.url))));
    const bankLines = [];
    for (const set of data.sets) {
      for (const packet of set.packets || []) {
        for (const t of packet.tossups || []) if (t.a) bankLines.push(t.a.trim());
        for (const b of packet.bonuses || []) {
          const answers = Array.isArray(b.a) ? b.a : String(b.a || '').split(/\n/);
          for (const a of answers) if (a.trim()) bankLines.push(a.trim());
        }
      }
    }
    const hasLine = line => bankLines.includes(line);

    mocha.it('finds the real bank answerlines used below', () => {
      for (const line of ['pH INCREASES', 'IT INCREASES', 'IT DECREASES', '1 AND 2', 'MARS AND JUPITER (in any order)']) {
        assert.isTrue(hasLine(line), `expected sample bank to contain "${line}"`);
      }
    });

    mocha.describe('a. filler wording at the front and simple verb forms', () => {
      mocha.it('accepts leading fillers and "it will X" against "it Xs"', () => {
        accepts('IT DECREASES', 'decreases', REGULAR);
        accepts('IT DECREASES', 'it decreases', REGULAR);
        accepts('IT DECREASES', 'they decrease', REGULAR);
        accepts('IT DECREASES', 'it will decrease', REGULAR);
        accepts('IT INCREASES', 'it will increase', REGULAR);
        accepts('pH INCREASES', 'the pH increases', REGULAR);
        accepts('pH INCREASES', 'that pH increase', REGULAR);
      });

      mocha.it('accepts simple verb forms when the rest matches', () => {
        accepts('pH DECREASES', 'pH decrease', REGULAR);
        accepts('pH DECREASES', 'pH decreasing', REGULAR);
        accepts('THE ANGLE DECREASES', 'the angle decrease', REGULAR);
        accepts('THE ANGLE DECREASES', 'the angle decreasing', REGULAR);
        accepts('IT INCREASES', 'they increasing', REGULAR);
      });

      mocha.it('keeps strict mode exact for these forms', () => {
        rejects('IT DECREASES', 'decreases', STRICT);
        rejects('IT DECREASES', 'they decrease', STRICT);
        rejects('IT DECREASES', 'it will decrease', STRICT);
        rejects('pH DECREASES', 'pH decreasing', STRICT);
        rejects('pH INCREASES', 'the pH increases', STRICT);
      });

      mocha.it('never matches opposites', () => {
        rejects('pH INCREASES', 'decreases', REGULAR);
        rejects('pH INCREASES', 'decreasing', REGULAR);
        rejects('pH INCREASES', 'it decreases', REGULAR);
        rejects('INCREASES', 'decreases', REGULAR);
        rejects('DECREASES', 'increases', REGULAR);
        rejects('INCREASES', 'decreasing', REGULAR);
        rejects('DECREASES', 'increasing', REGULAR);
      });
    });

    mocha.describe('b. list separators compare as equal in the same order', () => {
      mocha.it('treats and / comma / ampersand / semicolon / space as the same separator', () => {
        for (const given of ['1,2', '1, 2', '1 & 2', '1; 2', '1 2']) {
          accepts('1 AND 2', given, REGULAR);
        }
        accepts('1, 2, AND 3', '1; 2; 3', REGULAR);
        accepts('1 AND 2 (ACCEPT: THE PRESSURE OF THE GAS, THE AVERAGE KINETIC ENERGY OF THE GAS)', '1,2', REGULAR);
      });

      mocha.it('keeps reversed lists wrong unless the official answer says any order', () => {
        rejects('1 AND 2', '2,1', REGULAR);
        rejects('1 AND 2', '2 and 1', REGULAR);
        rejects('1 AND 2', '2 & 1', REGULAR);
        rejects('1 AND 2', '2; 1', REGULAR);
        rejects('1 AND 2', '2 1', REGULAR);
        rejects('1, 2, AND 3', '3; 2; 1', REGULAR);
        rejects('MARS AND JUPITER', 'JUPITER AND MARS', REGULAR);
        accepts('MARS AND JUPITER (in any order)', 'JUPITER AND MARS', REGULAR);
      });

      mocha.it('keeps strict mode exact for list separators and order', () => {
        for (const given of ['1,2', '1, 2', '1 & 2', '1; 2', '1 2']) {
          rejects('1 AND 2', given, STRICT);
        }
        rejects('MARS AND JUPITER (in any order)', 'JUPITER AND MARS', STRICT);
        rejects('1 AND 2', '2,1', STRICT);
      });
    });

    mocha.describe('c. whole final phrase of a short official answer', () => {
      mocha.it('accepts the final verb phrase for real bank answers', () => {
        accepts('pH INCREASES', 'increases', REGULAR);
        accepts('pH INCREASES', 'Increase', REGULAR);
        accepts('pH INCREASES', 'it increases', REGULAR);
        accepts('IT INCREASES', 'increases', REGULAR);
        accepts('IT DECREASES', 'decreases', REGULAR);
        accepts('THE ANGLE DECREASES', 'decreases', REGULAR);
      });

      mocha.it('never accepts one letter or a stopword alone', () => {
        for (const given of ['x', 'a', 'an', 'the', 'it', 'this', 'that', 'of', 'to']) {
          rejects('pH INCREASES', given, REGULAR);
        }
        rejects('pH INCREASES', 'pH', REGULAR);
        rejects('IT INCREASES', 'it', REGULAR);
      });

      mocha.it('never accepts the opposite verb as a final phrase', () => {
        rejects('pH INCREASES', 'decreases', REGULAR);
        rejects('THE ANGLE DECREASES', 'increases', REGULAR);
        rejects('THE ANGLE DECREASES', 'it increases', REGULAR);
      });

      mocha.it('keeps strict mode exact for final-phrase answers', () => {
        rejects('pH INCREASES', 'increases', STRICT);
        rejects('IT DECREASES', 'decreases', STRICT);
        rejects('THE ANGLE DECREASES', 'decreases', STRICT);
        accepts('pH INCREASES', 'pH INCREASES', STRICT);
      });
    });
  });

  mocha.describe('audit-driven grading rules with real bank answers (strict stays exact)', () => {
    mocha.it('accepts copula, naming and "will" wording in regular mode only', () => {
      accepts('ZERO', 'the ZERO', REGULAR);
      accepts('ZERO', 'it is ZERO', REGULAR);
      accepts('A (ACCEPT: E)', 'it is called A', REGULAR);
      accepts('A', 'called A', REGULAR);
      accepts('pH INCREASES', 'pH will increase', REGULAR);
      accepts('IT DECREASES', 'it will decrease', REGULAR);
      rejects('ZERO', 'the ZERO', STRICT);
      rejects('A', 'called A', STRICT);
      rejects('pH INCREASES', 'pH will increase', STRICT);
    });

    mocha.it('folds spoken numbers and list separators consistently', () => {
      accepts('18,000', 'eighteen thousand', REGULAR);
      accepts('18,000', '18000', REGULAR);
      accepts('TWO AND ZERO', 'TWO, ZERO', REGULAR);
      rejects('TWO AND ZERO', 'TWO, ONE', REGULAR);
      accepts('-½', '-0.5', REGULAR);
      rejects('-½', '-0.6', REGULAR);
      rejects('TWO AND ZERO', 'TWO, ZERO', STRICT);
      rejects('-½', '-0.5', STRICT);
    });

    mocha.it('handles comma lists, single-letter lists and long ordered lists', () => {
      accepts('D, B, A, C', 'D and B and A and C', REGULAR);
      accepts('S, O, AND X', 'S, O, X', REGULAR);
      accepts('Negative, negative, and negative', 'Negative, negative, negative', REGULAR);
      rejects('D, B, A, C', 'a', REGULAR);
      rejects('D, B, A, C', 'B, D, A, C', REGULAR);
      rejects('S, O, AND X', 'a', REGULAR);
      const kbps = '1 KILOBYTE PER SECOND; 1 MEGABYTE PER SECOND; 1 GIGABYTE PER SECOND; 1 TERABYTE PER SECOND';
      rejects(kbps, '1 TERABYTE PER SECOND, 1 GIGABYTE PER SECOND, 1 MEGABYTE PER SECOND, 1 KILOBYTE PER SECOND', REGULAR);
      accepts(kbps, kbps, STRICT);
      rejects('D, B, A, C', 'D and B and A and C', STRICT);
    });

    mocha.it('accepts parenthetical OR alternates in both modes and keeps notes whole', () => {
      for (const options of [REGULAR, STRICT]) {
        accepts('NIACIN (OR NIACINAMIDE OR NICOTINIC ACID)', 'niacinamide', options);
        accepts('NIACIN (OR NIACINAMIDE OR NICOTINIC ACID)', 'NICOTINIC ACID', options);
        accepts('STAPES OR STIRRUP', 'STAPES OR STIRRUP', options);
        accepts('Red Dwarfs (they can live for 1 trillion years or so)', 'Red Dwarfs', options);
      }
      rejects('NIACIN (OR NIACINAMIDE OR NICOTINIC ACID)', 'riboflavin', REGULAR);
    });

    mocha.it('rejects negation flipped, extra wrong words and stopword-only input', () => {
      rejects('ATLANTIC COD AND RED SNAPPER (ACCEPT: 1 AND 3)', 'not ATLANTIC COD AND RED SNAPPER', REGULAR);
      rejects('ATLANTIC COD AND RED SNAPPER (ACCEPT: 1 AND 3)', 'no ATLANTIC COD AND RED SNAPPER', REGULAR);
      rejects('HEXANE (ACCEPT: N-HEXANE, NORMAL-HEXANE)', 'no HEXANE', REGULAR);
      rejects('PHOSPHOFRUCTOKINASE (ALSO ACCEPT: PFK, PFK-1)', 'of', REGULAR);
      rejects('PHOSPHOFRUCTOKINASE (ALSO ACCEPT: PFK, PFK-1)', 'the', REGULAR);
      rejects('PHOTOSYNTHESIS', 'the', REGULAR);
      rejects('ZERO', 'ZERO PHENOTYPE', REGULAR);
      rejects('FIVE', 'FIVE COVALENT', REGULAR);
      rejects('TWO', 'TWO COVALENT', REGULAR);
      rejects('18,000', '18,000, FREQUENCY', REGULAR);
      rejects('ATLANTIC COD AND RED SNAPPER (ACCEPT: 1 AND 3)', 'ATLANTIC COD AND RED SNAPPER, PHENOTYPE', REGULAR);
      rejects('Second law of thermodynamics', 'Second law of thermodynamics FREQUENCY', REGULAR);
      rejects('A TRANSIT OF MERCURY (ACCEPT: TRANSIT)', 'A TRANSIT OF MERCURY VENUS', REGULAR);
      rejects('GENERAL THEORY OF RELATIVITY (ACCEPT: GENERAL RELATIVITY)', 'GENERAL THEORY OF RELATIVITY AMPLITUDE', REGULAR);
    });

    mocha.it('rejects wrong numbers, tiny-number collisions and truncated words', () => {
      rejects('61', '60', REGULAR);
      rejects('81', '80', REGULAR);
      rejects('7.5 × 10 -14', '0.1 × 10 -14', REGULAR);
      rejects('0 (ACCEPT: NONE)', '1', REGULAR);
      rejects('NADPH', 'NAD', REGULAR);
      rejects('TWO WINGS', 'two', REGULAR);
      rejects('SULFURIC ACID (ACCEPT: SULFUR, SULFUR DIOXIDE, HYDROGEN SULFIDE, SULFATE)', 'sulfuric', REGULAR);
      rejects('ONE (ACCEPT: 10 0)', 'ONE VENUS', REGULAR);
    });

    mocha.it('rejects reordered words, reordered lists and math fragments', () => {
      rejects('PARIETAL CELLS', 'cells parietal', REGULAR);
      rejects('PROPHASE-ONE (ACCEPT: PROPHASE)', 'one prophase', REGULAR);
      rejects('CALCIUM TWO PLUS (ACCEPT: CA 2+ )', 'plus two calcium', REGULAR);
      rejects('A^(B^2+B)', 'a', REGULAR);
      rejects('`x(5x+2) / (x-6)(x+2)`', 'x', REGULAR);
      rejects('ONE-THREE', 'three one', REGULAR);
    });

    mocha.it('still accepts one-letter typos, including in answers with negation or hyphens', () => {
      accepts('MID-ATLANTIC RIDGE', 'MID-ATLANTIC RDIGE', REGULAR);
      accepts('THERE IS NONE', 'TEHRE IS NONE', REGULAR);
      accepts('NO LIGHT (ACCEPT: NOTHING)', 'NO LGIHT', REGULAR);
      accepts('Longshore transport', 'Longshore transport', REGULAR);
      rejects('Longshore transport', 'transport', REGULAR);
      rejects('pH INCREASES', 'decreases', REGULAR);
    });
  });
});
