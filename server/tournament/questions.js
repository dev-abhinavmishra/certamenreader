// Turns a packet's tossup and bonus documents into the questions a round
// session reads. The result holds answerlines and full text, so it lives only
// in server memory and is never sent or logged.

import { plainQuestionText, splitWords } from './logic.js';

const listAt = (list, i) => Array.isArray(list) && Array.isArray(list[i]) ? list[i] : undefined;
const listOf = list => Array.isArray(list) ? list : undefined;

/**
 * Pairs each tossup with its boni the way the round reader does
 * (client/database/round.js): a bonus belongs to the tossup whose number is
 * its tossupNumber (older imports only carry number). Each bonus part becomes
 * one bonus question, in bonus order then part order.
 * @param {object[]} tossups - the packet's tossups
 * @param {object[]} bonuses - the packet's bonuses
 * @returns {object[]} [{ tossupId, number, words, answer, category, acceptedAnswers, promptAnswers, rejectAnswers, boni: [{ words, answer, ... }] }]
 */
export function buildRoundQuestions (tossups, bonuses) {
  const boniByTossup = new Map();
  const sortedBonuses = (bonuses ?? []).slice().sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  for (const bonus of sortedBonuses) {
    const key = bonus.tossupNumber ?? bonus.number;
    if (!boniByTossup.has(key)) boniByTossup.set(key, []);
    boniByTossup.get(key).push(bonus);
  }

  return (tossups ?? [])
    .slice()
    .sort((a, b) => (a.number ?? 0) - (b.number ?? 0))
    .map(tossup => {
      const text = tossup.question_sanitized ?? plainQuestionText(tossup.question);
      const boni = [];
      for (const bonus of boniByTossup.get(tossup.number) ?? []) {
        const parts = Array.isArray(bonus.parts) ? bonus.parts : [];
        parts.forEach((part, i) => {
          const leadin = i === 0 && bonus.leadin ? plainQuestionText(bonus.leadin) + ' ' : '';
          boni.push({
            words: splitWords(leadin + plainQuestionText(part)),
            answer: bonus.answers?.[i] ?? '',
            category: bonus.category,
            acceptedAnswers: listAt(bonus.acceptedAnswers, i),
            promptAnswers: listAt(bonus.promptAnswers, i),
            rejectAnswers: listAt(bonus.rejectAnswers, i)
          });
        });
      }
      return {
        tossupId: tossup._id,
        number: tossup.number,
        words: splitWords(plainQuestionText(text)),
        answer: tossup.answer ?? '',
        category: tossup.category,
        acceptedAnswers: listOf(tossup.acceptedAnswers),
        promptAnswers: listOf(tossup.promptAnswers),
        rejectAnswers: listOf(tossup.rejectAnswers),
        boni
      };
    })
    .filter(q => q.words.length > 0);
}
