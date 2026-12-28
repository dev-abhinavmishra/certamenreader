// An in-memory stand-in for database/databases.js: just enough of the MongoDB
// driver for the account code. use-fake-database.js swaps it in.

import { ObjectId } from 'mongodb';

const isId = value => value instanceof ObjectId;
const same = (a, b) => (isId(a) || isId(b) ? String(a) === String(b) : a === b);
const at = (doc, path) => path.split('.').reduce((value, key) => value?.[key], doc);

const OPERATORS = {
  $exists: (value, wanted) => (value !== undefined) === wanted,
  $in: (value, wanted) => {
    if (!Array.isArray(wanted)) return false;
    const values = Array.isArray(value) ? value : [value];
    return values.some(item => wanted.some(candidate => same(item, candidate)));
  },
  $lte: (value, limit) => value !== undefined && value <= limit,
  $ne: (value, other) => !same(value, other)
};

function matches (doc, filter) {
  return Object.entries(filter).every(([path, wanted]) => {
    if (path === '$or') return wanted.some(sub => matches(doc, sub));
    const value = at(doc, path);
    if (wanted === null || typeof wanted !== 'object' || isId(wanted)) {
      return Array.isArray(value) ? value.includes(wanted) : same(value, wanted);
    }
    return Object.entries(wanted).every(([operator, operand]) => {
      if (operator === '$options') return true;
      if (operator === '$regex') return new RegExp(operand, wanted.$options || '').test(String(value ?? ''));
      if (!OPERATORS[operator]) throw new Error(`fake database: ${operator} is not supported`);
      return OPERATORS[operator](value, operand);
    });
  });
}

function change (doc, { $set = {}, $unset = {}, $max = {}, ...rest }) {
  if (Object.keys(rest).length) throw new Error(`fake database: ${Object.keys(rest)} is not supported`);
  Object.assign(doc, $set, $max);
  for (const key of Object.keys($unset)) delete doc[key];
}

function evalExpr (expr, doc) {
  if (expr && typeof expr === 'object') {
    if ('$literal' in expr) return expr.$literal;
    if ('$cond' in expr) return evalExpr(expr.$cond[0], doc) ? evalExpr(expr.$cond[1], doc) : evalExpr(expr.$cond[2], doc);
    if ('$regexMatch' in expr) {
      const { input, regex, options = '' } = expr.$regexMatch;
      return new RegExp(regex, options).test(String(evalExpr(input, doc) ?? ''));
    }
  }
  if (typeof expr === 'string' && expr.startsWith('$')) return at(doc, expr.slice(1));
  return expr;
}

function compareValues (a, b) {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function sortDocs (docs, spec) {
  const entries = Object.entries(spec);
  return docs.sort((a, b) => {
    for (const [key, direction] of entries) {
      const cmp = compareValues(a[key], b[key]);
      if (cmp !== 0) return direction < 0 ? -cmp : cmp;
    }
    return 0;
  });
}

class Collection {
  docs = [];

  async createIndex () {}

  async insertOne (doc) {
    const _id = doc._id ?? new ObjectId();
    this.docs.push({ ...doc, _id });
    return { insertedId: _id };
  }

  find (filter = {}) { return { toArray: async () => this.docs.filter(doc => matches(doc, filter)).map(doc => ({ ...doc })) }; }
  aggregate (pipeline = []) {
    return {
      toArray: async () => {
        let docs = this.docs.map(doc => ({ ...doc }));
        for (const stage of pipeline) {
          if (stage.$match) {
            docs = docs.filter(doc => matches(doc, stage.$match));
          } else if (stage.$addFields) {
            docs = docs.map(doc => {
              const next = { ...doc };
              for (const [key, expr] of Object.entries(stage.$addFields)) next[key] = evalExpr(expr, doc);
              return next;
            });
          } else if (stage.$sort) {
            docs = sortDocs(docs, stage.$sort);
          } else if (stage.$project) {
            const includeKeys = Object.entries(stage.$project).filter(([, value]) => value === 1 || value === true).map(([key]) => key);
            const excludeKeys = Object.entries(stage.$project).filter(([, value]) => value === 0 || value === false).map(([key]) => key);
            if (includeKeys.length) {
              docs = docs.map(doc => Object.fromEntries(includeKeys.filter(key => key in doc).map(key => [key, doc[key]])));
            } else {
              docs = docs.map(doc => {
                const next = { ...doc };
                for (const key of excludeKeys) delete next[key];
                return next;
              });
            }
          } else if (stage.$skip) {
            docs = docs.slice(stage.$skip);
          } else if (stage.$limit) {
            docs = docs.slice(0, stage.$limit);
          } else {
            throw new Error(`fake database: aggregate stage ${Object.keys(stage)} is not supported`);
          }
        }
        return docs;
      }
    };
  }

  async insertMany (docs) {
    for (const doc of docs) await this.insertOne(doc);
  }

  async findOne (filter) { return (await this.find(filter).toArray())[0] ?? null; }
  async distinct (field) {
    return [...new Set(this.docs.map(doc => at(doc, field)).filter(value => value !== undefined))];
  }

  async findOneAndUpdate (filter, update) {
    const value = await this.findOne(filter);
    await this.updateOne(filter, update);
    return { value };
  }

  async updateOne (filter, update) {
    const doc = this.docs.find(doc => matches(doc, filter));
    if (doc) change(doc, update);
    return { matchedCount: doc ? 1 : 0 };
  }

  async deleteMany (filter) { this.docs = this.docs.filter(doc => !matches(doc, filter)); }
  async deleteOne (filter) {
    const doc = this.docs.find(doc => matches(doc, filter));
    this.docs = this.docs.filter(other => other !== doc);
  }
}

function database () {
  const collections = new Map();
  return {
    collection (name) {
      if (!collections.has(name)) collections.set(name, new Collection());
      return collections.get(name);
    }
  };
}

export const accountInfo = database();
export const sciencebowlreader = database();
