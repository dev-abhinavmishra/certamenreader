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

      mocha.it('matches word lists in any order and keeps numeric and letter lists ordered', () => {
        rejects('1 AND 2', '2,1', REGULAR);
        rejects('1 AND 2', '2 and 1', REGULAR);
        rejects('1 AND 2', '2 & 1', REGULAR);
        rejects('1 AND 2', '2; 1', REGULAR);
        rejects('1 AND 2', '2 1', REGULAR);
        rejects('1, 2, AND 3', '3; 2; 1', REGULAR);
        accepts('MARS AND JUPITER', 'JUPITER AND MARS', REGULAR);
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

  mocha.describe('grading breadth classes with real packet answers', () => {
    const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL('../data/nsb-sample-packets.json.gz', import.meta.url))));
    const bankLines = new Set();
    for (const set of data.sets) {
      for (const packet of set.packets || []) {
        for (const t of packet.tossups || []) if (t.a) bankLines.add(t.a.trim());
        for (const b of packet.bonuses || []) {
          const answers = Array.isArray(b.a) ? b.a : String(b.a || '').split(/\n/);
          for (const a of answers) if (a.trim()) bankLines.add(a.trim());
        }
      }
    }
    const hasLine = line => bankLines.has(line);

    const newtons = '784 NEWTONS (must give units)';
    const acceleration = '50 METERS PER SECOND SQUARED (ACCEPT: 50 METERS PER SECOND PER SECOND) (Solution: A = F/M; A = 500/10; A = 50m/sec 2 )';
    const temperature = '-273 DEGREES CELSIUS (ACCEPT: 273 DEGREES CELSIUS BELOW ZERO)';
    const sixMeters = '6 METERS [ACCEPT: 6]';
    const sciLarge = '2.7 × 10 8';
    const sciFour = '4 × 10 5';
    const sciSmall = '7.5 × 10 -14';
    const carbonDioxide = 'CARBON DIOXIDE (CO2)';
    const water = 'WATER (ACCEPT: H2O)';
    const calciumCarbonate = 'CALCIUM CARBONATE (ACCEPT: CALCITE OR CaCO3)';
    const sulfuric = 'SULFURIC ACID (ACCEPT: H2SO4)';
    const copper = 'COPPER (Cu)';
    const helium = 'HELIUM (ACCEPT: He)';
    const potassium = 'POTASSIUM (ACCEPT: K)';
    const brownDwarfs = 'BROWN DWARFS';
    const tubules = 'SEMINIFEROUS TUBULES';
    const chiefCells = 'CHIEF CELLS (ACCEPT: CHIEF)';
    const neapTides = 'NEAP TIDES (ACCEPT: NEAP)';
    const xray = 'X-RAY';
    const betaCarotene = 'BETA-CAROTENE';
    const midAtlantic = 'MID-ATLANTIC RIDGE';
    const fourth = 'FOUR (ACCEPT: FOURTH)';
    const oneFourth = 'ONE-FOURTH (ACCEPT: 0.25)';
    const eighteenThousand = '18,000';
    const twoWings = 'TWO WINGS';
    const spelled1200 = '1200 (ACCEPT: 1.2 * 10^3)';
    const million = 'ONE MILLION (ACCEPT: 1 × 10 6 or 10 6)';
    const p20 = '20%';
    const p600 = '600%';
    const r32 = '3:2';
    const r23 = '2 : 3 (ACCEPT: 2 TO 3, 2/3)';
    const r12 = '1:2 (ACCEPT: ½, 0.5)';
    const r2549 = '25:49 (ACCEPT: 25/49)';
    const greater = 'GREATER (ACCEPT: HIGHER, LARGER)';
    const greaterThan = 'GREATER THAN';
    const itWillBeLower = 'IT WILL BE LOWER';
    const largerCrystals = 'LARGER CRYSTALS (ACCEPT: BIGGER, INCREASED)';
    const increasePressure = 'INCREASE PRESSURE (ACCEPT: DECREASE VOLUME)';
    const decreaseAge = 'DECREASE IN AGE (ACCEPT: GET YOUNGER; DECREASE)';
    const carbonSulfur = 'CARBON INCREASES AND SULFUR DECREASES';
    const inequality = 'x IS LESS THAN -½ OR x IS GREATER THAN 0';
    const nineTimes = 'NINE TIMES LESS OR 1/9 (ONE-NINETH)';
    const letterList = 'D, B, A, C';
    const letterList2 = 'S, O, AND X';
    const planets = 'MARS AND JUPITER (in any order)';
    const signedList = '-1, 0, 1';
    const romanList = 'II, III';
    const numberList = '1, 2, AND 3';
    const twoNumbers = '1 AND 2';
    const photons = 'PHOTONS AND NEUTRINOS';
    const meteors = 'METEORS; BOLIDES';
    const evaporation = 'EVAPORATION; WATER MELTS';
    const factor256 = 'IT INCREASES BY A FACTOR OF 256';
    const entropy = 'INCREASES THE ENTROPY OF THE UNIVERSE (ACCEPT: INCREASES)';
    const moveTowards = 'THEY WILL MOVE TOWARDS EACH OTHER';
    const seaIce = 'SEA ICE WITH AN UNEVEN SURFACE WILL MOVE FASTER';
    const embryo = 'the embryo will remain female';
    const remainsSame = 'IT REMAINS THE SAME (ACCEPT: IT IS UNCHANGED OR NO CHANGE)';

    mocha.it('finds the real bank answerlines used below', () => {
      const used = [
        newtons, acceleration, temperature, sixMeters, sciLarge, sciFour, sciSmall, carbonDioxide, water,
        calciumCarbonate, sulfuric, copper, helium, potassium, brownDwarfs, tubules, chiefCells,
        neapTides, xray, betaCarotene, midAtlantic, fourth, oneFourth, eighteenThousand, twoWings,
        spelled1200, million, p20, p600, r32, r23, r12, r2549, greater, greaterThan,
        itWillBeLower, largerCrystals, increasePressure, decreaseAge, carbonSulfur, inequality,
        nineTimes, letterList, letterList2, planets, signedList, romanList, numberList, twoNumbers,
        photons, meteors, evaporation, factor256, entropy, moveTowards, seaIce, embryo, remainsSame
      ];
      for (const line of used) assert.isTrue(hasLine(line), `expected sample bank to contain "${line}"`);
    });

    mocha.it('numeric answers with units accept bare numbers and compatible units, never conflicting units', () => {
      for (const given of ['784', '784 N', '784 newtons']) accepts(newtons, given, REGULAR);
      rejects(newtons, '784 kilograms', REGULAR);
      rejects(newtons, '784 joules', REGULAR);
      rejects(newtons, '784', STRICT);
      accepts(newtons, '784 NEWTONS', STRICT);

      for (const given of ['50 m/s^2', '50 meters per second per second', '50 meters per second squared']) {
        accepts(acceleration, given, REGULAR);
      }
      accepts(acceleration, '50 METERS PER SECOND SQUARED', STRICT);
      rejects(acceleration, '50 meters per second', REGULAR);
      rejects(acceleration, '50 m/s', REGULAR);
      rejects(acceleration, '50 meters per second squared per second', REGULAR);

      for (const given of ['-273 °C', '-273 degrees C', '273 degrees celsius below zero']) accepts(temperature, given, REGULAR);
      rejects(temperature, '-273 degrees kelvin', REGULAR);
      rejects(temperature, '-273 degrees fahrenheit', REGULAR);
      rejects(temperature, '-273 °C', STRICT);
      accepts(temperature, '-273 DEGREES CELSIUS', STRICT);

      accepts(sixMeters, '6', REGULAR);
      accepts(sixMeters, '6 METERS', REGULAR);
      rejects(sixMeters, '6 seconds', REGULAR);
    });

    mocha.it('scientific notation accepts e, times-ten and plain forms, and rejects wrong exponents', () => {
      for (const given of ['2.7e8', '270000000', '2.7 × 10^8']) accepts(sciLarge, given, REGULAR);
      rejects(sciLarge, '2.7 × 10^9', REGULAR);
      rejects(sciLarge, '2.7e9', REGULAR);
      accepts(sciLarge, '2.7 × 10 8', STRICT);
      rejects(sciLarge, '2.7e8', STRICT);

      for (const given of ['4e5', '400000']) accepts(sciFour, given, REGULAR);
      rejects(sciFour, '4e6', REGULAR);
      rejects(sciFour, '4000000', REGULAR);

      for (const given of ['7.5e-14', '7.5 × 10^-14']) accepts(sciSmall, given, REGULAR);
      rejects(sciSmall, '7.5e-13', REGULAR);
      rejects(sciSmall, '7.5 × 10^-15', REGULAR);
    });

    mocha.it('chemical names and formulas match each other, and a wrong formula is rejected', () => {
      accepts(carbonDioxide, 'CO2', REGULAR);
      accepts(carbonDioxide, 'CARBON DIOXIDE', REGULAR);
      accepts(carbonDioxide, 'carbon dioxide', STRICT);
      accepts(carbonDioxide, 'CARBON DIOXIDE (CO2)', STRICT);
      rejects(carbonDioxide, 'CO', REGULAR);
      rejects(carbonDioxide, 'CO3', REGULAR);

      for (const options of [REGULAR, STRICT]) {
        accepts(water, 'H2O', options);
        accepts(water, 'WATER', options);
        rejects(water, 'H2O2', options);
        rejects(water, 'HO', options);
        accepts(calciumCarbonate, 'CaCO3', options);
        accepts(calciumCarbonate, 'CALCITE', options);
        rejects(calciumCarbonate, 'CaCO2', options);
        rejects(calciumCarbonate, 'CaCO4', options);
        accepts(sulfuric, 'H2SO4', options);
        rejects(sulfuric, 'H2SO3', options);
        rejects(sulfuric, 'H2SO5', options);
      }
      accepts(calciumCarbonate, 'calcium carbonate', REGULAR);
    });

    mocha.it('element symbols and element names match, and a different element is rejected', () => {
      accepts(copper, 'Cu', REGULAR);
      accepts(copper, 'copper', REGULAR);
      accepts(copper, 'copper', STRICT);
      rejects(copper, 'Na', REGULAR);
      rejects(copper, 'Cu2', REGULAR);
      for (const options of [REGULAR, STRICT]) {
        accepts(helium, 'He', options);
        accepts(helium, 'helium', options);
        rejects(helium, 'Li', options);
        rejects(helium, 'H', options);
        accepts(potassium, 'K', options);
        accepts(potassium, 'potassium', options);
        rejects(potassium, 'Na', options);
        rejects(potassium, 'P', options);
      }
      rejects(helium, 'the', REGULAR);
      rejects(potassium, 'the', REGULAR);
    });

    mocha.it('plural and singular multi-word names match, and a missing word is rejected', () => {
      accepts(brownDwarfs, 'brown dwarf', REGULAR);
      for (const given of ['dwarfs', 'brown', 'dwarf']) rejects(brownDwarfs, given, REGULAR);
      accepts(tubules, 'seminiferous tubule', REGULAR);
      rejects(tubules, 'tubules', REGULAR);
      rejects(tubules, 'seminiferous', REGULAR);
      accepts(chiefCells, 'chief cell', REGULAR);
      accepts(chiefCells, 'chief', REGULAR);
      accepts(chiefCells, 'chief', STRICT);
      rejects(chiefCells, 'cells', REGULAR);
      accepts(neapTides, 'neap tide', REGULAR);
      accepts(neapTides, 'neap', REGULAR);
      rejects(neapTides, 'tides', REGULAR);
    });

    mocha.it('hyphenated and space-separated compounds match, and dropping a part is rejected', () => {
      accepts(midAtlantic, 'mid atlantic ridge', REGULAR);
      accepts(xray, 'x ray', REGULAR);
      accepts(betaCarotene, 'beta carotene', REGULAR);
      rejects(midAtlantic, 'atlantic ridge', REGULAR);
      rejects(xray, 'ray', REGULAR);
      rejects(betaCarotene, 'carotene', REGULAR);
      accepts('CARBON DIOXIDE (ACCEPT: CO2)', 'carbon-dioxide', REGULAR);
      rejects(midAtlantic, 'mid atlantic ridge', STRICT);
      rejects(xray, 'x ray', STRICT);
      rejects('CARBON DIOXIDE (ACCEPT: CO2)', 'carbon-dioxide', STRICT);
    });

    mocha.it('spelled-out numbers and digits match, and a wrong number is rejected', () => {
      for (const given of ['18,000', 'eighteen thousand', '18000']) accepts(eighteenThousand, given, REGULAR);
      rejects(eighteenThousand, 'eighteen hundred', REGULAR);
      rejects(eighteenThousand, '18001', REGULAR);
      accepts(eighteenThousand, '18,000', STRICT);
      rejects(fourth, 'five', REGULAR);
      accepts(fourth, '4', REGULAR);
      accepts(fourth, 'FOURTH', STRICT);
      for (const given of ['0.25', 'one fourth', 'one-fourth']) accepts(oneFourth, given, REGULAR);
      rejects(oneFourth, '0.26', REGULAR);
      accepts(oneFourth, '0.25', STRICT);
      accepts(twoWings, '2 wings', REGULAR);
      rejects(twoWings, 'two', REGULAR);
      rejects(twoWings, 'wings', REGULAR);
      accepts(spelled1200, 'one thousand, two hundred', REGULAR);
      rejects(spelled1200, 'one thousand, two hundred one', REGULAR);
      accepts(million, 'one million', REGULAR);
      accepts(million, '1000000', REGULAR);
      rejects(million, 'million', REGULAR);
      rejects(million, 'one billion', REGULAR);
      accepts(million, 'one million', STRICT);
    });

    mocha.it('percent and ratio forms match across notation, and wrong values are rejected', () => {
      for (const given of ['20 percent', '0.2', 'twenty percent']) accepts(p20, given, REGULAR);
      rejects(p20, '21%', REGULAR);
      rejects(p20, '20 meters', REGULAR);
      rejects(p20, '2%', REGULAR);
      accepts(p20, '20%', STRICT);
      rejects(p20, '20 percent', STRICT);
      for (const given of ['600 percent', '6']) accepts(p600, given, REGULAR);
      rejects(p600, '60%', REGULAR);
      rejects(p600, '600 meters', REGULAR);

      for (const given of ['3 to 2', '3/2', 'three to two']) accepts(r32, given, REGULAR);
      rejects(r32, '2:3', REGULAR);
      rejects(r32, '3:1', REGULAR);
      for (const given of ['2 to 3', '2/3', 'two to three', '2 : 3']) accepts(r23, given, REGULAR);
      accepts(r23, '2 TO 3', STRICT);
      accepts(r23, '2/3', STRICT);
      rejects(r23, '3:2', REGULAR);
      rejects(r23, 'two to three', STRICT);
      for (const given of ['1 to 2', '1/2', '0.5', '50%']) accepts(r12, given, REGULAR);
      rejects(r12, '2:1', REGULAR);
      accepts(r12, '1/2', STRICT);
      accepts(r12, '0.5', STRICT);
      rejects(r12, '1 to 2', STRICT);
      for (const given of ['25 to 49', '25/49']) accepts(r2549, given, REGULAR);
      rejects(r2549, '49:25', REGULAR);
    });

    mocha.it('directional and comparative terms keep their direction and object', () => {
      for (const options of [REGULAR, STRICT]) {
        accepts(greater, 'higher', options);
        accepts(greater, 'larger', options);
        rejects(greater, 'lower', options);
        rejects(greater, 'smaller', options);
        accepts(largerCrystals, 'bigger', options);
        rejects(largerCrystals, 'smaller', options);
        accepts(increasePressure, 'increase pressure', options);
        accepts(increasePressure, 'decrease volume', options);
        rejects(increasePressure, 'increase volume', options);
        rejects(increasePressure, 'decrease pressure', options);
        accepts(decreaseAge, 'get younger', options);
        accepts(decreaseAge, 'decrease', options);
        rejects(decreaseAge, 'increase', options);
        rejects(decreaseAge, 'get older', options);
        accepts(carbonSulfur, 'carbon increases and sulfur decreases', options);
        rejects(carbonSulfur, 'carbon decreases and sulfur increases', options);
        rejects(carbonSulfur, 'carbon increases', options);
        rejects(carbonSulfur, 'sulfur decreases', options);
      }
      accepts(largerCrystals, 'larger crystals', REGULAR);
      rejects(largerCrystals, 'smaller crystals', REGULAR);
      rejects(greaterThan, 'less than', REGULAR);
      rejects(greaterThan, 'more than', REGULAR);
      rejects(greaterThan, 'less than', STRICT);
      accepts(itWillBeLower, 'lower', REGULAR);
      rejects(itWillBeLower, 'higher', REGULAR);
      rejects(itWillBeLower, 'it will be higher', REGULAR);
      rejects(itWillBeLower, 'lower', STRICT);
      for (const given of ['x is less than -1/2 or x is greater than 0', 'x is greater than 0', 'x is less than -1/2']) accepts(inequality, given, REGULAR);
      rejects(inequality, 'x is less than', REGULAR);
      rejects(inequality, 'x is greater than -1/2 or x is less than 0', REGULAR);
      accepts(nineTimes, 'nine times less or 1/9 (one-nineth)', REGULAR);
      accepts(nineTimes, 'nine times less or 1/9', REGULAR);
      rejects(nineTimes, 'nine times less or 1/8', REGULAR);
      rejects(nineTimes, 'nine times less or 1/9 (one nineth)', STRICT);
    });

    mocha.it('ordered lists match separators but reject reversal, missing items and extra items', () => {
      accepts(letterList, 'D and B and A and C', REGULAR);
      accepts(letterList, 'D; B; A; C', REGULAR);
      accepts(letterList, letterList, STRICT);
      rejects(letterList, 'C, A, B, D', REGULAR);
      rejects(letterList, 'D, B, A', REGULAR);
      rejects(letterList, 'D and B and A and C', STRICT);
      accepts(letterList2, 'S & O & X', REGULAR);
      accepts(letterList2, 'S; O; X', REGULAR);
      rejects(letterList2, 'X, O, S', REGULAR);
      rejects(letterList2, 'S, O', REGULAR);
      accepts(planets, 'MARS AND JUPITER', REGULAR);
      accepts(planets, 'JUPITER AND MARS', REGULAR);
      accepts(planets, 'mars and jupiter', STRICT);
      rejects(planets, 'MARS AND JUPITER AND VENUS', REGULAR);
      rejects(planets, 'JUPITER', REGULAR);
      rejects(planets, 'MARS', REGULAR);
      rejects(planets, 'JUPITER AND MARS', STRICT);
      accepts(signedList, '-1 and 0 and 1', REGULAR);
      accepts(signedList, signedList, STRICT);
      rejects(signedList, '1, 0, -1', REGULAR);
      rejects(signedList, '-1, 1', REGULAR);
      rejects(signedList, '-1, 0, 1, 2', REGULAR);
      rejects(signedList, '1 and 0 and -1', REGULAR);
      accepts(romanList, 'II and III', REGULAR);
      accepts(romanList, romanList, STRICT);
      rejects(romanList, 'III, II', REGULAR);
      rejects(romanList, 'II', REGULAR);
      accepts(numberList, '1; 2; 3', REGULAR);
      rejects(numberList, '1; 3; 2', REGULAR);
      rejects(numberList, '1, 3', REGULAR);
      rejects(numberList, '1, 2, 3, 4', REGULAR);
      accepts(twoNumbers, '1,2', REGULAR);
      rejects(twoNumbers, '2,1', REGULAR);
      rejects(twoNumbers, '1', REGULAR);
      rejects(twoNumbers, '2', REGULAR);
      rejects(twoNumbers, '1,2,3', REGULAR);
    });

    mocha.it('sets with one missing item, or one wrong item, are rejected in every list shape', () => {
      accepts(photons, 'photons and neutrinos', REGULAR);
      rejects(photons, 'neutrinos', REGULAR);
      rejects(photons, 'photons', REGULAR);
      rejects(photons, 'photons and electrons', REGULAR);
      accepts(meteors, 'METEORS; BOLIDES', REGULAR);
      rejects(meteors, 'BOLIDES', REGULAR);
      rejects(meteors, 'METEORS', REGULAR);
      rejects(meteors, 'METEORS; ASTEROIDS', REGULAR);
      accepts(evaporation, 'EVAPORATION; WATER MELTS', REGULAR);
      rejects(evaporation, 'WATER MELTS', REGULAR);
      rejects(evaporation, 'EVAPORATION', REGULAR);
      rejects(evaporation, 'EVAPORATION; WATER FREEZES', REGULAR);
      rejects(letterList, 'D, B, A', REGULAR);
      rejects(numberList, '1, 3', REGULAR);
    });

    mocha.it('verb phrases with a trailing qualifier accept full and stripped forms, and reject wrong qualifiers', () => {
      accepts(factor256, 'increases by a factor of 256', REGULAR);
      accepts(factor256, 'it increases by a factor of 256', REGULAR);
      accepts(factor256, 'IT INCREASES BY A FACTOR OF 256', STRICT);
      rejects(factor256, 'increases', REGULAR);
      rejects(factor256, 'increases by a factor of 257', REGULAR);
      rejects(factor256, 'decreases by a factor of 256', REGULAR);
      rejects(factor256, 'increases by a factor of 256', STRICT);
      accepts(entropy, 'increases the entropy of the universe', REGULAR);
      accepts(entropy, 'increases', REGULAR);
      accepts(entropy, 'increases', STRICT);
      rejects(entropy, 'increases the entropy', REGULAR);
      rejects(entropy, 'increases the entropy of the', REGULAR);
      rejects(entropy, 'decreases the entropy of the universe', REGULAR);
      rejects(entropy, 'increases the enthalpy of the universe', REGULAR);
      accepts(moveTowards, 'they will move toward each other', REGULAR);
      accepts(moveTowards, moveTowards, STRICT);
      rejects(moveTowards, 'they will move away from each other', REGULAR);
      rejects(moveTowards, 'they will move around each other', REGULAR);
      accepts(seaIce, 'SEA ICE WITH AN UNEVEN SURFACE WILL MOVE FASTER', REGULAR);
      accepts(seaIce, 'SEA ICE WITH AN UNEVEN SURFACE MOVE FASTER', REGULAR);
      accepts(seaIce, 'SEA ICE WITH AN UNEVEN SURFACE WILL MOVE FASTER', STRICT);
      rejects(seaIce, 'SEA ICE WITH AN UNEVEN SURFACE WILL MOVE SLOWER', REGULAR);
      rejects(seaIce, 'SEA ICE WITH AN UNEVEN SURFACE WILL MOVE', REGULAR);
      rejects(seaIce, 'SEA ICE WITH AN UNEVEN SURFACE MOVE FASTER', STRICT);
      accepts(embryo, embryo, REGULAR);
      accepts(embryo, 'the embryo remain female', REGULAR);
      accepts(embryo, embryo, STRICT);
      rejects(embryo, 'the embryo will remain male', REGULAR);
      rejects(embryo, 'the embryo will remain', REGULAR);
      rejects(embryo, 'the embryo remain female', STRICT);
      accepts(remainsSame, 'it remains the same', REGULAR);
      accepts(remainsSame, 'remains the same', REGULAR);
      accepts(remainsSame, 'it is unchanged', REGULAR);
      accepts(remainsSame, 'no change', REGULAR);
      accepts(remainsSame, 'no change', STRICT);
      rejects(remainsSame, 'it changes', REGULAR);
      rejects(remainsSame, 'remains the same temperature', REGULAR);
      rejects(remainsSame, 'remains', REGULAR);
    });

    mocha.it('the residual ALSO ACCEPT subject-alone gap stays closed', () => {
      rejects('BIOLUMINESCENT ANIMALS (ACCEPT: BIOLUMINESCENCE)', 'bioluminescent', REGULAR);
      rejects('PROTOGYNOUS FLOWERING (ACCEPT: PROTOGYNY)', 'protogynous', REGULAR);
      accepts('BIOLUMINESCENT ANIMALS (ACCEPT: BIOLUMINESCENCE)', 'bioluminescence', REGULAR);
      accepts('PROTOGYNOUS FLOWERING (ACCEPT: PROTOGYNY)', 'protogyny', REGULAR);
      accepts('BIOLUMINESCENT ANIMALS (ACCEPT: BIOLUMINESCENCE)', 'bioluminescence', STRICT);
      rejects('BIOLUMINESCENT ANIMALS (ACCEPT: BIOLUMINESCENCE)', 'bioluminescent', STRICT);
      accepts('CARBON DIOXIDE (ACCEPT: CO2)', 'carbon dioxide', REGULAR);
      rejects('CARBON DIOXIDE (ACCEPT: CO2)', 'carbon', REGULAR);
      rejects('CARBON DIOXIDE (ACCEPT: CO2)', 'dioxide', REGULAR);
      rejects('AN ELECTRON PAIR (ACCEPT: ELECTRONS)', 'electron', REGULAR);
      rejects('AN ELECTRON PAIR (ACCEPT: ELECTRONS)', 'an electron', REGULAR);
      accepts('AN ELECTRON PAIR (ACCEPT: ELECTRONS)', 'electron pair', REGULAR);
      accepts('AN ELECTRON PAIR (ACCEPT: ELECTRONS)', 'electrons', REGULAR);
    });
  });

  mocha.describe('real typing styles with real packet answers (regular stays lenient, strict stays exact)', () => {
    const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL('../data/nsb-sample-packets.json.gz', import.meta.url))));
    const bankLines = new Set();
    for (const set of data.sets) {
      for (const packet of set.packets || []) {
        for (const raw of [...(packet.tossups || []), ...(packet.bonuses || [])]) {
          if (raw.a && raw.t !== 'multiple-choice') bankLines.add(String(raw.a).trim());
        }
      }
    }
    const hasLine = line => bankLines.has(line);

    const phenotype = 'PHENOTYPE';
    const brownDwarfs = 'BROWN DWARFS';
    const eighteenThousand = '18,000';
    const xray = 'X-RAY';
    const betaCarotene = 'BETA-CAROTENE';
    const midAtlantic = 'MID-ATLANTIC RIDGE';
    const newtons = '784 NEWTONS (must give units)';
    const kilometers = '50 KILOMETERS';
    const atomicMassUnits = '14 ATOMIC MASS UNITS';
    const kmPerSecond = '400 KM/S';
    const acceleration = '50 METERS PER SECOND SQUARED (ACCEPT: 50 METERS PER SECOND PER SECOND) (Solution: A = F/M; A = 500/10; A = 50m/sec 2 )';
    const milesPerSecond = '11 KILOMETERS PER SECOND (ACCEPT 7 MILES PER SECOND)';
    const thousand = '1000';
    const thousandAlt = '1,000 (ACCEPT: 1 × 10 3 )';
    const three = '3';
    const half = '0.5';
    const plusThree = '+3 (ACCEPT: THREE PLUS)';
    const sodium = 'SODIUM (ACCEPT: Na +)';
    const protons = 'PROTONS (ACCEPT: H+)';
    const oneHalfAlt = '1/2 (ACCEPT: 0.5)';
    const oneHalf = '1/2';
    const sulfuric = 'SULFURIC ACID (ACCEPT: H2SO4)';
    const formula = 'C6H11N2O';
    const strontium = 'Sr(NO2)2';
    const bicarbonate = 'NaHCO3';
    const seaIce = 'SEA ICE WITH AN UNEVEN SURFACE WILL MOVE FASTER';
    const greaterThan = 'GREATER THAN';
    const glass = 'GLASS';
    const species = 'SPECIES';
    const fungi = 'FUNGI';
    const carbonDioxide = 'CARBON DIOXIDE (CO2)';
    const planets = 'MARS AND JUPITER (in any order)';

    mocha.it('finds the real packet lines used below', () => {
      for (const line of [phenotype, brownDwarfs, eighteenThousand, xray, betaCarotene, midAtlantic, newtons, kilometers, atomicMassUnits, kmPerSecond, acceleration, milesPerSecond, thousand, thousandAlt, three, half, plusThree, sodium, protons, oneHalfAlt, oneHalf, sulfuric, formula, strontium, bicarbonate, seaIce, greaterThan, glass, species, fungi, carbonDioxide, planets]) {
        assert.isTrue(hasLine(line), `expected sample bank to contain "${line}"`);
      }
    });

    mocha.it('ignores case, trailing punctuation and comma or hyphen punctuation the player leaves out', () => {
      accepts(phenotype, 'phenotype', REGULAR);
      accepts(phenotype, 'PHENOTYPE', REGULAR);
      accepts(phenotype, 'phenotype.', REGULAR);
      accepts(phenotype, 'phenotype?', REGULAR);
      accepts(brownDwarfs, 'brown dwarfs', REGULAR);
      accepts(eighteenThousand, '18000', REGULAR);
      accepts(eighteenThousand, '18000.', REGULAR);
      accepts(eighteenThousand, '18000?', REGULAR);
      accepts(eighteenThousand, '18,000.', REGULAR);
      accepts(xray, 'x ray', REGULAR);
      accepts(xray, 'xray', REGULAR);
      accepts(xray, 'XRAY', REGULAR);
      accepts(betaCarotene, 'beta carotene', REGULAR);
      accepts(betaCarotene, 'betacarotene', REGULAR);
      accepts(midAtlantic, 'mid atlantic ridge', REGULAR);
      accepts(midAtlantic, 'midatlantic ridge', REGULAR);
    });

    mocha.it('accepts extra spaces before units and unit short forms or full names', () => {
      accepts(newtons, '784  newtons', REGULAR);
      accepts(newtons, '784   N', REGULAR);
      accepts(newtons, '784 N.', REGULAR);
      accepts(newtons, '784 N?', REGULAR);
      accepts(kilometers, '50 kilometers', REGULAR);
      accepts(kilometers, '50 km', REGULAR);
      accepts(kmPerSecond, '400 km/s', REGULAR);
      accepts(kmPerSecond, '400 kilometers per second', REGULAR);
      accepts(milesPerSecond, '7 miles per second', REGULAR);
      accepts(milesPerSecond, '11 km/s', REGULAR);
      rejects(newtons, '784 joules', REGULAR);
      rejects(acceleration, '50 m/s', REGULAR);
    });

    mocha.it('accepts atomic mass unit forms and the bare number, and rejects other units', () => {
      for (const given of ['14 atomic mass units', '14 atomic mass unit', '14 amu', '14 u', '14 Da', '14 dalton', '14 daltons', '14']) {
        accepts(atomicMassUnits, given, REGULAR);
      }
      for (const given of ['14 g', '14 grams', '14 kg', '14 kilograms', '14 newtons', '14 m/s']) {
        rejects(atomicMassUnits, given, REGULAR);
      }
    });

    mocha.it('matches unit short forms, full names, singular and plural by quantity without conflating symbols', () => {
      const cases = [
        ['50 METERS PER SECOND', ['50 m/s', '50 m s^-1', '50 m s⁻¹', '50 meters per second', '50 meter per second'], ['50 m/s^2', '50 km/h']],
        ['784 NEWTONS', ['784 N', '784 newton', '784 newtons', '784 kg m/s^2'], ['784 J', '784 kg', '784 g']],
        ['14 KILOGRAMS', ['14 kg', '14 kilogram', '14 kilograms', '14'], ['14 g', '14 grams', '14 mg', '14 newtons']],
        ['14 GRAMS', ['14 g', '14 gram', '14 grams'], ['14 kg', '14 kilograms']],
        ['14 JOULES', ['14 J', '14 joule', '14 joules', '14 N m'], ['14 W', '14 Pa']],
        ['14 WATTS', ['14 W', '14 watt', '14 watts'], ['14 J', '14 V']],
        ['14 PASCALS', ['14 Pa', '14 pascal', '14 pascals'], ['14 N', '14 Hz']],
        ['14 HERTZ', ['14 Hz', '14 hertz'], ['14 Pa', '14 s']],
        ['14 VOLTS', ['14 V', '14 volt', '14 volts'], ['14 A', '14 ohm']],
        ['14 AMPERES', ['14 A', '14 ampere', '14 amperes', '14 amp', '14 amps'], ['14 V', '14 C']],
        ['14 OHMS', ['14 ohm', '14 ohms', '14 Ω'], ['14 A', '14 V']],
        ['14 COULOMBS', ['14 C', '14 coulomb', '14 coulombs', '14 A s'], ['14 degrees C', '14 °C', '14 K']],
        ['14 DEGREES C', ['14 °C', '14 degrees C', '14 degree C', '14 degrees celsius', '14 degC', '14 celsius'], ['14 C', '14 coulombs', '14 K', '14 degrees F']],
        ['14 KELVIN', ['14 K', '14 kelvin', '14 kelvins'], ['14 °C', '14 degrees C', '14 degrees F']],
        ['14 MOLES', ['14 mol', '14 mole', '14 moles'], ['14 M', '14 molar', '14 g']],
        ['14 MOLAR', ['14 M', '14 molar', '14 mol/L', '14 mol L^-1'], ['14 mol', '14 m', '14 meters']],
        ['14 METERS', ['14 m', '14 meter', '14 meters'], ['14 M', '14 molar', '14 s']],
        ['14 LITERS', ['14 L', '14 l', '14 liter', '14 liters', '14 litre', '14 litres'], ['14 mL', '14 kg']],
        ['14 MILLILITERS', ['14 mL', '14 ml', '14 milliliter', '14 milliliters', '14 millilitre', '14 millilitres'], ['14 L', '14 liters']],
        ['14 KILOMETERS', ['14 km', '14 kilometer', '14 kilometers'], ['14 m', '14 cm']],
        ['14 CENTIMETERS', ['14 cm', '14 centimeter', '14 centimeters'], ['14 m', '14 mm']],
        ['14 MILLIMETERS', ['14 mm', '14 millimeter', '14 millimeters'], ['14 cm', '14 nm']],
        ['14 NANOMETERS', ['14 nm', '14 nanometer', '14 nanometers'], ['14 mm', '14 µm']],
        ['14 SECONDS', ['14 s', '14 sec', '14 second', '14 seconds'], ['14 min', '14 h']],
        ['14 MINUTES', ['14 min', '14 minute', '14 minutes'], ['14 s', '14 h']],
        ['14 HOURS', ['14 h', '14 hr', '14 hour', '14 hours'], ['14 s', '14 min']]
      ];
      for (const [official, good, bad] of cases) {
        for (const given of good) accepts(official, given, REGULAR);
        for (const given of bad) rejects(official, given, REGULAR);
      }
      // A bare official number is not the same quantity as a number with a unit.
      rejects('14', '14 g', REGULAR);
      rejects('14', '14 kg', REGULAR);
      rejects('14', '14 m/s', REGULAR);
      accepts('14', '14', REGULAR);
      accepts('14', '14%', REGULAR);
    });

    mocha.it('accepts scientific notation, decimal and signed forms typed in a hurry', () => {
      for (const given of ['x10^3', 'X10^3', '10^3', '1e3']) accepts(thousand, given, REGULAR);
      for (const given of ['1000', 'x10^3', '10^3', '1e3']) accepts(thousandAlt, given, REGULAR);
      accepts(three, '3.0', REGULAR);
      accepts(three, '3.', REGULAR);
      accepts(three, '3?', REGULAR);
      accepts(half, '.5', REGULAR);
      accepts(half, '.5.', REGULAR);
      accepts(half, '.5?', REGULAR);
      accepts(three, '+3', REGULAR);
      accepts(plusThree, '+3', REGULAR);
      accepts(plusThree, 'three plus', REGULAR);
    });

    mocha.it('accepts charges after the symbol, fractions in words or digits, and formulas without subscripts', () => {
      accepts(sodium, 'Na+', REGULAR);
      accepts(sodium, 'na+', REGULAR);
      accepts(protons, 'H+', REGULAR);
      accepts(protons, 'H +', REGULAR);
      accepts(oneHalfAlt, '1/2', REGULAR);
      accepts(oneHalfAlt, 'one half', REGULAR);
      accepts(oneHalfAlt, 'one-half', REGULAR);
      accepts(oneHalf, 'one half', REGULAR);
      accepts(sulfuric, 'H2SO4', REGULAR);
      accepts(sulfuric, 'h2so4', REGULAR);
      accepts(sulfuric, 'sulfuric acid', REGULAR);
      accepts(formula, 'c6h11n2o', REGULAR);
      accepts(strontium, 'sr(no2)2', REGULAR);
      accepts(bicarbonate, 'nahco3', REGULAR);
      // Unicode-subscript form is not in the sample packet lines, but a typed
      // plain-digit formula must match the same official formula.
      accepts('H₂SO₄', 'H2SO4', REGULAR);
      accepts('H₂SO₄', 'H2SO4', STRICT);
    });

    mocha.it('rejects near misses: wrong unit, missing qualifier, meaning-changing number words, first word only, wrong item and swapped formula digits', () => {
      rejects(newtons, '784 joules', REGULAR);
      rejects(acceleration, '50 m/s', REGULAR);
      rejects(seaIce, 'SEA ICE WITH AN UNEVEN SURFACE WILL MOVE', REGULAR);
      rejects(greaterThan, 'greater', REGULAR);
      rejects(glass, 'glasses', REGULAR);
      rejects(species, 'specie', REGULAR);
      rejects(fungi, 'fungus', REGULAR);
      rejects(brownDwarfs, 'brown', REGULAR);
      rejects(carbonDioxide, 'carbon', REGULAR);
      rejects(planets, 'MARS AND VENUS', REGULAR);
      rejects(planets, 'SATURN AND JUPITER', REGULAR);
      rejects(protons, 'H', REGULAR);
      accepts(planets, 'JUPITER AND MARS', REGULAR);
      rejects(sulfuric, 'H4SO2', REGULAR);
      rejects(sulfuric, 'H2OS4', REGULAR);
      rejects(formula, 'C2H11N6O', REGULAR);
    });

    mocha.it('keeps strict mode exact: typed numeric forms outside official text still fail', () => {
      rejects(three, '3.0', STRICT);
      rejects(half, '.5', STRICT);
      rejects(three, '+3', STRICT);
      rejects(thousand, 'x10^3', STRICT);
      rejects(thousand, '10^3', STRICT);
      rejects(thousand, '1e3', STRICT);
      rejects(oneHalfAlt, 'one half', STRICT);
      rejects(oneHalfAlt, 'one-half', STRICT);
      rejects(eighteenThousand, '18000', STRICT);
      rejects(kilometers, '50 km', STRICT);
      rejects(sodium, 'Na+', STRICT);
      rejects(sulfuric, 'H4SO2', STRICT);
      accepts(phenotype, 'phenotype', STRICT);
      accepts(kilometers, '50 kilometers', STRICT);
      accepts(sodium, 'Na +', STRICT);
      accepts(plusThree, '+3', STRICT);
    });
  });
});
