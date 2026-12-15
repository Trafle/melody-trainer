"""Compute mid-song vocal-free breaks (from LRCLIB synced lyrics) for every track with a known
first-vocal time, and store them in data/breaks.json. Runs in GitHub Actions (LRCLIB is reachable there)."""
import os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_pool as bp

bp.load_cache()
ids = [k for k, v in bp.cache["lrclib"].items() if v is not None and k in bp.cache["track"]]
store = bp.breaks_store()
todo = [k for k in ids if k not in store]
print(f"{len(ids)} tracks with timings, {len(todo)} to do")
t0 = time.time()
for i, k in enumerate(todo):
    t = bp.cache["track"][k]
    bp.vocal_breaks(t)
    if i % 50 == 0:
        bp.save_breaks()
        print(i, round(time.time() - t0), "s")
bp.save_breaks()
have = sum(1 for k in ids if store.get(k))
print(f"done: {have} of {len(ids)} tracks have at least one break")
