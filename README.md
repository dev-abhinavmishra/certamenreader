# Certamen Reader

A web app for practicing Certamen, the classical-language competition. It
supports Singleplayer, Multiplayer (solo and team), tournaments, and ranked
play, with a question database, Source Check, leaderboards and reader tools.
Singleplayer also has an optional voice reader that runs in the browser.

Certamen Reader is adapted from [QB Reader](https://github.com/geoffrey-wu)
and created by [Ribhu Sonthi](https://github.com/ribhusonthi). Packets come
from [certamenlibrary.org](https://www.certamenlibrary.org/).

## Voice mode

Singleplayer has a voice reader that uses the browser's built-in Web Speech
API. It needs no API key and no extra account features.

In the Singleplayer sidebar, open **Voice reader** and turn on **Read questions
aloud**. The reader speaks each tossup and each bonus part. It stops when you
buzz or skip, pauses and resumes with **P** (pausing is off when the Highlight or
Quick Answer mod is on), and repeats the current question with **V** or the
**Repeat** button. You can choose the reader voice, rate and
pitch, hear a sample with **Test voice**, and turn on **Read answers aloud** to
hear the answer after it is revealed. These settings are saved in your browser
and also appear on the Settings page.

Before speech starts, the text is cleaned up in one place
(`client/utilities/speech.js`, `PRONUNCIATION_RULES`): symbols and arrows
become words, abbreviations and dates are expanded, Roman numerals are read as
numbers (`Louis XIV` is "Louis the fourteenth", `Book IV` is "Book four"),
all-caps text is normalised, and Latin words and names follow a tunable
pronunciation table. A tossup is read as its statement and its question, with a
short pause between them.

**Answer by voice** is an optional flag that uses the browser's speech
recognition to fill in your answer. It waits for the reader to finish speaking
before it listens. Typing always keeps working. If a browser has no speech
synthesis or speech recognition, the page says so and text mode still works.

## Running locally

You need Node.js and MongoDB (or Docker, for `npm run db:local`).

```
npm install
npm run db:local
npm start
```

Useful commands:

- `npm test` runs the mocha test suite.
- `npm run build` compiles the React JSX and the Sass stylesheets.
- `npm run lint` runs semistandard.
- `npm run seed:demo` seeds demo data.

## Licence

MIT. See [LICENSE](LICENSE).
