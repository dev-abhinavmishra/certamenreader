import { accountInfo, certamenreader } from '../databases.js';

const sets = certamenreader.collection('sets');
const packets = certamenreader.collection('packets');
const tossups = certamenreader.collection('tossups');
const bonuses = certamenreader.collection('bonuses');
const questionReports = certamenreader.collection('questionReports');

const tossupData = accountInfo.collection('tossup-data');
const bonusData = accountInfo.collection('bonus-data');

// The questions are looked up by set and packet on almost every request.
// Building these takes a second or two, once, and doesn't block reads.
tossups.createIndex({ 'set.name': 1, 'packet.number': 1, number: 1 }).catch(() => {});
tossups.createIndex({ 'packet._id': 1, number: 1 }).catch(() => {});
bonuses.createIndex({ 'set.name': 1, 'packet.number': 1, tossupNumber: 1 }).catch(() => {});
bonuses.createIndex({ 'packet._id': 1, number: 1 }).catch(() => {});
packets.createIndex({ 'set.name': 1, number: 1 }).catch(() => {});
sets.createIndex({ name: 1 }).catch(() => {});

export {
  sets,
  packets,
  tossups,
  bonuses,
  tossupData,
  bonusData,
  questionReports
};
