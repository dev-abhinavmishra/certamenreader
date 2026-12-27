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

class Collection {
  docs = [];

  async createIndex () {}

  async insertOne (doc) {
    const _id = doc._id ?? new ObjectId();
    this.docs.push({ ...doc, _id });
    return { insertedId: _id };
  }

  find (filter = {}) { return { toArray: async () => this.docs.filter(doc => matches(doc, filter)).map(doc => ({ ...doc })) }; }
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
