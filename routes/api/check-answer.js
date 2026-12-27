import { Router } from 'express';
import checkAnswer from '../../lib/answer-checker.js';

const router = Router();

// The question's text only steers word–meaning answers; long ones are cut.
const MAX_QUESTION_LENGTH = 4000;

router.get('/', (req, res) => {
  const { answerline, givenAnswer, category, question } = req.query;
  const gradingMode = req.query.gradingMode === 'strict' ? 'strict' : 'regular';
  // acceptedAnswers / promptAnswers / rejectAnswers: JSON arrays, when the question's answers are split into a list.
  const list = name => {
    try {
      const value = req.query[name] ? JSON.parse(req.query[name]) : undefined;
      return Array.isArray(value) ? value : undefined;
    } catch {
      return undefined;
    }
  };
  res.header('Access-Control-Allow-Origin', '*');
  if (typeof givenAnswer !== 'string' || givenAnswer.trim() === '') {
    res.json({ directive: 'reject', directedPrompt: null });
    return;
  }
  const { directive, directedPrompt, matchedIndex } = checkAnswer(answerline, givenAnswer, {
    category: typeof category === 'string' ? category : undefined,
    question: typeof question === 'string' ? question.slice(0, MAX_QUESTION_LENGTH) : undefined,
    acceptedAnswers: list('acceptedAnswers'),
    promptAnswers: list('promptAnswers'),
    rejectAnswers: list('rejectAnswers'),
    gradingMode
  });
  res.json({ directive, directedPrompt, matchedIndex });
});

export default router;
