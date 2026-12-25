"""Does this YouTube video hold the backing track of this song (judge) or its studio recording (judge_original)?

One place for every rule about video titles, used when a video is picked and when the published list is
re-checked. Everything here is offline and covered by tests/test_matching.py.

A backing track matches only when
  * its title names the song (whole words, any mix of Cyrillic and Latin spelling), and
  * it names the artist: in the title, or because the artist's own channel uploaded it. A title without
    any artist passes only if nothing else is left in it that could be another performer, and
  * it says it is a karaoke / instrumental version, and nothing says it is a remix, a live take,
    a solo-instrument cover, a version with vocals or a version in another language.
"""
import difflib
import functools
import re
import unicodedata

TRANSLIT = dict(zip("абвгґдеєжзиіїйклмнопрстуфхцчшщьюя",
                    ["a", "b", "v", "h", "g", "d", "e", "ie", "zh", "z", "y", "i", "i", "i", "k", "l", "m", "n", "o", "p",
                     "r", "s", "t", "u", "f", "kh", "ts", "ch", "sh", "shch", "", "iu", "ia"]))
# Letters of the Russian spelling of the same names ("Скрябин", "Плач Еремии").
TRANSLIT.update({"ы": "y", "э": "e", "ё": "e", "ъ": ""})

# Other names a performer goes by in video titles.
ALIASES = {
    "воплі відоплясова": ["вв", "vv"],
    "бумбокс": ["boombox", "бумбокс"],
    "океан ельзи": ["okean elzy", "ое"],
    "скрябін": ["кузьма скрябін", "кузьма", "skriabin", "skryabin"],
    "kalush": ["kalush orchestra", "калуш"],
    "kalush orchestra": ["kalush", "калуш"],
    "the hardkiss": ["hardkiss", "хардкісс"],
    "tnmk": ["тнмк", "танок на майдані конго"],
    "тнмк": ["tnmk", "танок на майдані конго"],
    "брати гадюкіни": ["гадюкіни", "гади"],
    "тартак": ["tartak"],
    "mad heads": ["mad heads xl", "медхедс"],
    "dzidzio": ["дзідзьо"],
    "дзідзьо": ["dzidzio"],
    "monatik": ["монатік", "монатик"],
    "jamala": ["джамала"],
    "джамала": ["jamala"],
    "onuka": ["онука"],
    "go_a": ["go a", "goa"],
    "без обмежень": ["bez obmezhen"],
    "p!nk": ["pink"],
    "pink": ["p!nk"],
    "ke$ha": ["kesha"],
    "kesha": ["ke$ha"],
    "*nsync": ["nsync", "n sync"],
    "a-ha": ["aha", "a ha"],
    "beyoncé": ["beyonce"],
    "blink-182": ["blink 182"],
    "t.a.t.u.": ["tatu"],
    "alyona alyona": ["альона альона"],
    "мішель андраде": ["michelle andrade"],
    "злата огнєвич": ["zlata ognevich"],
    "сергій бабкін": ["serhii babkin"],
    "дахабраха": ["dakhabrakha"],
    "мері": ["mary"],
}

INST_WORDS = re.compile(
    r"instrumental|karaoke|караоке|minus|мінус|минус|backing track|без слів|без вокалу|без голосу|"
    r"off vocal|no vocals?|інструментал|фонограма|\bспівай|minusovka", re.I)

# Not the studio arrangement, or not vocal-free. Words that are part of the song title are ignored.
BAD_WORDS = re.compile(
    r"\b(live|concert|концерт\w*|наживо|unplugged|acoustic|акустик\w*|акустичн\w*|cover|кавер\w*|"
    r"remix|ремікс|ремикс|rmx|mash ?up|medley|попурі|techno|phonk|drill|lo-?fi|lofi|8 ?d|8 ?bit|nightcore|"
    r"slowed|sped ?up|speed ?up|reverb|bass ?boosted|epic version|orchestral|symphonic|оркестр\w*|"
    r"music box|piano|піаніно|фортепіано|пианино|guitar|гітар\w*|гитар\w*|ukulele|укулеле|violin|скрипк\w*|cello|sax\w*|саксофон\w*|"
    r"flute|сопілк\w*|bandura|бандур\w*|drum\w*|bass cover|bass tab|tutorial|lesson|урок\w*|synthesia|sheet music|ноти|ноты|chords|акорди|аккорды|"
    r"acapp?ella|a ?capp?ella|vocals only|with (lead |guide |the )?vocals?|lead vocals?|guide vocals?|з вокалом|з голосом|"
    r"караоке[- ]?плюс|плюс|plus version|reaction|teaser|тизер|shorts|1 hour|mix ?tape|dance version|"
    r"demo|rehearsal|репетиц\w*|parody|пароді\w*|пародия|ai cover|cover by|remake|edm version|club mix|extended mix)\b", re.I)

# A version in Russian (or of a Russian performer) is never acceptable (RULE #1).
RUSSIAN_VERSION = re.compile(r"(#|\b)(рус|русск\w*|russian|rus)\b|по-русски|на русском|neverlove", re.I)
RU_LETTERS = re.compile(r"[ыэъё]", re.I)
RU_WORDS = re.compile(r"\b(подпишись|подписывайтесь|тренды|минусовк\w*|минус|песн\w*|слова|текст песни|и)\b", re.I)
# Whole channels that never give a clean backing track of the record: piano and guitar covers, a person
# singing over karaoke, and channels that present themselves as Russian (RULE #1).
BAD_CHANNELS = re.compile(r"piano|guitar|гітар|гитар|covers?\b|кавер|hotmelody|vovaart|us nomads|олексій артеменко|"
                          r"moscow|москв|russia|росси|щас спою|sputnik", re.I)
BACKING_VOCALS = re.compile(r"\bбек\b|бек-?вокал|бэк-?вокал|with back(ing|ground)? vocals?|\(back(ing)? vocals?\)", re.I)

KEY_CHANGE = re.compile(r"\b(lower|higher|low|high|female|male|original) key\b|\bkey of\b|[-+]\d ?(semi|key|st)|тональн\w*|\b(male|female) version\b", re.I)

# Words that karaoke uploads add to a title; whatever is left after removing them, the song title and the
# channel name is a hint that the video belongs to somebody else.
FILLER = re.compile(
    r"\b(official|офіційн\w*|video|відео|видео|audio|аудіо|hd|hq|4k|1080p|720p|full|version|версія|версия|original|оригінал\w*|"
    r"with|on screen|on|screen|lyrics?|lyric|text|текст\w*|слова|слів|words?|song|songs|пісн\w*|песн\w*|music|музика|sing|along|singalong|"
    r"in the style of|made famous by|made popular by|as made|originally performed by|performed by|by|from|the|and|та|і|й|и|a|an|to|of|"
    r"hits?|хіт\w*|хит\w*|укра\w*|ukrain\w*|new|новинка|best|топ|top|studio|quality|якіст\w*|для|співу|вокалу|вокал\w*|голос\w*|"
    r"feat|ft|featuring|prod|official|channel|канал|track|tracks|backing|minus|мінус\w*|минус\w*|plus|"
    r"instrumental\w*|інструментал\w*|karaoke|караоке|cc|cdg|mp3|mp4|free|download|no|without|vocals?|off|"
    r"subscribe|подпишись|підпишись|тренд\w*|tiktok|тікток|inst|tik|tok|yt|instagram|інстаграм|инстаграм|www|com|ak|a|k|"
    r"duet|дует|stereo|short|radio|edit|remaster(ed)?|single|album|eurovision|євробачення|esc|\d{4})\b", re.I)


def norm(s):
    """Lower case, one apostrophe, no brackets or featured artists, words separated by one space."""
    s = unicodedata.normalize("NFKC", s or "").lower()
    s = s.replace("’", "'").replace("ʼ", "'").replace("`", "'")
    s = re.sub(r"\(.*?\)|\[.*?\]", "", s)
    s = re.sub(r"\b(feat|ft)\.?\s.*$", "", s)
    return re.sub(r"[^\w']+", " ", s).strip()


@functools.lru_cache(maxsize=200000)
def latin_key(word):
    """Loose Latin spelling, so "Океан Ельзи" = "Okean Elzy", "MÉLOVIN" = "Melovin", "Кораблi" = "Кораблі"."""
    s = "".join(TRANSLIT.get(ch, ch) for ch in unicodedata.normalize("NFKC", word or "").lower())
    s = "".join(ch for ch in unicodedata.normalize("NFKD", s) if not unicodedata.combining(ch))
    s = s.replace("kh", "h").replace("y", "i").replace("j", "i").replace("$", "s").replace("ø", "o").replace("ß", "ss")
    return re.sub(r"[^a-z0-9]", "", re.sub(r"(.)\1+", r"\1", s))


@functools.lru_cache(maxsize=200000)
def fold(text):
    """The words of a text in that loose spelling, as a tuple."""
    text = unicodedata.normalize("NFKC", text or "").lower().replace("’", "'").replace("ʼ", "'").replace("`", "'")
    return tuple(k for k in (latin_key(w) for w in re.split(r"[^\w'$!]+|_", text)) if k)


def find_run(words, run):
    """Index where `run` occurs as consecutive words, or -1."""
    n = len(run)
    for i in range(len(words) - n + 1):
        if words[i:i + n] == run:
            return i
    return -1


def _close(a, b):
    return a == b or (min(len(a), len(b)) >= 5 and difflib.SequenceMatcher(None, a, b).ratio() >= 0.84)


def _find_loose(words, run):
    """Like find_run, but tolerates small spelling differences in long words (Еремии / Єремії)."""
    n = len(run)
    for i in range(len(words) - n + 1):
        if all(_close(x, y) for x, y in zip(words[i:i + n], run)):
            return i
    return -1


def artist_names(artist):
    """Every spelling of the artist to look for: full name, name without "The", aliases, each of a duo."""
    base = norm(artist)
    names = {base, artist}
    for key in (artist.lower().strip(), base):
        names.update(ALIASES.get(key, []))
    for part in re.split(r"\s*(?:,|&| x | feat\.? | ft\.? | та | і | and | vs\.? )\s*", artist, flags=re.I):
        if len(part.strip()) > 2:
            names.add(norm(part))
    out = set()
    for n in names:
        f = fold(n)
        if not f:
            continue
        out.add(f)
        if f[0] == "the" and len(f) > 1:
            out.add(f[1:])
    return out


def has_artist(text, artist):
    words = fold(text)
    glued = "".join(words)
    for name in artist_names(artist):
        if len("".join(name)) < 2:  # "ВВ" folds to the preposition "в": look for it as it is written
            if any(len("".join(fold(a))) < 2 and re.search(rf"(?<!\w){re.escape(a)}(?!\w)", text.lower())
                   for a in [artist.lower(), *ALIASES.get(artist.lower().strip(), [])]):
                return True
            continue
        if find_run(words, name) >= 0 or _find_loose(words, name) >= 0:
            return True
        if len(name) >= 2 and all(w in words for w in name) and len("".join(name)) >= 8:  # "Соловій Христина"
            return True
        if len("".join(name)) >= 6 and "".join(name) in glued:  # "OkeanElzy", "#Vivienne#Mort"
            return True
    return False


def title_variants(title):
    """The song title, also without a "(...)" or " - ..." tail and with the bracketed part kept."""
    out = []
    for t in (title, re.sub(r"\(.*?\)|\[.*?\]", " ", title), re.split(r"\s+[-–]\s+|\s*/\s*", title)[0]):
        f = fold(re.sub(r"\b(feat|ft)\.?\s.*$", "", t, flags=re.I))
        if f and f not in out:
            out.append(f)
    return out


def has_title(vtitle, song):
    """Whether the video title holds the song title, or its other spelling `aka`, as whole words."""
    words, artist = fold(vtitle), song["artist"]
    for t in title_variants(song["title"]) + title_variants(song.get("aka", "")):
        for name in artist_names(artist):
            # "KOZAK SIROMAHA - Засвіт встали козаченьки" names the artist, not the song "Сіромаха".
            i = find_run(words, name)
            if len(t) < len(name) and find_run(name, t) >= 0 and i >= 0:
                words = words[:i] + words[i + len(name):]
        if find_run(words, t) >= 0:
            return True
        # Two-word-plus titles may be glued or hyphenated differently ("24/02", "3AM").
        if len("".join(t)) >= 7 and "".join(t) in "".join(words):
            return True
    return False


def bad_words(vtitle, title="", artist=""):
    """Reject markers in the video title that aren't words of the song title or the artist name."""
    own = set(fold(title)) | set(fold(artist))
    return [m.group(0) for m in BAD_WORDS.finditer(vtitle.replace("_", " ")) if not set(fold(m.group(0))) <= own]


SEGMENTS = re.compile(r"\s[-–—]+\s*|\s*[-–—]+\s|[|()\[\]~#•·/\\\"«»“”„:!?]+|\s{2,}|,\s")


def longer_title(vtitle, channel, song):
    """Extra words right next to the song title: "Нікому то не треба" isn't "Не треба"."""
    text = re.sub(r"https?://\S+|www\.\S+|@[\w.]+", " ", vtitle).replace("_", " ")
    drop = set(fold(channel or ""))
    for n in artist_names(song["artist"]):
        drop.update(n)
    full = set(fold(song["title"]))
    best = None
    for seg in SEGMENTS.split(text):
        words = fold(seg)
        for t in title_variants(song["title"]):
            i = find_run(words, t)
            if i < 0:
                continue
            rest = words[:i] + words[i + len(t):]
            keep = [w for w in rest if w not in drop and w not in full and w not in _filler_words(seg) and not w.isdigit()]
            if best is None or len(keep) < len(best):
                best = keep
    return best or []


@functools.lru_cache(maxsize=50000)
def _filler_words(seg):
    return frozenset(w for m in FILLER.finditer(seg) for w in fold(m.group(0)))


def leftover(vtitle, channel, song):
    """Words of the title that are neither the song, the artist, the channel nor karaoke boilerplate."""
    text = re.sub(r"https?://\S+|www\.\S+|@[\w.]+", " ", vtitle)
    text = re.sub(r"#", " ", text)
    text = FILLER.sub(" ", text.replace("_", " "))
    drop = set(fold(channel))
    for t in title_variants(song["title"]):
        drop.update(t)
    for n in artist_names(song["artist"]):
        drop.update(n)
    return [w for w in fold(text) if w not in drop and not w.isdigit() and len(w) > 1]


def judge(vtitle, channel, song, need_inst=True):
    """(ok, reason). Reasons: title, not-instrumental, russian, channel, version:<word>, other-artist:<words>."""
    if not has_title(vtitle, song):
        return False, "title"
    if RUSSIAN_VERSION.search(vtitle) and not RUSSIAN_VERSION.search(song["title"]):
        return False, "russian"
    if BAD_CHANNELS.search(channel or "") and not has_artist(channel, song["artist"]):
        return False, "channel"
    if need_inst and not (INST_WORDS.search(vtitle) or INST_WORDS.search(channel or "")):
        return False, "not-instrumental"
    bad = bad_words(vtitle, song["title"], song["artist"])
    if bad:
        return False, "version:" + bad[0].lower()
    if has_artist(vtitle, song["artist"]) or has_artist(channel or "", song["artist"]):
        return True, "artist"
    # No artist named: fine for "Мінус НЕ СПИ МОЯ РІДНА ЗЕМЛЯ", not for another performer's song.
    rest = leftover(vtitle, channel or "", song)
    if len(title_variants(song["title"])[0]) >= 3 and not rest:
        return True, "title-only"
    return False, "other-artist:" + " ".join(rest[:5])


# Uploads that carry the song's name but not its studio recording: another take, mix or language, altered sound.
OTHER_TAKE = re.compile(
    r"\b(isolated|behind the scenes|choreography|sing-?along|performance|performs?|sessions?|quarantine|show|шоу|"
    r"tour|tv|festival|fest|фестиваль|виступ\w*|making of|story|xxv|re-?record\w*|re-?work\w*|\d+ ?(hz|hertz)|pop ?up|"
    r"(?!album|original|single|radio|official|full|video|explicit|clean|remaster(ed)?|lyrics?|hd|hq|uncut|main|studio|cd|long|short)\w+ version|"
    r"(?!original|album|radio|single|video|main)\w+ mix|(?!оригінальн|повн|студійн|альбомн)\w+ верс\w+)\b|#?athome\b", re.I)
IN_BRACKETS = re.compile(r"\(([^()]*)\)|\[([^\[\]]*)\]")


def later_take(vtitle, song):
    """"(Trafalgar Square 2001)", "(Atlas 2026)": words with a year after the song came out mean a concert or a re-recording."""
    for a, b in IN_BRACKETS.findall(vtitle):
        text = a or b
        years = [int(y) for y in re.findall(r"\b((?:19|20)\d\d)\b", text)]
        if years and max(years) > song["year"] and not re.search(r"remaster|anniversary|edition|album|альбом|video|audio|прем", text, re.I) and leftover(text, "", song):
            return True
    return False


def judge_original(vtitle, channel, song):
    """(ok, reason) for the studio recording with vocals; reasons as in judge()."""
    if not has_title(vtitle, song):
        return False, "title"
    if RUSSIAN_VERSION.search(vtitle) and not RUSSIAN_VERSION.search(song["title"]):
        return False, "russian"
    if not has_artist(vtitle, song["artist"]) and not any(has_artist(channel or "", a) for a in (song["artist"], song.get("feat")) if a):
        return False, "other-artist"
    own = set(fold(song["title"])) | set(fold(song["artist"]))
    for pattern in (INST_WORDS, OTHER_TAKE):
        for g in pattern.finditer(vtitle.replace("_", " ")):
            if not set(fold(g.group(0))) <= own:
                return False, "version:" + g.group(0).lower()
    bad = bad_words(vtitle, song["title"], song["artist"])
    if bad:
        return False, "version:" + bad[0].lower()
    if later_take(vtitle, song):
        return False, "version:later"
    return True, "artist"


GUIDE_MELODY = re.compile(r"\(melody\)", re.I)  # an instrument plays what the singer sings


def penalty(vtitle, channel):
    """Soft minus points for otherwise fine videos: changed key, Russian-language title, a guide melody."""
    p = 0.0
    if GUIDE_MELODY.search(vtitle):
        p += 1.0
    if KEY_CHANGE.search(vtitle):
        p += 2.0
    if RU_LETTERS.search(vtitle) or RU_WORDS.search(vtitle):
        p += 0.8
    if BACKING_VOCALS.search(vtitle):
        p += 1.5  # the backing singers often sing the title in the chorus
    return p
