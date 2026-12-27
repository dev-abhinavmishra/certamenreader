import checkAnswer from '../lib/answer-checker.js';

import { assert } from 'chai';
import mocha from 'mocha';

const accepts = (line, given, options) =>
  assert.equal(checkAnswer(line, given, options).directive, 'accept',
    `expected "${given}" to be accepted for "${line}"`);

const rejects = (line, given, options) =>
  assert.notEqual(checkAnswer(line, given, options).directive, 'accept',
    `expected "${given}" to be rejected for "${line}"`);

const MC_QUESTION =
  'Which process moves Earth\'s tectonic plates? W) Photosynthesis X) Plate tectonics Y) Osmosis Z) Fermentation';

mocha.describe('answer-checker', () => {
  mocha.describe('whitespace / empty input', () => {
    mocha.it('rejects empty string', () => rejects('Tungsten', ''));
    mocha.it('rejects whitespace-only', () => rejects('Tungsten', '   '));
    mocha.it('rejects tab/newline', () => rejects('Tungsten', '\t\n '));
    mocha.it('rejects punctuation-only answers', () => {
      for (const given of ['.', '?', ',', '\'', '\\', '...', '___', '/', ' . ']) {
        rejects('Tungsten', given);
        rejects('Sodium chloride', given);
      }
    });
    mocha.it('still accepts a bare number', () => accepts('7 / Seven', '7'));
    mocha.it('rejects non-string', () => {
      assert.equal(checkAnswer('Tungsten', null).directive, 'reject');
      assert.equal(checkAnswer('Tungsten', undefined).directive, 'reject');
    });
  });

  mocha.describe('multiple choice', () => {
    mocha.it('accepts the correct letter in any case or wrapper', () => {
      accepts('X) PLATE TECTONICS', 'X', { question: MC_QUESTION });
      accepts('X) PLATE TECTONICS', 'x', { question: MC_QUESTION });
      accepts('X) PLATE TECTONICS', '(X)', { question: MC_QUESTION });
      accepts('X) PLATE TECTONICS', 'Choice X', { question: MC_QUESTION });
    });
    mocha.it('accepts the text of the correct choice', () => {
      accepts('X) PLATE TECTONICS', 'plate tectonics', { question: MC_QUESTION });
      accepts('X) PLATE TECTONICS', 'PLATE TECTONICS', { question: MC_QUESTION });
    });
    mocha.it('rejects a wrong letter or a wrong choice text', () => {
      rejects('X) PLATE TECTONICS', 'Y', { question: MC_QUESTION });
      rejects('X) PLATE TECTONICS', 'photosynthesis', { question: MC_QUESTION });
      rejects('X) PLATE TECTONICS', 'Water', { question: MC_QUESTION });
    });
    mocha.it('rejects a single shared word from a multi-word choice', () => {
      rejects('X) PLATE TECTONICS', 'plate', { question: MC_QUESTION });
    });
    mocha.it('accepts a letter when the answerline has only the choice text', () => {
      accepts('PLATE TECTONICS', 'X', { question: MC_QUESTION });
      rejects('PLATE TECTONICS', 'Y', { question: MC_QUESTION });
    });
    mocha.it('accepts a choice written as letter plus text', () => {
      accepts('X) PLATE TECTONICS', 'X) Plate tectonics', { question: MC_QUESTION });
      accepts('X) PLATE TECTONICS', 'x) plate tectonics', { question: MC_QUESTION });
      accepts('X) PLATE TECTONICS', 'X Plate tectonics', { question: MC_QUESTION });
      rejects('X) PLATE TECTONICS', 'X) Osmosis', { question: MC_QUESTION });
      rejects('X) PLATE TECTONICS', 'W) Plate tectonics', { question: MC_QUESTION });
    });
    mocha.it('understands (W) style choices', () => {
      const question = 'Which gas do plants take in for photosynthesis? (W) Oxygen (X) Nitrogen (Y) Carbon dioxide (Z) Argon';
      accepts('Y', 'Y', { question });
      accepts('Y', 'carbon dioxide', { question });
      rejects('Y', 'oxygen', { question });
    });
    mocha.it('reads dash and em-dash choice separators in the answerline', () => {
      const question = 'The symbiotic relationship between sea anemones and shrimp is an example of ( W) mutualism. ( X) parasitism. ( Y) commensalism. ( Z) predation.';
      accepts('Y-- COMMENSALISM', 'Y', { question });
      accepts('Y-- COMMENSALISM', 'commensalism', { question });
      rejects('Y-- COMMENSALISM', 'X', { question });
      accepts('X—PARASITISM', 'X', { question });
      rejects('X—PARASITISM', 'Y', { question });
    });
    mocha.it('accepts a multiple-choice accept synonym and related text forms', () => {
      const question = 'Which of the following is the common name for the following compound: toluene with a chlorine molecule on the third carbon W) chlorotoluene X) o-chlorotoluene Y) m-chlorotoluene Z) p-chlorotoluene';
      const answerline = 'Y) m-CHLOROTOLUENE (ACCEPT: META-CHLOROTOLUENE)';
      accepts(answerline, 'META-CHLOROTOLUENE', { question });
      accepts(answerline, 'meta chlorotoluene', { question });
      accepts(answerline, 'Y) META-CHLOROTOLUENE', { question });
      accepts(answerline, 'm-chlorotoluene', { question });
      accepts(answerline, 'the m-chlorotoluene', { question });
      accepts(answerline, 'META-CHLOROTOLUENE', { question, gradingMode: 'strict' });
    });
    mocha.it('rejects a different choice even when its text is close', () => {
      const question = 'Which of the following is the common name for the following compound: toluene with a chlorine molecule on the third carbon W) chlorotoluene X) o-chlorotoluene Y) m-chlorotoluene Z) p-chlorotoluene';
      const answerline = 'Y) m-CHLOROTOLUENE (ACCEPT: META-CHLOROTOLUENE)';
      for (const wrong of ['X', 'Z', 'W', 'o-chlorotoluene', 'p-chlorotoluene', 'chlorotoluene', 'the p-chlorotoluene', 'Y) p-chlorotoluene', 'benzene', 'Y) nonsense']) {
        rejects(answerline, wrong, { question });
      }
    });
    mocha.it('uses shared article and number matching for multiple-choice text', () => {
      const articleQuestion = 'Which electrode is positive in an electrolytic cell? W) The anode X) The cathode Y) A membrane Z) An ion';
      accepts('X) THE CATHODE', 'cathode', { question: articleQuestion });
      accepts('X) THE CATHODE', 'The cathode', { question: articleQuestion });
      rejects('X) THE CATHODE', 'the anode', { question: articleQuestion });
      const numberQuestion = 'Which number is the largest? W) 25.1 X) 44.8 Y) 31.0 Z) 47.3';
      accepts('Y) 31.0 (accept 31)', '31', { question: numberQuestion });
      accepts('Y) 31.0 (accept 31)', 'thirty-one', { question: numberQuestion });
      rejects('Y) 31.0 (accept 31)', '44.8', { question: numberQuestion });
    });
  });

  mocha.describe('computation and numeric answers', () => {
    mocha.it('compares fractions, decimals and percentages by value', () => {
      accepts('1/2', '0.5');
      accepts('0.5', '1/2');
      accepts('0.5', '50%');
      accepts('50', '50%');
      accepts('3/4', '0.75');
    });
    mocha.it('accepts number words', () => {
      accepts('25', 'twenty five');
      accepts('25', 'twenty-five');
      accepts('twenty-five', '25');
      accepts('16', 'sixteen');
      accepts('-5', 'negative five');
    });
    mocha.it('accepts fraction words', () => {
      accepts('1/2', 'one half');
      accepts('3/4', 'three quarters');
      accepts('2/3', 'two thirds');
      accepts('1 1/2', 'one and a half');
      accepts('0.5', 'half');
      accepts('1.5', 'one and a half');
    });
    mocha.it('handles mixed numbers and scientific notation', () => {
      accepts('2 1/2', '2.5');
      accepts('2.5 × 10^3', '2500');
      accepts('3.0 x 10^8', '300000000');
      accepts('6.02e23', '6.02 × 10^23');
    });
    mocha.it('treats units as optional', () => {
      accepts('12 N', '12');
      accepts('9.8 m/s^2', '9.8');
      accepts('12 N', '12 newtons');
      accepts('25 hours', 'twenty five');
      rejects('12 N', '13');
      rejects('12 N', '12 joules');
    });
    mocha.it('matches unit short forms and full names, and keeps different quantities apart', () => {
      accepts('14 atomic mass units', '14');
      accepts('14 atomic mass units', '14 amu');
      accepts('14 atomic mass units', '14 u');
      accepts('14 atomic mass units', '14 Da');
      accepts('14 atomic mass units', '14 dalton');
      accepts('14 atomic mass units', '14 daltons');
      accepts('14 amu', '14 atomic mass unit');
      accepts('50 meters per second', '50 m/s');
      accepts('50 meters per second', '50 m s^-1');
      accepts('50 m/s', '50 meters per second');
      accepts('14 C', '14 coulombs');
      accepts('14 degrees C', '14 °C');
      accepts('14 M', '14 molar');
      accepts('14 M', '14 mol/L');
      accepts('14 kg', '14 kilograms');
      rejects('14 atomic mass units', '14 g');
      rejects('14 kg', '14 g');
      rejects('14 g', '14 kg');
      rejects('14 M', '14 m');
      rejects('14 C', '14 degrees C');
      rejects('14', '14 g');
    });
    mocha.it('does not accept a rounded or wrong number', () => {
      rejects('25', 'twenty six');
      rejects('25', '52');
      rejects('3.14', '3.1');
      rejects('1/2', '1/3');
      rejects('0.5', '0.51');
      rejects('100', '10');
      rejects('TWO', 'TWO POINT');
      rejects('THREE', 'FOUR');
    });
    mocha.it('rejects a sign flip, including a signed zero', () => {
      rejects('-5', '5');
      rejects('5', '-5');
      rejects('+3', '-3');
      rejects('NEGATIVE TWO', 'POSITIVE TWO');
      rejects('POSITIVE TWO', 'NEGATIVE TWO');
      rejects('ZERO', 'NEGATIVE ZERO');
      rejects('ZERO', '-0');
      rejects('NEGATIVE TWO', 'TWO');
    });
    mocha.it('rejects a bare part of a multi-word numeric answer', () => {
      rejects('ONE HALF', 'HALF');
      rejects('ONE HALF (Accept: 2, 1:2, 2:1)', 'HALF');
      rejects('ONE HALF (Accept: 2, 1:2, 2:1)', 'half');
      rejects('NEGATIVE TWO', 'NEGATIVE');
      rejects('NEGATIVE TWO', 'negative');
      rejects('NEGATIVE FIVE', 'NEGATIVE');
      accepts('0.5', 'half');
      accepts('1/2', 'one half');
      accepts('NEGATIVE TWO', '-2');
      accepts('ONE HALF (Accept: 2, 1:2, 2:1)', '0.5');
      accepts('10 METERS', '10');
    });
    mocha.it('rejects singular/plural pairs that are different words', () => {
      for (const [a, b] of [
        ['GLASS', 'GLASSES'], ['SPECIE', 'SPECIES'], ['GOOD', 'GOODS'], ['AIR', 'AIRS'],
        ['CUSTOM', 'CUSTOMS'], ['CONTENT', 'CONTENTS'], ['MEAN', 'MEANS'],
        ['MANNER', 'MANNERS'], ['ARM', 'ARMS'], ['PAPER', 'PAPERS'], ['WOOD', 'WOODS']
      ]) {
        rejects(a, b);
        rejects(b, a);
      }
      accepts('SECOND', 'SECONDS');
    });
    mocha.it('rejects an answer that only shares a substring with the answer', () => {
      for (const [a, g] of [
        ['PLATE TECTONICS', 'PLATE'], ['PLATE TECTONICS', 'TECTONICS'], ['PLATE TECTONICS', 'TECTONIC'],
        ['CARBON DIOXIDE', 'CARBON'], ['CARBON DIOXIDE', 'DIOXIDE'], ['CARBON DIOXIDE', 'OXIDE'], ['CARBON DIOXIDE', 'CARB'],
        ['PHOTOSYNTHESIS', 'PHOTO'], ['PHOTOSYNTHESIS', 'SYNTHESIS'], ['PHOTOSYNTHESIS', 'PHOTOSYNTHES'],
        ['ELECTRONEGATIVITY', 'ELECTRONS'], ['ELECTRONEGATIVITY', 'ELECTRON'], ['ELECTRONEGATIVITY', 'NEGATIVITY'],
        ['SULFURIC ACID', 'SULFURIC'], ['SULFURIC ACID', 'SULFUR'], ['SULFURIC ACID', 'ACID'],
        ['BIOLUMINESCENT ANIMALS (ACCEPT: BIOLUMINESCENCE)', 'BIOLUMINESCENT']
      ]) rejects(a, g);
    });
  });

  mocha.describe('typing tolerance for equivalent answers', () => {
    mocha.it('accepts leading articles and rejects a different answer', () => {
      accepts('MITOCHONDRIA', 'the mitochondria');
      accepts('MITOCHONDRIA', 'a mitochondria');
      accepts('AMPERE', 'an ampere');
      rejects('MITOCHONDRIA', 'the chloroplast');
    });
    mocha.it('ignores hyphens, spaces and trailing punctuation', () => {
      for (const given of ['x-ray', 'xray', 'x ray', 'x-ray.', 'x-ray,']) accepts('X-RAY', given);
      for (const given of ['non-metal', 'nonmetal', 'non metal', 'nonmetal,']) accepts('NON-METAL', given);
      for (const given of ['N-type', 'n type', 'n-type.']) accepts('N-TYPE', given);
      rejects('X-RAY', 'ray');
      rejects('NON-METAL', 'metal');
      rejects('N-TYPE', 'n type material');
    });
    mocha.it('matches numbers in words and digits but keeps bare parts wrong', () => {
      accepts('TWO', 'two');
      accepts('TWO', '2');
      accepts('ONE HALF', 'one half');
      accepts('ONE HALF', '1/2');
      accepts('NEGATIVE TWO', 'negative two');
      accepts('NEGATIVE TWO', '-2');
      rejects('ONE HALF', 'half');
      rejects('NEGATIVE TWO', 'negative');
      rejects('NEGATIVE TWO', '2');
      rejects('TWO WINGS', 'two');
    });
    mocha.it('matches spelled units, powers, roots and percent forms', () => {
      for (const given of ['50 meters per second squared', '50 m/s^2', '50 m s^-2', '50 m/s/s']) {
        accepts('50 METERS PER SECOND SQUARED', given);
      }
      accepts('x^2', 'x squared');
      accepts('x squared', 'x^2');
      accepts('10^-6', 'ten to the minus six');
      accepts('10^-6', '1e-6');
      accepts('SQUARE ROOT OF 2', 'sqrt(2)');
      accepts('SQUARE ROOT OF 2', '√2');
      accepts('√2', 'square root of 2');
      accepts('20%', '20 per cent');
      accepts('20%', '20 percent');
      rejects('50 METERS PER SECOND SQUARED', '50 m/s');
      rejects('50 METERS PER SECOND SQUARED', '50 m/s^3');
      rejects('x^2', 'x^3');
      rejects('10^-6', 'ten to the minus five');
      rejects('10^-6', '1e-5');
      rejects('SQUARE ROOT OF 2', 'sqrt(3)');
      rejects('SQUARE ROOT OF 2', '2');
      rejects('20%', '21%');
    });
    mocha.it('matches word lists in any order and rejects partial or wrong lists', () => {
      accepts('SODIUM, POTASSIUM', 'sodium, potassium');
      accepts('SODIUM, POTASSIUM', 'potassium and sodium');
      accepts('SODIUM, POTASSIUM', 'potassium, sodium');
      accepts('MARS AND JUPITER', 'JUPITER AND MARS');
      rejects('SODIUM, POTASSIUM', 'sodium');
      rejects('SODIUM, POTASSIUM', 'potassium');
      rejects('SODIUM, POTASSIUM', 'sodium and calcium');
      rejects('1 AND 2', '2, 1');
      rejects('D, B, A, C', 'B, D, A, C');
      rejects('RESPIRATION AND PHOTOSYNTHESIS (IN THIS ORDER)', 'PHOTOSYNTHESIS AND RESPIRATION');
    });
  });

  mocha.describe('chemical formulas and scientific text', () => {
    mocha.it('ignores subscripts and spacing in formulas', () => {
      accepts('H2SO4', 'H2SO4');
      accepts('H2SO4', 'h2so4');
      accepts('H2SO4', 'H₂SO₄');
      accepts('Ca(OH)2', 'Ca(OH)2');
      accepts('Ca(OH)2', 'Ca(oh)2');
    });
    mocha.it('rejects a different formula', () => {
      rejects('H2SO4', 'H2SO3');
      rejects('Ca(OH)2', 'CaO2H2');
    });
    mocha.it('accepts exact short answers case-insensitively', () => {
      accepts('TUNGSTEN', 'tungsten');
      accepts('Deoxyribonucleic acid', 'deoxyribonucleic acid');
    });
    mocha.it('tolerates small spelling slips on longer words', () => {
      accepts('MITOCHONDRIA', 'mitochondira');
      accepts('Photosynthesis', 'photosynthesis');
    });
    mocha.it('does not accept one shared word of a multi-word answer', () => {
      rejects('Plate tectonics', 'plate');
      rejects('Sodium chloride', 'sodium');
    });
    mocha.it('accepts missing spaces between words', () => {
      accepts('Photosynthesis', 'photo synthesis');
    });
    mocha.it('accepts diacritics typed without accents', () => {
      accepts('Schrödinger', 'Schrodinger');
    });
  });

  mocha.describe('answerline directives and lists', () => {
    mocha.it('accepts slash alternatives', () => {
      accepts('basalt / granite', 'granite');
      accepts('basalt / granite', 'basalt');
      accepts('Deoxyribonucleic acid / DNA', 'DNA');
    });
    mocha.it('prompts on a prompt directive, including a single letter', () => {
      const res = checkAnswer('Sulfur [prompt on S]', 'S');
      assert.equal(res.directive, 'prompt');
      assert.equal(res.directedPrompt, 'S');
      accepts('Sulfur [prompt on S]', 'sulfur');
    });
    mocha.it('accepts parenthetical accept aliases and standalone alternates', () => {
      accepts('Tungsten (accept wolfram)', 'wolfram');
      accepts('Tungsten (accept wolfram)', 'Tungsten');
      accepts('MITOCHONDRIA (ACCEPT MITOCHONDRION)', 'mitochondrion');
      accepts('Sodium chloride (NaCl)', 'NaCl');
      accepts('Sodium chloride (NaCl)', 'sodium chloride');
      const prompt = checkAnswer('Romulus (prompt on twins)', 'twins');
      assert.equal(prompt.directive, 'prompt');
      assert.equal(prompt.directedPrompt, 'twins');
    });
    mocha.it('rejects a do-not-accept directive', () => {
      rejects('Sulfur [do not accept oxygen]', 'oxygen');
      accepts('Sulfur [do not accept oxygen]', 'sulfur');
    });
    mocha.it('uses prompt and reject lists from the API', () => {
      const options = {
        acceptedAnswers: ['Ides of March', 'March 15'],
        promptAnswers: ['March'],
        rejectAnswers: ['May']
      };
      const prompt = checkAnswer('Ides of March / March 15 [prompt on March]', 'march', options);
      assert.equal(prompt.directive, 'prompt');
      assert.notEqual(checkAnswer('Ides of March / March 15', 'May', options).directive, 'accept');
      assert.equal(checkAnswer('Ides of March / March 15', 'march 15', options).directive, 'accept');
    });
    mocha.it('lists the index of the matched accepted answer', () => {
      const options = { acceptedAnswers: ['Basalt', 'Granite'] };
      const res = checkAnswer('Basalt / Granite', 'granite', options);
      assert.equal(res.directive, 'accept');
      assert.equal(res.matchedIndex, 1);
    });
    mocha.it('rejects an answer that is not listed', () => {
      const res = checkAnswer('Basalt', 'limestone', { acceptedAnswers: ['Basalt'] });
      assert.equal(res.directive, 'reject');
      assert.equal(res.matchedIndex, undefined);
    });
    mocha.it('rejects an explicitly rejected listed answer', () => {
      const options = { acceptedAnswers: ['Mitochondria'], rejectAnswers: ['Chloroplast'] };
      assert.equal(checkAnswer('Mitochondria', 'chloroplast', options).directive, 'reject');
      assert.equal(checkAnswer('Mitochondria', 'mitochondria', options).directive, 'accept');
    });
    mocha.it('accepts typed pi and square-root forms for symbolic answers', () => {
      for (const given of ['4π/15', '4 pi/15', '4*pi/15', '4pi/15', '4 pi / 15']) accepts('4π/15', given);
      accepts('2π/3', '2pi/3');
      accepts('5π/6', '5pi/6');
      accepts('π/6', 'pi/6');
      accepts('-√2/2', '-sqrt(2)/2');
      accepts('5√3', '5sqrt(3)');
      accepts('64√2', '64sqrt(2)');
      accepts('√74', 'sqrt74');
      for (const given of ['5√3', '5sqrt(3)', '5 sqrt 3', '5sqrt3']) accepts('5√3', given);
      rejects('2π/3', '5pi/6');
      rejects('5√3', '3sqrt(5)');
    });
    mocha.it('rejects an answer that drops pi or square root', () => {
      for (const given of ['4/15', '4 / 15', '15/4']) rejects('4π/15', given);
      rejects('9π', '9');
      rejects('π/3', '1/3');
      for (const given of ['5*3', '5 3', '15', '53']) rejects('5√3', given);
      rejects('√74', '74');
      rejects('5 + √33', '5 + 33');
      rejects('RADIUS = √31 AND CENTER = (4, -9)', 'RADIUS = 31 AND CENTER = (4, -9)');
    });
    mocha.it('keeps a minus sign before pi or square root', () => {
      for (const given of ['-π/4', '-pi/4', '- pi/4']) accepts('-π/4', given);
      for (const given of ['π/4', 'pi/4', '/4']) rejects('-π/4', given);
      for (const given of ['-√2/2', '-sqrt(2)/2']) accepts('-√2/2', given);
      for (const given of ['√2/2', 'sqrt(2)/2']) rejects('-√2/2', given);
      rejects('-π', 'π');
      rejects('-√3', '√3');
    });
    mocha.it('does not drop scientific e and keeps percent and unit tolerance', () => {
      accepts('e^2', 'e^2');
      rejects('e^2', '2');
      accepts('2.7 × 10^8', '2.7e8');
      rejects('2e3', '23');
      accepts('50%', '50');
      accepts('50%', '0.5');
      rejects('50%', '5%');
      accepts('6 mol', '6');
      rejects('6 mol', '6 J');
      accepts('6 J', '6');
      rejects('6 J', '6 kJ');
      accepts('6 m/s', '6');
      rejects('6 m/s', '6 m');
      rejects('6 m/s', '6 s');
    });
    mocha.it('accepts uppercase M in compound units and rejects a bare Roman part', () => {
      accepts('4 m/s2', '4 M/S2');
      accepts('14 M', '14 molar');
      rejects('14 METERS', '14 M');
      rejects('Quadrant III (ACCEPT: 3)', 'III');
      accepts('Quadrant III (ACCEPT: 3)', '3');
      accepts('Quadrant III (ACCEPT: 3)', 'Quadrant III');
    });
  });
});
