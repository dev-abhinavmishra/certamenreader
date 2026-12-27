import { bonuses, tossups, questionReports } from './collections.js';
import { findReportedQuestion, reportMetadata } from './question-report-context.js';

/**
 * Report question with given id to the database.
 * @param {string} _id - the id of the question to report
 * @param {string | string[]} reason - the reason or reasons for reporting
 * @param {string} description - a description of the problem
 * @param {boolean} [verbose=true] - whether to log the result to the console
 * @param {{ reporter?: string, setName?: string, round?: string, packetNumber?: number, kind?: string }} [context]
 * @returns {Promise<boolean>} true if successful, false otherwise.
 */
async function reportQuestion (_id, reason, description, verbose = true, context = {}) {
  const reasons = (Array.isArray(reason) ? reason : [reason]).filter(Boolean);
  if (reasons.length === 0) return false;

  const ref = await findReportedQuestion(_id);
  const metadata = reportMetadata(ref, context);
  const created = new Date();
  const reports = reasons.map(reason => ({
    reason,
    description,
    ...metadata
  }));

  await questionReports.insertMany(reports.map(report => ({
    questionID: _id,
    reason: report.reason,
    description: report.description,
    kind: report.kind,
    setName: report.setName || null,
    packetNumber: report.packetNumber,
    round: report.round,
    questionNumber: report.questionNumber,
    reporter: report.reporter,
    createdAt: created
  })));

  // Built-in questions are not in MongoDB, so there is no inline copy to add.
  if (ref?.dbId) {
    const inline = reports.map(report => ({
      reason: report.reason,
      description: report.description,
      kind: report.kind,
      reporter: report.reporter,
      createdAt: created
    }));
    const collection = ref.type === 'bonus' ? bonuses : tossups;
    await collection.updateOne(
      { _id: ref.dbId },
      { $push: { reports: { $each: inline } } }
    );
  }

  if (verbose) {
    console.log('Reported question with id ' + _id);
  }

  return true;
}

export default reportQuestion;
