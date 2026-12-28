# Science Bowl Reader

Science Bowl Reader is its own study and reading room for the **U.S. DOE National Science Bowl**.
It presents official toss-ups and bonuses in the order a moderator reads them, checks typed answers, and
keeps a two-team scoreboard by the 2027 official rules. There is no voice, no buzzer hardware and no
separate quiz mode — only the reader and the scoreboard a match needs.

The app has a print-room visual language: warm paper and ink, sharp rules, high-contrast borders and
one persimmon accent, built for long reading sessions in light and dark mode. Headings and question
text use Newsreader, interface text uses Geist, and scores, timers and metadata tags use Geist Mono.

## What is in the app

- **Solo Reader.** Stream a whole packet or draw random questions. Multiple-choice questions show
  W/X/Y/Z buttons, computation and short-answer questions check numeric and formula answers, and math
  questions that build on an earlier answer keep the previous answer in view.
- **Two-team scoreboard.** Name both teams and track **toss-up points**, **bonus points** and **total**
  for each team. A correct toss-up is +4, a correct bonus is +10, and a wrong interrupt gives the other
  team +4. Award buttons under the scoreboard give either team a toss-up or bonus by hand, with Undo for
  the last award. Names are remembered between sessions.
- **Science Bowl clocks.** A 5-second lockout after the toss-up is fully read, a natural pause of up to
  2 seconds to begin an answer, and a 20-second bonus clock with a “5 SECONDS” warning after 15 seconds.
  Practice settings can change the timed values; “Reset to official times” restores 5 / 2 / 20 seconds.
- **Six official subject areas.** Biology, Chemistry, Physics, Mathematics, Earth and Space Science,
  and Energy. They appear as reader chips, color tags, Question Bank filters, Rankings tabs and live room
  themes.
- **High School and Middle School kept apart.** Official sample sets carry a division label (High School
  sets 1–17, Middle School sets 1–16) and stay separate in the set picker and Question Bank filters; the
  reader header also shows each packet’s division.
- **The rest of the study room.** Question Bank search, packet browser, starred questions, personal
  stats, Source Finder, Rankings, optional solo and team Live Rooms, and an admin area.

## Rules and timings

Values below come from the **2027 Official National Science Bowl Rules** (U.S. Department of Energy,
dated 10-04-2026). Page numbers refer to that PDF.

| Rule | Value | Source |
| --- | --- | --- |
| Toss-up value | 4 points | Rule 3-1, page 3; rule 6-1, page 7 |
| Bonus value | 10 points; wrong bonus scores 0 and never passes | Rule 3-1, page 3; rule 6-1, page 7 |
| Time to buzz after the toss-up is fully read | 5 seconds | Rule 5-2, page 6 |
| Fresh buzz after a wrong fully read toss-up | 5 seconds for the other team | Rule 3-8, page 4 |
| Time to begin an answer after being recognised | natural pause of up to 2 seconds | Rule 5-3, page 6; page 7 |
| Bonus clock | 20 seconds; “5 SECONDS” after 15 seconds, “TIME” at 20 | Rules 5-4 and 5-5, page 6 |
| Wrong interrupt, blurt or audible communication on an interrupted toss-up | 4 points to the other team | Rule 6-2, page 7; page 8 |

**Reading has no fixed clock in the official rules.** The 2027 rules do not set a 10-second toss-up
reading window or separate 4- and 5-second answer clocks. Reading is moderator-paced; the reader streams
at a practice speed you control, and the answer window is a natural pause of up to 2 seconds.

| Subject area | Includes |
| --- | --- |
| Biology | Cells, genetics, anatomy, physiology, ecology, evolution, diversity of life |
| Chemistry | Atoms, bonding, reactions, stoichiometry, acids and bases, organic chemistry |
| Physics | Forces, motion, waves, electricity, optics, thermodynamics, modern physics |
| Mathematics | Arithmetic, algebra, geometry, trigonometry, calculus, number theory |
| Earth and Space Science | Geology, weather, oceans, astronomy, planetary science |
| Energy | Sources, conversion, electricity generation, efficiency, storage, grid |

Old split labels in stored data are mapped into the six areas (`lib/category-names.js` and
`client/utilities/science-bowl-rules.js`). The packet parser understands the National Science Bowl
`TOSS-UP` / `BONUS`, `N) Subject – Short Answer / Multiple Choice / Computation` format and stores a
`questionType` and parsed `choices` on each question.

## Core modules

- `client/utilities/science-bowl-rules.js` — single source for timings, scoring (`scoreTossup`,
  `scoreBonus`, `scoreboardTotals`), timers (`resolveTimings`, `isBonusWarningDue`), the six subject
  areas, category mapping, question-type detection and multiple-choice parsing. The server imports it
  through `lib/science-bowl.js`.
- `lib/answer-checker.js` — multiple-choice letters and text, numeric values (fractions, decimals,
  percentages, scientific notation, number words), chemical formula normalisation and prompt/reject
  lists.
- `server/science-categories.js` — keyword classifier for packets that do not label each question.
- `client/utilities/reader-settings.js` — saved reader settings shared by the reader and Settings page.
- `scss/_tokens.scss` — design tokens (colour, type scale, spacing, rule widths, corners) emitted once
  per theme in `scss/light.scss` and `scss/dark.scss`.
- `scss/_design.scss` — the print-room design layer (packet landing, scoreboard reader, question bank,
  stats, settings and error pages).
- `scss/_refine.scss` — the light refinement layer (border contrast, grid texture, tactile controls,
  dense tables, dropdowns and tooltips) loaded after the design layer.
- `client/utilities/tooltip.js` — keyboard-accessible custom tooltip for controls that carry a title
  or icon-only label.
- `client/science-bowl-mark.svg` and `client/icons.svg` — the book-and-spark mark and the interface
  icon sprite. Raster favicons and app icons are generated from the mark.

## Running locally

You need Node.js and MongoDB (or Docker, for `npm run db:local`).

```
npm install
npm run db:local
npm start
```

Useful commands:

- `npm test` runs the mocha test suite.
- `npm run build` compiles the React JSX and the Sass stylesheets (`client/bootstrap/light.css` and
  `dark.css`).
- `npm run lint` runs semistandard.
- `npm run seed:demo` seeds Science Bowl demo data across all six areas, including multiple choice,
  computation and bonuses.
- `npm run category:audit` checks the built-in question bank for questions stored in the wrong
  category. `--json=/path.json` writes the full list; `--fix` changes only high-confidence mismatches.
  It exits nonzero while high-confidence issues remain.
- `npm run start:in` starts with local auth bypass.

The app expects a MongoDB database named `sciencebowlreader` by default (see `database/databases.js`
and environment variables).

## Player link API (for team apps)

A separate team study app can link a Science Bowl Reader account without building a login UI in
the reader. The other app's server calls these endpoints; browsers do not need CORS.

- `POST /api/player-links` with JSON `{ "username", "password" }` checks the normal username and
  password sign-in. On success it returns `{ "token", "username", "displayName" }`. Only the
  SHA-256 hash of `token` is stored on the player's record. A new link replaces the old token.
  Wrong credentials and disabled or banned accounts get the same `401 { "error": "Wrong username or password." }`.
- `GET /api/player-links/stats` with `Authorization: Bearer <token>` returns
  `{ "username", "displayName", "pp", "categoryPp", "questionsAnswered", "correct", "accuracy", "lastPlayedAt", "lastSeenAt", "activeMode" }`.
  `pp` and `categoryPp` use the same PP formula as the player's profile and category leaderboards;
  `accuracy` is a fraction from 0 to 1; `lastPlayedAt` is an ISO date or `null`; `lastSeenAt` is
  the ISO date of the player's latest play action or `null` when they have never played since
  presence started; `activeMode` is `"solo"`, `"room"`, `"tournament"` or `null` (see Presence
  below). A missing or bad token gets `401 { "error": "A valid link token is required." }`.
- `GET /api/player-links/activity` with `Authorization: Bearer <token>` returns the player's own
  activity using the same token checks as `/stats`. It returns the same `username`, `displayName`,
  `pp`, `categoryPp`, `questionsAnswered`, `correct`, `accuracy`, `lastPlayedAt`, `lastSeenAt` and
  `activeMode` fields as `/stats`, plus `byDifficulty`, `stars`, `misses`, `sessions` and
  `textShortened`:
  - `byDifficulty` has keys `High School` (difficulty 4-6), `Middle School` (difficulty 1-3) and
    `College` (difficulty 7-10), always present. Each is `{ "answered", "correct" }`: `answered` counts all of the
    player's tossup-data rows at that level; `correct` counts rows with `isCorrect: true`. (The
    top-level `correct` and `accuracy` stay exactly the `/stats` values: PP-bearing rows with
    `pp > 0`.)
  - `stars` is `{ "tossups": [...], "bonuses": [...] }`, newest first by the star's `_id`
    timestamp, capped at 200 per list. Each item has `id`, `questionText`, `answerText`, `category`,
    `setName`, `round`, `starredAt` (ISO date from the star `_id`). Bonus text joins `leadin` and
    numbered `parts`/`answers` as `"Lead in (1) ... (2) ..."`; removed questions are skipped.
  - `misses` is up to 100 of the player's tossup-data rows with `isCorrect: false`, newest first
    (the cap is applied after sorting). Each item has `id` (the question/toss-up id), `questionText`,
    `answerText` (the official answer), `givenAnswer` (the stored wrong answer, or `null` when none
    was stored), `category`, `setName`, `packetName`, `round` (the display label for the packet),
    `difficulty` (stored number 1-10, or `null`), `difficultyLabel` (`"Middle School"`,
    `"High School"`, `"College"`, or `null`), `buzzpointIndex` (zero-based character index in
    `questionText`, or `null` when no buzz position was recorded), `answeredAt`, `multiplayer` and
    `mode`. `mode` is `"room"` when `multiplayer: true` and `"solo"` otherwise. Both solo and room
    misses are included; the stored data cannot separate a solo room from a team room. Unanswered
    solo plays that the app recorded as incorrect (lockout timeout, or answer timeout after a buzz)
    are included with `givenAnswer: null`. A room answer timeout after a buzz is also included with
    `givenAnswer: null`; a room pass with no buzz does not create a tossup-data row and is not a
    miss.
  - `sessions` is up to 30 sessions, newest first. Each item has `mode`, `format`, `startedAt`,
    `endedAt`, `questionsAnswered`, `correct`, `ppGained`, `score`, `setName`, `round`, `roundId`,
    `tournamentName` and `status`.
    - `mode: "solo"` or `mode: "room"` sessions are built from the player's tossup-data rows, because
      the app does not store practice-session documents. A new session starts after a gap of more
      than 30 minutes or a change between solo (`multiplayer` false/missing) and room (`multiplayer`
      true). `room` covers both live solo rooms and live team rooms. `startedAt`/`endedAt` are the
      first/last `recordedAt`; `questionsAnswered` counts rows; `correct` counts `isCorrect: true`;
      `ppGained` is the sum of stored `pp`; `score` is the sum of stored `pointValue` (toss-up
      points only: bonus points and room interrupt penalties are not in that field); `setName` and
      `round` are non-null only when every row in the session agrees; `format`, `roundId`,
      `tournamentName` and `status` are `null`.
    - `mode: "tournament"` sessions come from stored tournament records. Individual attempts
      (`tournamentAttempts`) use `format: "individual"`; team matches (`tournamentMatches`) where
      the player's linked roster row is on a playing team use `format: "team"` and count only the
      player's own non-void buzzes and bonus points. `questionsAnswered` counts resolved toss-ups
      (excludes started-only and forfeited questions); `correct` counts correct toss-ups;
      `ppGained` is `0`; `score` is the stored attempt `score`, or for a team match the player's own
      stored buzz/bonus `points`; `setName`/`round`/`roundId` come from the tournament round;
      `status` is the stored attempt/match status. Ranked-room matches are not listed because their
      stored records contain opponent data and no per-question correct count.
  - `textShortened` is `false` normally. If the JSON would exceed 300 KiB, question/answer text on
    the oldest starred and missed items is shortened (progressively to 280, 80, 20 or 0 characters
    plus `…`) until it fits, and `textShortened` becomes `true`. Ids, dates, counts and sessions do
    not change. There is no pagination; the caps keep the response under about 300 KB.
- `DELETE /api/player-links` with the same bearer token revokes it and returns `204`. Calling it
  again with the same token also returns `204`.

### Presence

- `lastSeenAt` is stored on the player's own user row and updated when they actively play while
  signed in: a solo toss-up is served or answered (solo reader's `/api/random-tossup` or
  `/api/packet-tossups`, `/auth/question-stats/record-tossup`, and the authenticated solo reader
  start/advance event `POST /auth/question-stats/presence`), a bonus is submitted
  (`/auth/question-stats/record-bonus`), a live room buzz or answer happens (including team rooms
  and ranked rooms), or a tournament toss-up is served/buzzed/answered (individual and team
  tournament rooms). The write is throttled to at most once every 30 seconds per player, using an
  in-process check and a database condition on the previous `lastSeenAt`, and only `$set`s
  `lastSeenAt` and `activeMode` on that user row. It does not touch scores, PP, stats,
  tossup-data, bonus-data or question rows. There is no public heartbeat endpoint; a visitor who
  is not signed in cannot update it, and a player can only update their own row.
- `activeMode` is the mode of the most recent presence write: `"solo"`, `"room"` or `"tournament"`.
  It is returned as `null` when `lastSeenAt` is `null`, the stored mode is missing, or `lastSeenAt`
  is older than 10 minutes. `lastSeenAt` itself stays the old ISO date. The reader only reports
  these two fields; the team app decides whether to show "practicing now".
- Both `/stats` and `/activity` read `lastSeenAt` and `activeMode` from the player row that token
  lookup already loads, so no extra database read is added.

Example `GET /api/player-links/activity` response (all fields are real field names; the player's
other totals and `categoryPp` are the normal `/stats` values):

```json
{
  "username": "henry",
  "displayName": "Henry Reader",
  "pp": 148,
  "categoryPp": {
    "Biology": 100,
    "Chemistry": 0,
    "Physics": 50,
    "Mathematics": 0,
    "Earth and Space Science": 0,
    "Energy": 0
  },
  "questionsAnswered": 4,
  "correct": 2,
  "accuracy": 0.5,
  "lastPlayedAt": "2026-03-01T12:05:00.000Z",
  "lastSeenAt": "2026-03-03T16:29:40.000Z",
  "activeMode": "tournament",
  "byDifficulty": {
    "High School": { "answered": 2, "correct": 0 },
    "Middle School": { "answered": 1, "correct": 1 },
    "College": { "answered": 1, "correct": 1 }
  },
  "stars": {
    "tossups": [
      {
        "id": "67a1b2c3d4e5f6a7b8c9d0e1",
        "questionText": "Two?",
        "answerText": "Two",
        "category": "Chemistry",
        "setName": "Set A",
        "round": "Round 2",
        "starredAt": "2023-11-14T22:16:40.000Z"
      }
    ],
    "bonuses": [
      {
        "id": "67a1b2c3d4e5f6a7b8c9d0e2",
        "questionText": "Lead in (1) Part one (2) Part two",
        "answerText": "(1) Ans one (2) Ans two",
        "category": "Physics",
        "setName": "Set A",
        "round": "Round 3",
        "starredAt": "2023-11-14T22:15:50.000Z"
      }
    ]
  },
  "misses": [
    {
      "id": "67a1b2c3d4e5f6a7b8c9d0e3",
      "questionText": "Tossup four?",
      "answerText": "Four",
      "givenAnswer": "bad room",
      "category": "Mathematics",
      "setName": "Set B",
      "packetName": "SEMIFINALS",
      "round": "Semifinals",
      "difficulty": 5,
      "difficultyLabel": "High School",
      "buzzpointIndex": 8,
      "answeredAt": "2026-03-01T12:05:00.000Z",
      "multiplayer": true,
      "mode": "room"
    }
  ],
  "sessions": [
    {
      "mode": "tournament",
      "format": "team",
      "startedAt": "2026-03-03T16:00:00.000Z",
      "endedAt": "2026-03-03T16:30:00.000Z",
      "questionsAnswered": 2,
      "correct": 1,
      "ppGained": 0,
      "score": 15,
      "setName": "Tourney Set",
      "round": "Round 1",
      "roundId": "r1",
      "tournamentName": "Spring Invitational",
      "status": "finished"
    },
    {
      "mode": "tournament",
      "format": "individual",
      "startedAt": "2026-03-02T15:00:00.000Z",
      "endedAt": "2026-03-02T15:20:00.000Z",
      "questionsAnswered": 3,
      "correct": 1,
      "ppGained": 0,
      "score": 15,
      "setName": "Tourney Set",
      "round": "Round 1",
      "roundId": "r1",
      "tournamentName": "Spring Invitational",
      "status": "finished"
    },
    {
      "mode": "room",
      "format": null,
      "startedAt": "2026-03-01T12:00:00.000Z",
      "endedAt": "2026-03-01T12:05:00.000Z",
      "questionsAnswered": 2,
      "correct": 1,
      "ppGained": 50,
      "score": 4,
      "setName": "Set B",
      "round": null,
      "roundId": null,
      "tournamentName": null,
      "status": null
    },
    {
      "mode": "solo",
      "format": null,
      "startedAt": "2026-03-01T10:00:00.000Z",
      "endedAt": "2026-03-01T10:10:00.000Z",
      "questionsAnswered": 2,
      "correct": 1,
      "ppGained": 100,
      "score": 4,
      "setName": "Set A",
      "round": null,
      "roundId": null,
      "tournamentName": null,
      "status": null
    }
  ],
  "textShortened": false
}
```

Example presence fields in `GET /api/player-links/stats`:

```json
{
  "username": "henry",
  "displayName": "Henry Reader",
  "pp": 148,
  "categoryPp": {
    "Biology": 100,
    "Chemistry": 0,
    "Physics": 50,
    "Mathematics": 0,
    "Earth and Space Science": 0,
    "Energy": 0
  },
  "questionsAnswered": 4,
  "correct": 2,
  "accuracy": 0.5,
  "lastPlayedAt": "2026-03-01T12:05:00.000Z",
  "lastSeenAt": "2026-03-03T16:29:40.000Z",
  "activeMode": "tournament"
}
```

A missing or bad token gets `401 { "error": "A valid link token is required." }`, the same as
`/stats`; disabled and banned linked players also get `401`. The activity endpoint reads only the
linked player's own rows and records, and never returns a password hash, email, token, token hash,
or another player's data.

The link endpoints accept JSON and send JSON (except `204`). `POST` is limited to 20 attempts per
IP and 5 failed attempts per username in 10 minutes; over the limit returns `429` with
`{ "error": "Too many link attempts..." }`. Responses use `Cache-Control: no-store`. The `GET`
endpoints have no extra per-token rate limit (nothing stricter than `/stats`). A player can
see the link date and revoke it from `/settings` ("Linked to a team app").

## Source Finder setup

Source Finder is optional. It forwards signed-in users' questions to a separate
reference-library service. Set these environment variables on the site server:

- `SOURCES_API_URL` — base URL of the reference library service. Required in production.
  In local development it defaults to `http://127.0.0.1:8771` when the variable is unset.
- `SOURCES_SECRET` — shared secret the service expects in the `X-Sources-Secret` header.
  Also required in production; set it to the same value as the service.

When `SOURCES_API_URL` or `SOURCES_SECRET` is unset in production, `GET /api/sources/status`
returns `{ "configured": false }`, the Source Finder page says it is not set up on this
deployment and hides the Ask box, and `POST /api/sources/ask` returns HTTP 503.
The other pages continue to work. To use Source Finder locally, start the service
on `http://127.0.0.1:8771` (or set `SOURCES_API_URL`) and set `SOURCES_SECRET` if
that service requires it. On Cloud Run (`K_SERVICE` is set), an HTTPS service URL
is called with a Google identity token from the metadata server. Other hosts call
the service with `SOURCES_SECRET` and no identity token.

## Built-in packets

The built-in library ships 49 sets: 35 official sets from the U.S. Department of Energy Office of
Science National Science Bowl and 14 third-party sets, with 712 packets, 17,384 toss-ups and 17,014
bonuses in total. The official part has High School sets 1–17, Middle School sets 1–16, and the four
Middle School sample rounds (Round Robin 2/5 and Double Elimination 1/3). The official sets use
per-set years from the National Science Bowl pages. Third-party sets are 5 MIT Invitational high
school sets from [ScienceBowlPrep](https://www.sciencebowlprep.com/questions/) and 9 high school sets
from non-official [SciBowlDB](https://scibowldb.com/browse) sources. Copies of official sets are not
duplicated. Recovered question blocks, parser fixes, and the mixed source data are kept in
`data/nsb-sample-packets.json.gz` and covered by `test/nsb-packets.test.js`. More packets come from
[sciencebowllibrary.org](https://www.sciencebowllibrary.org/).

Each toss-up and bonus in `data/nsb-sample-packets.json.gz` stores its category in `c` (one of the six
areas) and its subcategory in `s`. `server/nsb-packets.js` maps these to `category` and `subcategory`
when it loads the file, and the reader and category filter use those fields. The built-in bank is not
seeded into MongoDB; the server reads the shipped file directly, so a category fix reaches the live
site when the updated file is committed and deployed. User-uploaded sets live in MongoDB and need a
separate database update. Run `npm run category:audit` after changing categories; medium and low
findings are listed for review and do not fail the audit.

## Licence

MIT License. See [LICENSE](LICENSE) for the full text and attribution notices. Science Bowl and the
National Science Bowl are programs of the U.S. Department of Energy; this project is not affiliated
with or endorsed by DOE.
