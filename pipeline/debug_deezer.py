"""Prints raw Deezer answers for a few artists/songs the pipeline can't find (diagnostics only)."""
import json, urllib.request, urllib.parse
def g(path, **p):
    url = f"https://api.deezer.com/{path}?{urllib.parse.urlencode(p)}"
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "pool-bot"}), timeout=30) as r:
            return json.loads(r.read())
    except Exception as e:
        return {"exc": str(e)}
for a in ["Океан Ельзи", "Okean Elzy", "MELOVIN", "ВВ", "Воплі Відоплясова", "Злата Огнєвич"]:
    d = g("search/artist", q=a, limit=5)
    print("ARTIST", a, "->", d.get("error") or d.get("exc") or [(x["id"], x["name"], x.get("nb_fan")) for x in d.get("data", [])])
for q in ['artist:"Океан Ельзи" track:"Там де нас нема"', "Океан Ельзи Там де нас нема", "Okean Elzy Там, де нас нема", "Ірина Білик Ну і хай"]:
    d = g("search", q=q, limit=5)
    print("SEARCH", q, "->", d.get("error") or d.get("exc") or [(x["id"], x["artist"]["name"], x["title"]) for x in d.get("data", [])])
