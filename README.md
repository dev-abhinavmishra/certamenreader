# Certamen Reader

A web app for practicing Certamen, the classical-language competition. It reads
packets aloud or on screen for Singleplayer, Multiplayer (solo and team),
tournaments, and ranked play, with a question database, Source Check,
leaderboards and reader tools.

Certamen Reader is adapted from [QB Reader](https://github.com/geoffrey-wu)
and created by [Ribhu Sonthi](https://github.com/ribhusonthi). Packets come
from [certamenlibrary.org](https://www.certamenlibrary.org/).

## Voice mode

Singleplayer has a voice reader that uses the browser's built-in Web Speech
API. It needs no API key and no extra account features.

In the Singleplayer sidebar, open **Voice reader** and turn on **Read questions
aloud**. The reader speaks each tossup and each bonus part. It stops when you
buzz or skip, pauses and resumes with **P**, and repeats the current question
with **V** or the **Repeat** button. You can choose the reader voice, rate and
pitch, and turn on **Read answers aloud** to hear the answer after it is
revealed. These settings are saved in your browser and also appear on the
Settings page.

**Answer by voice** is an optional flag that uses the browser's speech
recognition to fill in your answer. Typing always keeps working. If a browser
has no speech synthesis or speech recognition, the page says so and text mode
still works.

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
