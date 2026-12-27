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
  `{ "username", "displayName", "pp", "categoryPp", "questionsAnswered", "correct", "accuracy", "lastPlayedAt" }`.
  `pp` and `categoryPp` use the same PP formula as the player's profile and category leaderboards;
  `accuracy` is a fraction from 0 to 1; `lastPlayedAt` is an ISO date or `null`. A missing or bad
  token gets `401 { "error": "A valid link token is required." }`.
- `DELETE /api/player-links` with the same bearer token revokes it and returns `204`. Calling it
  again with the same token also returns `204`.

The link endpoints accept JSON and send JSON (except `204`). `POST` is limited to 20 attempts per
IP and 5 failed attempts per username in 10 minutes; over the limit returns `429` with
`{ "error": "Too many link attempts..." }`. Responses use `Cache-Control: no-store`. A player can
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

## Licence

MIT License. See [LICENSE](LICENSE) for the full text and attribution notices. Science Bowl and the
National Science Bowl are programs of the U.S. Department of Energy; this project is not affiliated
with or endorsed by DOE.
