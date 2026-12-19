"""Re-apply the vocal and originals checks to the published list (public/songs.json) without a full
pool rebuild: drops covers/remakes/re-recordings and marks each song's most recognizable break."""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_pool as bp

bp.load_cache()
songs = json.load(open(bp.OUT_PATH, encoding="utf-8"))
WANTED = os.path.join(bp.DATA, "inst_wanted.json")
wanted = json.load(open(WANTED, encoding="utf-8")) if os.path.exists(WANTED) else []
ids = {x["id"] for x in songs}
songs += [x for x in wanted if x["id"] not in ids]  # songs that waited for a backing track
missing = {}
kept, wanted = bp.split_short(bp.apply_vocal_check(songs, missing), missing)
json.dump(wanted, open(WANTED, "w", encoding="utf-8"), ensure_ascii=False)
with open(bp.OUT_PATH, "w", encoding="utf-8") as f:
    json.dump(kept, f, ensure_ascii=False, separators=(",", ":"))
print(len(songs), "->", len(kept), missing, "with hook:", sum(1 for x in kept if "hook" in x), "with instrumental:", sum(1 for x in kept if "inst" in x))
