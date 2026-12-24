import { groupKey, namesOf } from '../lib/category-names.js';

import { assert } from 'chai';
import mocha from 'mocha';

mocha.describe('old category names', () => {
  mocha.it('count under the category they became', () => {
    assert.deepEqual(namesOf('Roman History'), ['Roman History', 'History']);
    assert.deepEqual(namesOf('Mythology'), ['Mythology']);
    const { $switch } = groupKey('category');
    assert.deepEqual($switch.branches[0], { case: { $eq: ['$category', 'History'] }, then: 'Roman History' });
    assert.equal($switch.default, '$category');
  });

  mocha.it('leave subcategories alone', () => {
    assert.equal(groupKey('subcategory'), '$subcategory');
  });
});
