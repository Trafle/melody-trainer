# Вгадай мелодію · тренер

Phone-first trainer for naming Ukrainian hits (1991–2026) from their intro. Each song plays in an embedded YouTube player from 0 s up to the first sung line.

- `public/` — the static app (no build step), deployed by Amplify.
- `pipeline/build_pool.py` — builds `public/songs.json` automatically: Deezer top tracks for the artists in `data/artists.csv` (plus `data/seed_songs.csv`), YouTube ids via song.link, vocal start from LRCLIB synced lyrics. Results are cached in `data/cache.json`.
- `.github/workflows/build-pool.yml` — runs the pipeline weekly or on demand (Actions → Build song pool → Run workflow). A run that hits the time budget commits what it has; the next run continues.

To change the song mix, edit `data/artists.csv` (artist, quota) and rerun the workflow.
