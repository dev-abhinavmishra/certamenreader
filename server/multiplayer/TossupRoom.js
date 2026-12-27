import Player from './Player.js';
import { LEGACY_PERMANENT_ROOM_RENAMES, PERMANENT_ROOMS, ROOM_NAME_MAX_LENGTH } from './constants.js';

import RateLimit from '../RateLimit.js';

import { HEADER, ENDC, OKBLUE, OKGREEN } from '../../bcolors.js';
import { DEFAULT_MIN_YEAR, DEFAULT_MAX_YEAR } from '../../constants.js';
import getRandomTossups from '../../database/sciencebowlreader/get-random-tossups.js';
import getSet from '../../database/sciencebowlreader/get-set.js';
import getSetList from '../../database/sciencebowlreader/get-set-list.js';
import { getPacketNumbers } from '../../database/sciencebowlreader/get-num-packets.js';
import getAvailableLevels from '../../database/sciencebowlreader/get-available-levels.js';
import { isPrivateSetOwner, privateSetOwner } from '../../database/sciencebowlreader/set-privacy.js';

import { insertTokensIntoHTML } from '../../client/utilities/insert-tokens-into-html.js';
import { sanitizeRounds } from '../../client/utilities/rounds.js';
import { expandDifficultyFilter } from '../../client/utilities/levels.js';
import { TIMING, SCORING, typingSecondsForAnswer } from '../../client/utilities/science-bowl-rules.js';
import getBonusForTossup from '../../database/sciencebowlreader/get-bonus-for-tossup.js';
import { touchPlayerPresence } from '../../database/account-info/presence.js';

import checkAnswer from '../../lib/answer-checker.js';

import createDOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import isAppropriateString from '../moderation/is-appropriate-string.js';
import censorChat from '../moderation/censor-chat.js';
const window = new JSDOM('').window;
const DOMPurify = createDOMPurify(window);

const rateLimiter = new RateLimit(50, 1000);

const MAX_CHAT_LENGTH = 256;

/**
 * Everything one player has open in a room. Player ids come from the
 * signed-in account, so the same account in two tabs or on two devices is one
 * player; every one of its sockets gets every update, and the player only
 * leaves when the last one closes.
 */
class PlayerSockets {
  constructor () {
    this.open = new Set();
  }

  add (socket) {
    this.open.add(socket);
  }

  /** @returns how many sockets are still open */
  remove (socket) {
    this.open.delete(socket);
    return this.open.size;
  }

  send (message) {
    for (const socket of this.open) {
      if (socket.readyState === 1) socket.send(message);
    }
  }

  get size () {
    return this.open.size;
  }
}

const QuestionProgressEnum = Object.freeze({
  NOT_STARTED: 0,
  READING: 1,
  ANSWER_REVEALED: 2
});

function normalizeSetNames (value) {
  if (Array.isArray(value)) {
    return [
      ...new Set(value.map((name) => String(name || '').trim()).filter(Boolean))
    ];
  }
  const single = String(value || '').trim();
  return single ? [single] : [];
}

/**
 * Science Bowl toss-up scoring: +4 correct, 0 for an answer after the
 * question was fully read, and -4 for a wrong interrupt (which is how the
 * room records the 4-point penalty the other team receives).
 * @returns {Number} The number of points scored on a tossup.
 */
function scoreTossup ({ isCorrect, endOfQuestion }) {
  return isCorrect ? 4 : endOfQuestion ? 0 : -4;
}

export default class TossupRoom {
  constructor (
    name,
    isPermanent = false,
    categories = [],
    subcategories = [],
    alternateSubcategories = [],
    difficulties = null,
    setName = undefined
  ) {
    this.name = name;
    this.isPermanent = isPermanent;

    /**
     * @type {Object.<string, Player>}
     */
    this.players = {};
    /** @type {Object.<string, PlayerSockets>} players online, by userId */
    this.sockets = {};
    /**
     * @type {Object.<string, string | null>}
     * userId → username verified from the session cookie at connection time.
     * Used for authorization (private uploaded sets); the display username in
     * this.players is client-controlled and must not be trusted for that.
     */
    this.verifiedUsernames = {};

    this.timeoutID = null;
    // Bumped whenever reading stops for good (a new question, a reveal), so a
    // stray timer from an earlier question can never read on.
    this.readGeneration = 0;
    /**
     * @type {string | null}
     * The userId of the player who buzzed in.
     * We should ensure that buzzedIn is null before calling any readQuestion.
     */
    this.buzzedIn = null;
    this.buzzes = [];
    this.buzzpointIndices = [];
    this.liveAnswer = '';
    this.paused = false;
    this.queryingQuestion = false;
    this.questionNumber = 0;
    this.questionProgress = QuestionProgressEnum.NOT_STARTED;
    this.questionSplit = [];
    this.tossup = {};
    this.wordIndex = 0;

    this.randomQuestionCache = [];
    this.setCache = [];

    this.query = {
      difficulties: difficulties ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      minYear: DEFAULT_MIN_YEAR,
      maxYear: DEFAULT_MAX_YEAR,
      packetNumbers: [],
      setName: setName ?? '',
      setNames: setName ? [setName] : [],
      alternateSubcategories,
      categories,
      subcategories,
      rounds: [],
      reverse: true // used for `database.getSet`
    };

    this.settings = {
      lock: false,
      public: true,
      rebuzz: false,
      readingSpeed: 50,
      selectBySetName: false,
      skip: false,
      timer: true,
      gradingMode: 'regular'
    };

    this.rateLimitExceeded = new Set();

    this.timerInterval = null;
    this.timeRemaining = 0;
    this.timerPhase = 'idle';
    this.timerMax = 0;

    // Bonus state. A correct toss-up starts the linked bonus for the winner.
    this.currentBonus = null;
    this.bonusPhase = 'idle'; // idle | reading | answering | resolved
    this.bonusOwnerId = null;
    this.bonusOwnerName = '';
    this.bonusTeam = null;
    this.bonusSplit = [];
    this.bonusWordIndex = 0;
    this.bonusReadGeneration = 0;
    this.bonusResult = null;

    this.DEAD_TIME_LIMIT = 5; // Science Bowl lockout: seconds to buzz after the question is read
    this.ANSWER_TIME_LIMIT = 2; // Science Bowl answer window: seconds to begin the answer

    getSetList().then(({ setList }) => {
      this.setList = setList;
    });
  }

  /**
   * Runs a websocket handler so that an error in it, thrown or from a rejected
   * promise, is logged instead of stopping the server for every room.
   */
  safely (handler) {
    const failed = (err) => console.error(`room ${this.name}: message handler failed`, err);
    try {
      const result = handler();
      if (result && typeof result.catch === 'function') result.catch(failed);
    } catch (err) {
      failed(err);
    }
  }

  connection (socket, userId, username, verifiedUsername = null) {
    const isNew = !(userId in this.players);
    if (isNew) {
      this.createPlayer(userId);
    }
    this.verifiedUsernames[userId] = verifiedUsername;
    username = this.players[userId].updateUsername(username);
    this.players[userId].isOnline = true;

    console.log(
      `Connection in room ${HEADER}${
        this.name
      }${ENDC} - userId: ${OKBLUE}${userId}${ENDC}, username: ${OKBLUE}${username}${ENDC} - with settings ${OKGREEN}${Object.keys(
        this.settings
      )
        .map((key) => [key, this.settings[key]].join(': '))
        .join('; ')};${ENDC}`
    );
    socket.on('message', (message) => {
      // Over the limit: drop the message. (The check used to stop dropping
      // after the first one, which switched the limit off for that player.)
      if (rateLimiter(socket)) {
        if (!this.rateLimitExceeded.has(username)) {
          console.log(
            `Rate limit exceeded for ${OKBLUE}${username}${ENDC} in room ${HEADER}${this.name}${ENDC}`
          );
          this.rateLimitExceeded.add(username);
        }
        return;
      }

      try {
        message = JSON.parse(message);
      } catch (error) {
        return;
      }
      // Only a JSON object with a type is a message. Anything else (the text
      // "null", a number, a list) used to throw and stop the whole server.
      if (message === null || typeof message !== 'object' || Array.isArray(message) || typeof message.type !== 'string') {
        return;
      }
      if (message.type === 'set-name' || message.type === 'packet-number') {
        // Checking a set takes database calls, so these run one at a time, in the
        // order they were sent: the last choice wins. See also advanceQuestion.
        this.choosingSet = Promise.resolve(this.choosingSet)
          .then(() => this.message(userId, message))
          .catch(err => console.error(`room ${this.name}: message handler failed`, err));
        return;
      }

      this.safely(() => this.message(userId, message));
    });

    socket.on('close', () => {
      this.safely(() => {
        const stillOpen = this.sockets[userId]?.remove(socket) ?? 0;
        if (stillOpen > 0) return; // still in the room in another tab

        if (this.buzzedIn === userId) {
          this.giveAnswer(userId, '');
          this.buzzedIn = null;
        }

        return this.message(userId, {
          type: 'leave',
          userId,
          username
        });
      });
    });

    (this.sockets[userId] ??= new PlayerSockets()).add(socket);

    socket.send(
      JSON.stringify({
        type: 'connection-acknowledged',
        userId,

        isPermanent: this.isPermanent,

        players: this.players,

        canBuzz: this.settings.rebuzz || !this.buzzes.includes(userId),
        buzzedIn: this.buzzedIn,
        questionProgress: this.questionProgress,

        public: this.settings.public,
        readingSpeed: this.settings.readingSpeed,
        rebuzz: this.settings.rebuzz,
        selectBySetName: this.settings.selectBySetName,
        skip: this.settings.skip,
        timer: this.settings.timer,
        gradingMode: this.settings.gradingMode
      })
    );

    socket.send(
      JSON.stringify({
        type: 'connection-acknowledged-query',
        ...this.query
      })
    );

    // A question from a private upload is only shown to its owner.
    const hidden = this.tossup?.set?.private === true && this.tossup.set.owner !== verifiedUsername;
    socket.send(
      JSON.stringify({
        type: 'connection-acknowledged-tossup',
        tossup: hidden ? {} : this.tossup
      })
    );
    if (!hidden && this.bonusPhase !== 'idle' && this.currentBonus) {
      socket.send(
        JSON.stringify({
          type: 'bonus-state',
          phase: this.bonusPhase,
          ownerId: this.bonusOwnerId,
          ownerName: this.bonusOwnerName,
          team: this.bonusTeam,
          bonus: this.bonusMeta(),
          question: this.bonusSplit.slice(0, this.bonusWordIndex).join(' '),
          fullQuestion: this.bonusSplit.join(' '),
          result: this.bonusPhase === 'resolved' ? this.bonusResult : null
        })
      );
    }
    this.closePrivateSetIfShared();

    if (!hidden && this.questionProgress === QuestionProgressEnum.READING) {
      socket.send(
        JSON.stringify({
          type: 'update-question',
          word: this.questionSplit.slice(0, this.wordIndex).join(' ')
        })
      );
      if (this.timerInterval && this.timeRemaining > 0) {
        socket.send(
          JSON.stringify({
            type: 'timer-update',
            timeRemaining: this.timeRemaining,
            timerPhase: this.timerPhase,
            timerMax: this.timerMax
          })
        );
      }
    }

    if (
      !hidden &&
      this.questionProgress === QuestionProgressEnum.ANSWER_REVEALED &&
      this.tossup?.answer
    ) {
      socket.send(
        JSON.stringify({
          type: 'reveal-answer',
          question: insertTokensIntoHTML(
            this.tossup.question,
            this.tossup.question_sanitized,
            [this.buzzpointIndices],
            [' (#) ']
          ),
          answer: this.tossup.answer,
          acceptedAnswers: this.tossup.acceptedAnswers,
          matchedAnswerIndex: this.tossup.matchedAnswerIndex
        })
      );
    }

    this.sendSocketMessage({
      type: 'join',
      isNew,
      userId,
      username,
      user: this.players[userId]
    });
  }

  /** Only a verified signed-in account updates its own presence. */
  reportPresence (userId) {
    const username = this.verifiedUsernames?.[userId];
    if (username) touchPlayerPresence(username, 'room');
  }

  async message (userId, message) {
    const type = message.type || '';
    let allowedPacketNumbers;

    switch (type) {
      case 'buzz':
        this.buzz(userId);
        break;

      case 'change-username': {
        if (typeof message.username !== 'string') {
          break;
        }

        if (!isAppropriateString(message.username)) {
          this.sendPrivateMessage(userId, {
            type: 'force-username',
            username: this.players[userId].username,
            message:
              'Your username contains an inappropriate word, so it has been reverted.'
          });
          break;
        }

        const oldUsername = this.players[userId].username;
        const newUsername = this.players[userId].updateUsername(
          message.username
        );

        this.sendSocketMessage({
          type: 'change-username',
          userId,
          oldUsername,
          newUsername
        });
        break;
      }

      // Chat is open in every room. Banned words are starred out before the
      // message goes to anyone, including while it is being typed.
      case 'chat':
      case 'chat-live-update':
        if (typeof message.message !== 'string') {
          return;
        }

        this.sendSocketMessage({
          type,
          username: this.players[userId].username,
          message: censorChat(message.message.slice(0, MAX_CHAT_LENGTH)),
          userId
        });
        break;

      case 'clear-stats':
        this.players[userId].clearStats();
        this.sendSocketMessage({
          type: 'clear-stats',
          userId
        });
        break;

      case 'difficulties':
        if (
          message.value.some(
            (value) =>
              typeof value !== 'number' ||
              isNaN(value) ||
              value < 0 ||
              value > 10
          )
        ) {
          return;
        }

        this.sendSocketMessage({
          type: 'difficulties',
          username: this.players[userId].username,
          value: message.value
        });
        this.adjustQuery(['difficulties'], [message.value]);
        break;

      case 'give-answer':
        if (
          userId !== this.buzzedIn ||
          typeof message.givenAnswer !== 'string'
        ) {
          return;
        }

        this.giveAnswer(userId, message.givenAnswer);
        break;

      case 'give-bonus-answer':
        if (typeof message.givenAnswer !== 'string') {
          return;
        }

        this.giveBonusAnswer(userId, message.givenAnswer);
        break;

      case 'give-answer-live-update':
        if (userId !== this.buzzedIn || typeof message.message !== 'string') {
          return;
        }

        this.liveAnswer = message.message;
        this.sendSocketMessage({
          type: 'give-answer-live-update',
          username: this.players[userId].username,
          message: message.message
        });
        break;

      case 'leave':
        // Sent by the socket close handler once a player's last socket closes;
        // a 'leave' sent by a client that is still connected is ignored.
        if (this.sockets[userId]?.size) {
          return;
        }
        // this.deletePlayer(userId);  dont remove this comment
        this.players[userId].isOnline = false;
        delete this.sockets[userId];
        this.sendSocketMessage(message);
        break;

      case 'next':
      case 'skip':
      case 'start':
        this.next(userId, type);
        break;

      case 'packet-number':
        if (!this.query.setName) return;
        allowedPacketNumbers = await getPacketNumbers(this.query.setName);
        if (
          !Array.isArray(message.value) ||
          message.value.some(
            (value) =>
              typeof value !== 'number' ||
              !allowedPacketNumbers.includes(value)
          )
        ) { return; }

        message.value = [...new Set(message.value)].sort((a, b) => a - b);
        this.adjustQuery(['packetNumbers'], [message.value]);
        this.sendSocketMessage({
          type: 'packet-number',
          username: this.players[userId].username,
          value: this.query.packetNumbers
        });
        break;

      case 'pause':
        this.pause(userId, message.pausedTime);
        break;

      case 'reading-speed':
        if (isNaN(message.value) || message.value > 100 || message.value < 0) {
          return;
        }

        this.settings.readingSpeed = message.value;
        this.sendSocketMessage({
          type: 'reading-speed',
          username: this.players[userId].username,
          value: this.settings.readingSpeed
        });
        break;

      case 'set-name': {
        if (typeof message.value !== 'string') {
          return;
        }
        message.setNames = normalizeSetNames(message.setNames || message.value);
        // Allow empty selection to clear set names (switches to random mode).
        // Names outside the public set list are only allowed when this player
        // is the verified owner of that private uploaded set.
        for (const name of message.setNames) {
          if (await this.isPublicSet(name)) continue;
          if (!(await isPrivateSetOwner(name, this.verifiedUsernames[userId]))) {
            return;
          }
          // A private upload is only shown to its owner, so it can't be played while anyone else is here.
          if (!this.onlyUserOnline(this.verifiedUsernames[userId])) {
            this.sendPrivateMessage(userId, {
              type: 'room-notice',
              reason: 'private-set-solo-only',
              message: 'Private uploads can only be played when you are alone in a room.',
              setName: this.query.setName || '',
              setNames: this.query.setNames || []
            });
            return;
          }
        }

        message.value = message.setNames.length === 1 ? message.setNames[0] : '';
        allowedPacketNumbers = message.value ? await getPacketNumbers(message.value) : [];
        if (!message.value) {
          message.packetNumbers = [];
        } else if (!message.packetNumbers?.length) {
          // No packets named means the whole set: use the real packet numbers,
          // not 1..count (sparse sets skip rounds).
          message.packetNumbers = allowedPacketNumbers.slice();
        }
        message.packetNumbers = [...new Set((Array.isArray(message.packetNumbers) ? message.packetNumbers : []).map(Number))]
          .sort((a, b) => a - b);
        if (
          message.packetNumbers.some(
            (num) => !allowedPacketNumbers.includes(num)
          )
        ) { return; }

        // A multi-set round filter must not hide early rounds after one set is
        // chosen. Single-set rounds are picked with packetNumbers instead.
        this.query.rounds = [];
        this.sendSocketMessage({
          type: 'set-name',
          username: this.players[userId].username,
          value: message.value,
          setNames: message.setNames,
          packetNumbers: message.packetNumbers
        });
        this.adjustQuery(
          ['setName', 'setNames', 'packetNumbers'],
          [message.value, message.setNames, message.packetNumbers]
        );
        break;
      }

      case 'toggle-lock':
        if (this.settings.public) {
          return;
        }

        this.settings.lock = message.lock;
        this.sendSocketMessage({
          type: 'toggle-lock',
          lock: this.settings.lock,
          username: this.players[userId].username
        });
        break;

      case 'toggle-rebuzz':
        this.settings.rebuzz = message.rebuzz;
        this.sendSocketMessage({
          type: 'toggle-rebuzz',
          rebuzz: this.settings.rebuzz,
          username: this.players[userId].username
        });
        break;

      case 'toggle-skip':
        this.settings.skip = message.skip;
        this.sendSocketMessage({
          type: 'toggle-skip',
          skip: this.settings.skip,
          username: this.players[userId].username
        });
        break;

      case 'grading-mode': {
        this.settings.gradingMode = message.gradingMode === 'strict' ? 'strict' : 'regular';
        this.sendSocketMessage({
          type: 'grading-mode',
          gradingMode: this.settings.gradingMode,
          username: this.players[userId].username
        });
        break;
      }

      case 'toggle-timer':
        if (this.settings.public) {
          return;
        }

        this.settings.timer = message.timer;
        this.sendSocketMessage({
          type: 'toggle-timer',
          timer: this.settings.timer,
          username: this.players[userId].username
        });
        break;

      case 'toggle-visibility':
        if (this.isPermanent) {
          break;
        }

        this.settings.public = message.public;
        this.settings.timer = true;
        this.sendSocketMessage({
          type: 'toggle-visibility',
          public: this.settings.public,
          username: this.players[userId].username
        });
        break;

      case 'update-categories':
        if (this.isPermanent) {
          break;
        }
        // this.sendSocketMessage({
        //   type: 'update-categories',
        //   categories: message.categories,
        //   subcategories: message.subcategories,
        //   alternateSubcategories: message.alternateSubcategories,
        //   username: this.players[userId].username,
        // });

        // if (
        //   [
        //     message.categories,
        //     message.subcategories,
        //     message.alternateSubcategories,
        //   ].some((array) => !Array.isArray(array))
        // ) {
        //   break;
        // }

        // message.categories = message.categories.filter((category) =>
        //   CATEGORIES.includes(category)
        // );
        // message.subcategories = message.subcategories.filter((subcategory) =>
        //   SUBCATEGORIES_FLATTENED.includes(subcategory)
        // );
        // message.alternateSubcategories = message.alternateSubcategories.filter(
        //   (subcategory) =>
        //     ALTERNATE_SUBCATEGORIES_FLATTENED.includes(subcategory)
        // );

        // if (
        //   message.subcategories.some((sub) => {
        //     const parent = SUBCATEGORY_TO_CATEGORY[sub];
        //     return !message.categories.includes(parent);
        //   }) ||
        //   message.alternateSubcategories.some((sub) => {
        //     const parent = ALTERNATE_SUBCATEGORY_TO_CATEGORY[sub];
        //     return !message.categories.includes(parent);
        //   })
        // ) {
        //   break;
        // }

        // Rounds feed a $regex, so only known round names get through.
        message.rounds = sanitizeRounds(message.rounds);

        this.sendSocketMessage({
          type: 'update-categories',
          categories: message.categories,
          subcategories: message.subcategories,
          alternateSubcategories: message.alternateSubcategories,
          rounds: message.rounds,
          username: this.players[userId].username
        });
        this.adjustQuery(
          ['categories', 'subcategories', 'alternateSubcategories', 'rounds'],
          [
            message.categories,
            message.subcategories,
            message.alternateSubcategories,
            message.rounds
          ]
        );
        break;

      case 'year-range': {
        const minYear = message.minYear == null || isNaN(message.minYear)
          ? DEFAULT_MIN_YEAR
          : parseInt(message.minYear);
        // null (the picker's top year) means no upper limit, so newer sets are included.
        const maxYear = message.maxYear == null || isNaN(message.maxYear)
          ? DEFAULT_MAX_YEAR
          : parseInt(message.maxYear);

        if (maxYear != null && maxYear < minYear) {
          return this.sendPrivateMessage(userId, {
            type: 'year-range',
            minYear: this.query.minYear,
            maxYear: this.query.maxYear
          });
        }

        this.sendSocketMessage({
          type: 'year-range',
          minYear,
          maxYear
        });
        this.adjustQuery(['minYear', 'maxYear'], [minYear, maxYear]);
        break;
      }
    }
  }

  adjustQuery (settings, values) {
    if (settings.length !== values.length) {
      return;
    }

    for (let i = 0; i < settings.length; i++) {
      const setting = settings[i];
      const value = values[i];
      if (Object.prototype.hasOwnProperty.call(this.query, setting)) {
        this.query[setting] = value;
      }
    }

    if (this.query.setName && this.query.setName.length > 0) {
      this.questionNumber = 0;
      this.loadQuestions(getSet(this.query), 'setCache');
    } else {
      console.log('Query: ', this.query);
      this.loadQuestions(getRandomTossups({
        ...this.query,
        difficulties: expandDifficultyFilter(this.query.difficulties),
        number: 20
      }), 'randomQuestionCache');
    }
  }

  // Fills a question cache. An answer that arrives after a newer request was
  // made is dropped, so quick changes can't leave the older choice in place.
  loadQuestions (request, cache) {
    const loading = request
      .then(questions => { if (this.loadingQuestions === loading) this[cache] = questions; })
      .catch(err => console.error('room questions failed to load:', err));
    this.loadingQuestions = loading;
  }

  async advanceQuestion () {
    this.queryingQuestion = true;
    // Start or Next pressed right after changing the set or filters waits for
    // that change, rather than reading a question from the previous choice.
    await this.choosingSet;
    await this.loadingQuestions;
    await this.closePrivateSetIfShared();

    if (this.query.setName && this.query.setName.length > 0) {
      if (this.setCache.length === 0) {
        this.sendSocketMessage({
          type: 'end-of-set'
        });
        return false;
      } else {
        this.tossup = this.setCache.pop();
        this.questionNumber = this.tossup.number;
      }
    } else {
      if (this.randomQuestionCache.length === 0) {
        console.log('Query: ', this.query);
        this.randomQuestionCache = await getRandomTossups({
          ...this.query,
          difficulties: expandDifficultyFilter(this.query.difficulties),
          number: 20
        });
        if (this.randomQuestionCache.length === 0) {
          this.tossup = {};
          this.sendSocketMessage({
            type: 'no-questions-found'
          });
          return false;
        }
      }

      this.tossup = this.randomQuestionCache.pop();
    }

    await this.loadBonusForTossup();

    this.questionSplit = this.tossup.question_sanitized
      .split(' ')
      .filter((word) => word !== '');
    return true;
  }

  async loadBonusForTossup () {
    this.currentBonus = null;
    const t = this.tossup;
    const setName = t?.set?.name;
    const packetNumber = t?.packet?.number ?? t?.packetNumber;
    const tossupNumber = t?.number ?? t?.questionNumber;
    if (!setName || packetNumber == null || tossupNumber == null) return;
    try {
      this.currentBonus = await getBonusForTossup({ setName, packetNumber, tossupNumber });
    } catch (err) {
      this.currentBonus = null;
    }
  }

  bonusMeta () {
    const b = this.currentBonus || {};
    return {
      _id: b._id,
      number: b.number,
      tossupNumber: b.tossupNumber,
      category: b.category,
      subcategory: b.subcategory,
      set: b.set,
      packet: b.packet,
      difficulty: b.difficulty,
      questionType: b.questionType,
      choices: b.choices,
      partsCount: Array.isArray(b.parts) ? b.parts.length : 1,
      question: b.parts?.[0] || ''
    };
  }

  canAnswerBonus (userId) {
    return this.bonusOwnerId != null && userId === this.bonusOwnerId;
  }

  clearBonus () {
    this.bonusReadGeneration++;
    this.bonusPhase = 'idle';
    this.bonusOwnerId = null;
    this.bonusOwnerName = '';
    this.bonusTeam = null;
    this.bonusSplit = [];
    this.bonusWordIndex = 0;
    this.bonusResult = null;
    this.currentBonus = null;
  }

  startBonus (ownerId) {
    const b = this.currentBonus;
    if (!b || !Array.isArray(b.parts) || b.parts.length === 0 || typeof b.answers?.[0] !== 'string') return false;
    const question = b.parts_sanitized?.[0] || b.parts[0] || '';
    if (!String(question).trim()) return false;
    this.bonusPhase = 'reading';
    this.bonusOwnerId = ownerId;
    this.bonusTeam = this.playerTeam?.[ownerId] ?? null;
    this.bonusOwnerName = this.players[ownerId]?.username || '';
    this.bonusResult = null;
    this.bonusSplit = String(question).split(' ').filter((word) => word !== '');
    this.bonusWordIndex = 0;
    clearTimeout(this.timeoutID);
    this.bonusReadGeneration++;
    this.sendSocketMessage({
      type: 'bonus-start',
      ownerId,
      ownerName: this.bonusOwnerName,
      team: this.bonusTeam,
      bonus: this.bonusMeta()
    });
    this.readBonusQuestion(Date.now());
    return true;
  }

  readBonusQuestion (expectedReadTime) {
    if (this.bonusPhase !== 'reading' || !this.currentBonus) return;
    if (this.bonusWordIndex >= this.bonusSplit.length) {
      this.beginBonusAnswering();
      return;
    }

    const word = this.bonusSplit[this.bonusWordIndex];
    this.bonusWordIndex++;

    this.sendSocketMessage({
      type: 'bonus-word',
      word
    });

    let time = Math.log(word.length) + 1;
    if (
      (word.endsWith('.') &&
        word.charCodeAt(word.length - 2) > 96 &&
        word.charCodeAt(word.length - 2) < 123) ||
      word.slice(-2) === '.\u201d' ||
      word.slice(-2) === '!\u201d' ||
      word.slice(-2) === '?\u201d'
    ) {
      time += 2;
    } else if (word.endsWith(',') || word.slice(-2) === ',\u201d') {
      time += 0.75;
    }

    time = time * 0.9 * (125 - this.settings.readingSpeed);
    const delay = time - Date.now() + expectedReadTime;

    const generation = this.bonusReadGeneration;
    clearTimeout(this.timeoutID);
    this.timeoutID = setTimeout(() => {
      if (generation !== this.bonusReadGeneration) return;
      this.readBonusQuestion(time + expectedReadTime);
    }, delay);
  }

  beginBonusAnswering () {
    if (this.bonusPhase !== 'reading') return;
    this.bonusPhase = 'answering';
    const maxTime = TIMING.BONUS_SECONDS * 10;
    this.sendSocketMessage({
      type: 'bonus-answering',
      ownerId: this.bonusOwnerId,
      ownerName: this.bonusOwnerName,
      team: this.bonusTeam,
      timeRemaining: maxTime
    });
    if (this.settings.timer !== false) {
      this.startServerTimer(maxTime, () => this.resolveBonusTimeout(), 'bonus', maxTime);
    }
  }

  resolveBonusTimeout () {
    if (this.bonusPhase !== 'answering') return;
    this.finishBonus({
      userId: this.bonusOwnerId,
      givenAnswer: '',
      directive: 'reject',
      score: 0,
      timeout: true
    });
  }

  giveBonusAnswer (userId, givenAnswer) {
    if (this.bonusPhase !== 'answering' || !this.currentBonus) return;
    if (!this.canAnswerBonus(userId)) return;
    this.reportPresence(userId);
    const maxTime = TIMING.BONUS_SECONDS * 10;
    const remaining = this.timeRemaining > 0 ? this.timeRemaining : maxTime;
    this.stopServerTimer({ notify: true });

    const answer = this.currentBonus.answers?.[0] || '';
    const hasContent = typeof givenAnswer === 'string' && givenAnswer.trim() !== '';
    const result = hasContent
      ? checkAnswer(answer, givenAnswer, {
        category: this.currentBonus.category,
        question: this.currentBonus.parts?.[0],
        acceptedAnswers: this.currentBonus.acceptedAnswers?.[0],
        promptAnswers: this.currentBonus.promptAnswers?.[0],
        rejectAnswers: this.currentBonus.rejectAnswers?.[0],
        gradingMode: this.settings.gradingMode
      })
      : { directive: 'reject', directedPrompt: undefined };

    if (result.directive === 'prompt') {
      this.sendPrivateMessage(userId, {
        type: 'bonus-prompt',
        directedPrompt: result.directedPrompt || 'Be more specific'
      });
      if (this.settings.timer !== false) {
        this.startServerTimer(remaining, () => this.resolveBonusTimeout(), 'bonus', maxTime);
      }
      return;
    }

    const correct = result.directive === 'accept';
    const score = correct ? SCORING.BONUS : 0;
    if (correct && this.players[userId]) {
      this.players[userId].points += score;
    }
    this.finishBonus({
      userId,
      givenAnswer,
      directive: result.directive,
      score,
      timeout: false,
      matchedIndex: result.matchedIndex
    });
  }

  finishBonus ({ userId, givenAnswer, directive, score, timeout, matchedIndex }) {
    this.bonusReadGeneration++;
    clearTimeout(this.timeoutID);
    this.stopServerTimer({ notify: true });
    const b = this.currentBonus;
    if (!b) return;
    this.bonusPhase = 'resolved';
    this.bonusResult = {
      userId,
      username: this.players[userId]?.username || this.bonusOwnerName,
      givenAnswer,
      directive,
      score,
      timeout: Boolean(timeout),
      answer: b.answers?.[0] || '',
      acceptedAnswers: b.acceptedAnswers?.[0],
      matchedAnswerIndex: matchedIndex ?? b.matchedAnswerIndex?.[0]
    };
    this.sendSocketMessage({
      type: 'bonus-answer',
      ...this.bonusResult,
      ownerId: this.bonusOwnerId,
      ownerName: this.bonusOwnerName,
      team: this.bonusTeam,
      bonus: this.bonusMeta()
    });
  }

  buzz (userId) {
    // Only while a question is being read. A buzz before Start (or after the
    // answer was shown) used to leave buzzedIn set with nothing to answer,
    // which locked the room: Start, Next and Skip were all ignored after it.
    if (this.questionProgress !== QuestionProgressEnum.READING || Object.keys(this.tossup).length === 0) return;
    if (!this.settings.rebuzz && this.buzzes.includes(userId)) return;

    if (this.buzzedIn) {
      return this.sendSocketMessage({
        type: 'lost-buzzer-race',
        userId,
        username: this.players[userId].username
      });
    }

    clearTimeout(this.timeoutID);
    this.buzzedIn = userId;
    this.buzzes.push(userId);
    this.buzzpointIndices.push(
      this.questionSplit.slice(0, this.wordIndex).join(' ').length
    );
    this.paused = false;
    this.reportPresence(userId);

    this.sendSocketMessage({
      type: 'buzz',
      userId,
      username: this.players[userId].username
    });

    this.sendSocketMessage({
      type: 'update-question',
      word: '(#)'
    });

    this.startServerTimer(this.answerTimeTenths(), () => {
      this.giveAnswer(userId, this.liveAnswer);
    }, 'answer');
  }

  answerTimeTenths () {
    return typingSecondsForAnswer(this.tossup?.answer || '', this.ANSWER_TIME_LIMIT) * 10;
  }

  createPlayer (userId) {
    this.players[userId] = new Player(userId);
  }

  deletePlayer (userId) {
    this.sendSocketMessage({
      type: 'leave',
      userId,
      username: this.players[userId].username
    });

    delete this.players[userId];
  }

  giveAnswer (userId, givenAnswer) {
    if (this.buzzedIn !== userId) return;

    this.liveAnswer = '';
    this.stopServerTimer({ notify: true });

    if (Object.keys(this.tossup).length === 0) {
      this.buzzedIn = null; // nothing to answer; never leave the room locked
      return;
    }
    this.reportPresence(userId);

    const celerity =
      this.questionSplit.slice(this.wordIndex).join(' ').length /
      this.tossup.question.length;
    const endOfQuestion = this.wordIndex === this.questionSplit.length;
    // Whitespace-only answers must never be matched against the answerline —
    // the matcher treats an empty token list as a vacuous match and would
    // otherwise accept " " as correct.
    const hasContent = typeof givenAnswer === 'string' && givenAnswer.trim() !== '';
    const { directive, directedPrompt, matchedIndex } = hasContent
      ? checkAnswer(this.tossup.answer, givenAnswer, {
        category: this.tossup.category,
        question: this.tossup.question,
        acceptedAnswers: this.tossup.acceptedAnswers,
        promptAnswers: this.tossup.promptAnswers,
        rejectAnswers: this.tossup.rejectAnswers,
        gradingMode: this.settings.gradingMode
      })
      : { directive: 'reject', directedPrompt: undefined };
    // Which listed answer was matched, so the reveal can show the others.
    if (directive === 'accept') this.tossup.matchedAnswerIndex = matchedIndex;
    const points = scoreTossup({
      isCorrect: directive === 'accept',
      endOfQuestion
    });

    switch (directive) {
      case 'accept':
        this.buzzedIn = null;
        this.revealQuestion();
        this.players[userId].updateStats(points, celerity);
        Object.values(this.players).forEach((player) => {
          player.tuh++;
        });
        break;
      case 'reject':
        this.buzzedIn = null;
        this.players[userId].updateStats(points, celerity);
        if (
          !this.settings.rebuzz &&
          this.buzzes.length === Object.keys(this.sockets).length
        ) {
          this.revealQuestion();
          Object.values(this.players).forEach((player) => {
            player.tuh++;
          });
        } else {
          this.readQuestion(Date.now());
        }
        break;
      case 'prompt':
        this.startServerTimer(this.answerTimeTenths(), () => {
          this.giveAnswer(userId, this.liveAnswer);
        }, 'answer');
    }

    this.sendSocketMessage({
      type: 'give-answer',
      userId,
      username: this.players[userId].username,
      givenAnswer,
      directive,
      directedPrompt,
      score: points,
      celerity: this.players[userId].celerity.correct.average,
      // the below fields are used to record buzzpoint data
      tossup: this.tossup,
      perQuestionCelerity: celerity,
      buzzpointIndex: this.buzzpointIndices[this.buzzpointIndices.length - 1]
    });

    if (directive === 'accept') {
      this.startBonus(userId);
    }
  }

  /**
   * Logic for when the user presses the next button.
   * @param {string} userId - The userId of the user who pressed the next button.
   * @param {'next' | 'skip' | 'start'} type - The type of next button pressed.
   * @returns
   */
  async next (userId, type) {
    if (this.queryingQuestion) return;
    if (this.buzzedIn) return; // prevents skipping when someone has buzzed in
    if (this.bonusPhase === 'reading' || this.bonusPhase === 'answering') return;

    if (
      this.questionProgress === QuestionProgressEnum.READING &&
      !this.settings.skip
    ) { return; }

    // Stop everything still running for the old question: its reading loop
    // and its countdown. A countdown left running would fire partway through
    // the next question and reveal it while words were still arriving.
    clearTimeout(this.timeoutID);
    this.stopServerTimer({ notify: true });
    this.readGeneration++;
    this.clearBonus();

    this.buzzedIn = null;
    this.buzzes = [];
    this.buzzpointIndices = [];
    this.paused = false;

    if (this.questionProgress !== QuestionProgressEnum.ANSWER_REVEALED) {
      this.revealQuestion();
    }

    let hasNextQuestion;
    try {
      hasNextQuestion = await this.advanceQuestion();
    } finally {
      this.queryingQuestion = false; // or a failed load would jam the room
    }
    if (!hasNextQuestion) return;

    this.sendSocketMessage({
      type,
      userId,
      username: this.players[userId].username,
      tossup: this.tossup
    });

    this.wordIndex = 0;
    this.questionProgress = QuestionProgressEnum.READING;
    this.readQuestion(Date.now());
  }

  pause (userId) {
    if (this.buzzedIn) return;
    // Only a question being read can be paused; resuming anything else would
    // start reading a revealed (or no) question again.
    if (this.questionProgress !== QuestionProgressEnum.READING) return;

    this.paused = !this.paused;

    if (this.paused) {
      clearTimeout(this.timeoutID);
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    } else if (this.wordIndex >= this.questionSplit.length) {
      const resumeTime = this.timeRemaining > 0 ? this.timeRemaining : this.DEAD_TIME_LIMIT * 10;
      this.startServerTimer(resumeTime, this.revealQuestion.bind(this), 'dead', this.DEAD_TIME_LIMIT * 10);
    } else {
      this.readQuestion(Date.now());
    }

    this.sendSocketMessage({
      type: 'pause',
      paused: this.paused,
      username: this.players[userId].username
    });
  }

  async readQuestion (expectedReadTime) {
    if (Object.keys(this.tossup).length === 0) return;
    if (this.wordIndex >= this.questionSplit.length) {
      this.startServerTimer(
        this.DEAD_TIME_LIMIT * 10,
        this.revealQuestion.bind(this),
        'dead'
      );
      return;
    }

    const word = this.questionSplit[this.wordIndex];
    this.wordIndex++;

    this.sendSocketMessage({
      type: 'update-question',
      word
    });

    // calculate time needed before reading next word
    let time = Math.log(word.length) + 1;
    if (
      (word.endsWith('.') &&
        word.charCodeAt(word.length - 2) > 96 &&
        word.charCodeAt(word.length - 2) < 123) ||
      word.slice(-2) === '.\u201d' ||
      word.slice(-2) === '!\u201d' ||
      word.slice(-2) === '?\u201d'
    ) {
      time += 2;
    } else if (word.endsWith(',') || word.slice(-2) === ',\u201d') {
      time += 0.75;
    }

    time = time * 0.9 * (125 - this.settings.readingSpeed);
    const delay = time - Date.now() + expectedReadTime;

    const generation = this.readGeneration;
    clearTimeout(this.timeoutID); // one reading loop at a time
    this.timeoutID = setTimeout(() => {
      if (generation !== this.readGeneration) return;
      this.readQuestion(time + expectedReadTime);
    }, delay);
  }

  revealQuestion () {
    if (Object.keys(this.tossup).length === 0) return;

    clearTimeout(this.timeoutID);
    this.stopServerTimer({ notify: true });
    this.readGeneration++;

    this.questionProgress = QuestionProgressEnum.ANSWER_REVEALED;
    this.sendSocketMessage({
      type: 'reveal-answer',
      question: insertTokensIntoHTML(
        this.tossup.question,
        this.tossup.question_sanitized,
        [this.buzzpointIndices],
        [' (#) ']
      ),
      answer: this.tossup.answer,
      acceptedAnswers: this.tossup.acceptedAnswers,
      matchedAnswerIndex: this.tossup.matchedAnswerIndex
    });
  }

  sendSocketMessage (message) {
    // Text and answers of a question from a private upload go only to its owner.
    const ownerOnly = this.tossup?.set?.private === true &&
      ['word', 'question', 'answer', 'tossup', 'acceptedAnswers'].some(key => key in message);
    const owner = this.tossup?.set?.owner;
    message = JSON.stringify(message);
    for (const [userId, socket] of Object.entries(this.sockets)) {
      if (ownerOnly && this.verifiedUsernames[userId] !== owner) continue;
      socket.send(message);
    }
  }

  // The room loads the public set list when it's created, so a set added since
  // (rooms can live for days) isn't in it yet: reload the list before deciding.
  async isPublicSet (name) {
    if (this.setList?.includes(name)) return true;
    this.setList = (await getSetList()).setList;
    return this.setList.includes(name);
  }

  // Whether every player connected to the room is signed in as this user.
  onlyUserOnline (username) {
    return Boolean(username) && Object.keys(this.sockets).every(id => this.verifiedUsernames[id] === username);
  }

  // Private uploads are only shown to their owner: when anyone else is in the
  // room, go back to all sets.
  async closePrivateSetIfShared () {
    const names = this.query.setNames?.length ? this.query.setNames : [this.query.setName].filter(Boolean);
    for (const name of names) {
      if (this.setList?.includes(name)) continue;
      const owner = await privateSetOwner(name);
      if (owner && !this.onlyUserOnline(owner)) {
        this.adjustQuery(['setName', 'setNames', 'packetNumbers'], ['', [], []]);
        this.sendSocketMessage({
          type: 'set-name',
          username: 'Room',
          value: '',
          setNames: [],
          packetNumbers: [],
          reason: 'private-set-cleared'
        });
        return true;
      }
    }
    return false;
  }

  sendPrivateMessage (userId, message) {
    message = JSON.stringify(message);
    this.sockets[userId]?.send(message);
  }

  stopServerTimer ({ notify = false } = {}) {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
    this.timeRemaining = 0;
    this.timerPhase = 'idle';
    this.timerMax = 0;
    if (notify) {
      this.sendSocketMessage({
        type: 'timer-update',
        timeRemaining: 0,
        timerPhase: 'idle',
        timerMax: 0
      });
    }
  }

  /**
   *
   * @param {number} time
   * @param {Function} callback - called when timer is up
   * @param {'answer' | 'dead'} phase
   * @param {number} maxTime
   * @returns
   */
  startServerTimer (time, callback, phase = 'answer', maxTime = time) {
    if (this.settings.timer === false) {
      return;
    }

    if (this.timerInterval) {
      clearInterval(this.timerInterval);
    }

    this.timeRemaining = time;
    this.timerPhase = phase;
    this.timerMax = maxTime;

    this.sendSocketMessage({
      type: 'timer-update',
      timeRemaining: this.timeRemaining,
      timerPhase: this.timerPhase,
      timerMax: this.timerMax
    });

    this.timerInterval = setInterval(() => {
      this.timeRemaining--;
      if (this.timeRemaining <= 0) {
        clearInterval(this.timerInterval);
        this.timerInterval = null;
        this.timeRemaining = 0;
        this.sendSocketMessage({
          type: 'timer-update',
          timeRemaining: 0,
          timerPhase: this.timerPhase,
          timerMax: this.timerMax
        });
        callback();
        return;
      }

      this.sendSocketMessage({
        type: 'timer-update',
        timeRemaining: this.timeRemaining,
        timerPhase: this.timerPhase,
        timerMax: this.timerMax
      });
    }, 100);
  }
}

const tossupRooms = {};

/**
 * Rename permanent rooms left under their legacy certamen names. Permanent
 * rooms live in memory, so a fresh server build already creates the new
 * names; this also handles any rooms that already exist in the process.
 */
function migrateLegacyPermanentRooms () {
  for (const [legacyName, newName] of Object.entries(LEGACY_PERMANENT_ROOM_RENAMES)) {
    if (!tossupRooms[legacyName]) continue;
    if (!tossupRooms[newName]) {
      const room = tossupRooms[legacyName];
      room.name = newName;
      tossupRooms[newName] = room;
    }
    delete tossupRooms[legacyName];
  }
}

function addPermanentRoom (room) {
  const { name, categories, subcategories, alternateSubcategories, difficulties, setName } = room;
  tossupRooms[name] = new TossupRoom(
    name,
    true,
    categories,
    subcategories,
    alternateSubcategories,
    difficulties,
    setName
  );
}

migrateLegacyPermanentRooms();
for (const room of PERMANENT_ROOMS) {
  if (room.requiresCollege) continue;
  // A renamed legacy room already holds the players and settings for this name.
  if (!tossupRooms[room.name]) addPermanentRoom(room);
}

// College is a permanent room only when college packets exist in the data.
getAvailableLevels()
  .then((levels) => {
    const collegeRoom = PERMANENT_ROOMS.find(room => room.requiresCollege);
    if (levels.includes(10) && collegeRoom && !tossupRooms[collegeRoom.name]) {
      addPermanentRoom(collegeRoom);
    } else if (!levels.includes(10) && tossupRooms.College?.isPermanent) {
      delete tossupRooms.College;
    }
  })
  .catch((err) => console.error('Could not check college packets for the College room:', err.message));

/**
 * Returns the room with the given room name.
 * If the room does not exist, it is created.
 * @param {String} roomName
 * @returns {TossupRoom}
 */
function createAndReturnRoom (roomName, isPrivate = false) {
  roomName = DOMPurify.sanitize(roomName);
  roomName = roomName?.substring(0, ROOM_NAME_MAX_LENGTH) ?? '';

  if (!Object.prototype.hasOwnProperty.call(tossupRooms, roomName)) {
    const newRoom = new TossupRoom(roomName, false);
    newRoom.settings.public = !isPrivate;
    tossupRooms[roomName] = newRoom;
  }

  return tossupRooms[roomName];
}

export { createAndReturnRoom, migrateLegacyPermanentRooms, tossupRooms };
