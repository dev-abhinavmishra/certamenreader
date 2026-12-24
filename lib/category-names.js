// Short names the question bank used before the current categories. A few old
// plays still carry them, so they count under the category they became.
const RENAMED = { History: 'Roman History', Literature: 'Latin Literature' };

/** Every stored name that counts as this category. */
export function namesOf (category) {
  return [category, ...Object.keys(RENAMED).filter(old => RENAMED[old] === category)];
}

/** The MongoDB expression to group plays by: a stored field, with old category names merged in. */
export function groupKey (field) {
  if (field !== 'category') return '$' + field;
  return {
    $switch: {
      branches: Object.entries(RENAMED).map(([old, name]) => ({ case: { $eq: ['$category', old] }, then: name })),
      default: '$category'
    }
  };
}
