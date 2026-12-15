"""Run the YouTube lookup step outside Actions (needs YT_API_KEY env); all other data must already be cached."""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_pool as bp
bp.get_json = lambda *a, **k: None  # no Deezer/LRCLIB from here; everything needed is cached
_orig = bp.vocal_start_ms
def cached_vms(s):
    return bp.cache["lrclib"].get(str(s["id"]))
bp.vocal_start_ms = cached_vms
bp.main()
