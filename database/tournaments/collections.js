import { certamenreader } from '../databases.js';

const tournaments = certamenreader.collection('tournaments');
const tournamentEntries = certamenreader.collection('tournamentEntries');
const tournamentAttempts = certamenreader.collection('tournamentAttempts');
// Team tournaments: teams, the people on them (by email, linked to an account
// when someone signs in with that email) and the rooms each round is played in.
const tournamentTeams = certamenreader.collection('tournamentTeams');
const tournamentRoster = certamenreader.collection('tournamentRoster');
const tournamentMatches = certamenreader.collection('tournamentMatches');

tournaments.createIndex({ organizer: 1 }).catch(() => {});
// One entry per player per tournament, and one attempt per player per round:
// the unique indexes are what make "one attempt" hold even if two begins race.
tournamentEntries.createIndex({ tournamentId: 1, username: 1 }, { unique: true }).catch(() => {});
tournamentEntries.createIndex({ username: 1 }).catch(() => {});
tournamentAttempts.createIndex({ tournamentId: 1, roundId: 1, username: 1 }, { unique: true }).catch(() => {});
// Team names and roster emails are unique within a tournament; these indexes
// are what keep two imports running at once from creating duplicates.
tournamentTeams.createIndex({ tournamentId: 1, nameKey: 1 }, { unique: true }).catch(() => {});
tournamentRoster.createIndex({ tournamentId: 1, emailKey: 1 }, { unique: true }).catch(() => {});
tournamentRoster.createIndex({ teamId: 1 }).catch(() => {});
tournamentRoster.createIndex({ username: 1 }).catch(() => {});
tournamentRoster.createIndex({ emailKey: 1 }).catch(() => {});
tournamentMatches.createIndex({ tournamentId: 1, roundId: 1 }).catch(() => {});

export {
  tournaments,
  tournamentEntries,
  tournamentAttempts,
  tournamentTeams,
  tournamentRoster,
  tournamentMatches
};
