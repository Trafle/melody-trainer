# ВММ — Вгадай мелодію Марічка

A trainer for the TV and YouTube game «Вгадай мелодію»: it plays the chorus of a hit without the words, you name the song.
Ukrainian and foreign radio hits, two to one. Works on a phone and on a computer, installs as an app, keeps the progress of
several devices together.

https://main.d2tdfsbofils1k.amplifyapp.com

## Where things are

| | |
|---|---|
| `public/` | the app: plain HTML, CSS and JavaScript modules, no build step, no dependencies |
| `backend/` | progress sync: one AWS Lambda behind a function URL, one DynamoDB table, sign-in with Google |
| `data/` | the songs and everything known about their videos |
| `pipeline/` | Python scripts (standard library only) that turn `data/` into the list the app downloads |
| `tests/` | what must keep working |

`public/js/core.js` holds the rules without any page: how well a song is known, when it returns, which one comes next, which
part of it plays, how two devices' progress is united, search. `player.js` is YouTube with a second player that buffers the next
song, `play.js` the game, `store.js` the saved progress, `sync.js` the account.

## Songs

`data/pool.json` is the list, one song per line, edited by hand. Never a Russian artist or a song in Russian:
`data/never.json` names those that must not come back. Only original studio recordings and their backing tracks.

| field | meaning |
|---|---|
| `aka`, `feat` | another spelling to find it by, a guest |
| `yt` | the original recording |
| `back` | the backing track, when the automatic choice is wrong |
| `chorus` | second of the original where the chorus starts, when the automatic choice is wrong |
| `ytChorus` | the same for the `yt` video, when it is a music video that tells a story before the music |
| `vocalMs`, `breaks`, `hook` | where nobody sings on the original, and which of those parts is the riff |
| `wait`, `drop`, `same` | not published: nothing to play yet, why it was removed, the id it is a duplicate of |

A backing track reaches the app only after somebody has looked at it. `data/checked.json` then says by how many seconds its words
come later than on the original, or in words why it can't be used (`"voice"`, `"remix"`, …). The other files are made by the
scripts: `videos.json` (can a video be embedded, how long it is), `lines.json` (when lyric lines are sung and which repeat, never
the words themselves), `chorus.json`, `backing.json`, and the titles of karaoke channels in `karaoke_index.json` and
`search_hits.json`.

After changing any of it, `npm run songs` writes the list again, `public/songs.min.json`.

What needs the YouTube API (videos that disappeared, recordings still missing) runs in GitHub under Actions → Refresh song data.
It is started by hand, takes about three minutes and lists new backing tracks to look at. The scripts that first collected the
songs from Deezer are in the history, up to commit a1ca96e.

## Changing the app

There is nothing to install: `npm start` serves it on http://localhost:8000. After any change in `public/` run `npm run stamp`: it
gives the service worker a new version, and that is how installed copies notice an update.

`npm test` runs everything in about half a minute: the rules, the sync server, the song list, and the app in a browser with a
stand-in for YouTube (this part needs [Playwright](https://playwright.dev) with Chromium).

The saved progress is worth more than anything else here. It lives in `localStorage` under `gm-trainer-v1` and in the table
`melody-trainer-progress`; both are only ever united, never replaced. `tests/test_lambda.py` checks that Python and JavaScript unite
them alike, so change `merge()` in `core.js` and in `lambda_function.py` together.

## Publishing

By hand to Amplify (app `d2tdfsbofils1k`, eu-central-1, branch `main`): zip the contents of `public/`, `CreateDeployment`, upload the
zip to the address it returns, `StartDeployment`. Response headers are in `customHttp.yml` and are set with `UpdateApp`
(`customHeaders`). The Lambda `melody-trainer-progress` is `backend/lambda_function.py`, with `TABLE` and `GOOGLE_CLIENT_ID` in its
environment.

`public/songs.json` is the list in the format of the first version. Copies of the app that haven't updated yet ask for it; it can go
in spring 2027.

Fonts: [Manrope](https://github.com/sharanda/manrope) and [Unbounded](https://github.com/w3f/unbounded), SIL Open Font License 1.1
(`public/fonts/OFL.txt`).
