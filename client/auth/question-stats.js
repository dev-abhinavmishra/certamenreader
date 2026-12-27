import account from '../accounts.js';

export default class questionStats {
  static recordPresence () {
    fetch('/auth/question-stats/presence', { method: 'POST' }).catch(() => {});
  }

  static recordBonus (bonus, pointsPerPart, multiplayer = false) {
    fetch('/auth/question-stats/record-bonus', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bonus, pointsPerPart, multiplayer })
    }).then(response => {
      if (response.status === 401) {
        account.deleteUsername();
        throw new Error('Unauthenticated');
      }
    });
  }

  static async recordTossup (tossup, isCorrect, pointValue, celerity, multiplayer, buzzpointIndex, givenAnswer) {
    const response = await fetch('/auth/question-stats/record-tossup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tossup, isCorrect, pointValue, celerity, multiplayer, buzzpointIndex, givenAnswer })
    });
    if (response.status === 401) {
      account.deleteUsername();
      return null;
    }
    if (!response.ok) return null;
    try {
      return await response.json();
    } catch {
      return null;
    }
  }
}
