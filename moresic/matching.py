"""Choose recordings for imports, playlist repairs and failed playback.

Interactive search should suggest neighboring results. Here the caller may act
on just one result, so refuse to guess when the evidence points to another
artist, part, recording or version. Everything below uses catalogue metadata.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache

from . import search

_SEPARATOR = re.compile(r"\s+(?:[-–—|−]|::)\s+|\s*[–—]\s*")
_BY = re.compile(r"\s+(?:by|por)\s+", re.I)
_DECORATION = re.compile(
    r"(?:(?:the )?official |oficial |full |original |hd |hq |4k |music )*"
    r"(?:audio|video(?: clip)?|music video|audio only|lyric(?:s)?(?: video)?|visuali[sz]er|clipe(?: oficial)?|"
    r"videoclipe|letra|legendado|hd|hq|4k|explicit|mv|公式 ?mv|官方音[樂乐][錄录]影[帶带]|공식 뮤직비디오|"
    r"(?:(?:19|20)\d\d )?remaster(?:ed|izad[oa])?(?: \d{4})?)"
    r"(?: (?:hd|hq|official|oficial|4k|version|audio|video))*$"
)
_ANNOTATION = re.compile(r"\s*[\(\[【]([^)\]】]{1,150})[)\]】]")
_FEATURE = re.compile(r"\b(?:ft|feat(?:uring)?|part(?:icipacao)? especial)\b")
_JOIN = re.compile(r"\s*(?:,|&|;|、|／)\s*|\s+(?:and|x|e|y)\s+",re.I)
_NUMBERS = re.compile(r"\d+")
_MOVEMENTS = re.compile(r"\b(?:x{1,4}(?:ix|iv|v?i{0,3})|ix|iv|v|vi{1,3}|i{1,3})\b")
_VERSIONS = (
    (r"ao vivo|en vivo|en directo|live", "live"), (r"unplugged|acustic[oa]|acoustic", "acoustic"),
    (r"remix(?:ed)?", "remix"), (r"instrumental|sem voz", "instrumental"),
    (r"playback|karaoke", "karaoke"), (r"radio edit|radio version", "radio edit"),
    (r"extended(?: mix| version| edit)?", "extended mix"), (r"a ?cap+ella", "acapella"),
)
_NOISE = re.compile(r"\b(?:karaoke|tribute|covers?|type beats?|reaction|bass boosted|nightcore|tutorial|speed up)\b")
_EDITION = re.compile(r"\b(?:acoustic|live|instrumental|karaoke|remix|acapella|radio edit|extended mix)\b")
_BRACKETS = re.compile(r"^\s*(?:\d{1,3}[.)]\s+|[-•]\s+)")
_DURATION = re.compile(r"\s+[\[(](\d{1,2}):([0-5]\d)[])]\s*$")


@lru_cache(maxsize=2048)
def _normalized_title(value: str) -> str:
    def strip_tag(match):
        text = search.normal(match[1])
        return " " if _DECORATION.fullmatch(text) else " " + text + " "

    clean = _ANNOTATION.sub(strip_tag, value)
    parts = _SEPARATOR.split(clean)
    while len(parts) > 1 and _DECORATION.fullmatch(search.normal(parts[-1])):
        parts.pop()
    text = search.normal(" ".join(parts))
    text = re.sub(r" (?:official (?:music )?(?:audio|video|mv)|(?:music )?video oficial|lyric(?:s)? video|"
                  r"公式 ?mv|官方音[樂乐][錄录]影[帶带]|공식 뮤직비디오)$", "", text)
    text = re.sub(r" (?:\d{4} )?remaster(?:ed|izad[oa])?(?: \d{4})?$", "", text)
    for aliases, label in _VERSIONS:
        text = re.sub(r"\b(?:" + aliases + r")\b", label, text)
    text = re.sub(r"\b(?:versao|version) (acoustic|live|instrumental|karaoke|remix)\b",r"\1",text)
    return re.sub(r"\b(acoustic|live|instrumental|karaoke|remix) (?:version|versao)\b", r"\1", text)


def _artist(text: str) -> str:
    return re.sub(r"(?: topic| ?vevo| official(?: channel)?| oficial)$", "", search.normal(text)).strip()


@lru_cache(maxsize=4096)
def _split_features(value: str, byline=False) -> tuple[str, tuple[str,...]]:
    """Extract credits without swallowing later annotations or editions.

    A guest name must be credited somewhere. Words in the song title are not
    credits, even when they happen to be the same as the requested artist.
    """
    names = []
    versions = []

    def split(fragment: str) -> str:
        parts = _FEATURE.split(search.normal(fragment))
        for group in parts[1:]:
            # Preserve any version after an unbracketed credit, e.g.
            # "Song feat. Singer - Radio Edit".
            group = group.strip()
            if not byline and (marker := search.ODD.search(group) or _EDITION.search(group)):
                versions.append(group[marker.start():])
                group = group[:marker.start()].strip()
            if group:
                names.append(group)
        return parts[0].strip()

    def take(match):
        raw = match[1]
        if _FEATURE.match(search.normal(raw)):
            split(raw)
            return " "
        return match[0]

    clean = _ANNOTATION.sub(take, value)
    label = _artist(clean) if byline else _normalized_title(clean)
    core = split(label)
    return " ".join([core,*versions]).strip(), tuple(dict.fromkeys(names))


def _credits(track: dict) -> tuple[str, ...]:
    people = [p["name"] for p in track.get("people") or () if isinstance(p, dict) and isinstance(p.get("name"), str)]
    artists = track.get("artists") or ""
    return tuple(dict.fromkeys(a for a in map(_artist, [artists, *people, *artists.split(", ")]) if a))


@lru_cache(maxsize=4096)
def _pair(left: str, right: str) -> float:
    """Symmetric whole-field similarity. Two query words cannot share a match."""
    if not left or not right:
        return 0.0
    if left == right:
        return 1.0
    if _NUMBERS.findall(left) != _NUMBERS.findall(right) or _MOVEMENTS.findall(left) != _MOVEMENTS.findall(right):
        return 0.0
    a, b = left.replace(" ", ""), right.replace(" ", "")
    if a == b:
        return 0.985
    if min(len(a), len(b)) <= 3:
        return 0.0
    if len(a) <= 48 and len(b) <= 48 and search.near(a, b, 1):
        return 0.89 if len(a) > 5 else 0.8
    # Long names with different final movements are common in classical music.
    # Complete shared prefixes alone cannot identify these.
    query, target = left.split(), right.split()
    if len(query) > 42 or len(target) > 42:
        return 0.0
    unmatched = list(target)
    exact = 0
    remaining = []
    for term in query:
        if term in unmatched:
            unmatched.remove(term)
            exact += 1
        else:
            remaining.append(term)
    if not remaining and not unmatched:
        return 0.95 if len(query) > 2 else 0.89
    score = exact
    missing = []
    for term in remaining:
        if not unmatched or len(term) < 4:
            missing.append(term)
            continue
        matches = [(search.likeness(term, word), i) for i, word in enumerate(unmatched)
                   if len(word) >= 4 and abs(len(term)-len(word)) <= 2]
        strength, i = max(matches, default=(0, 0))
        if strength >= .67:
            score += min(.83, strength + .04)
            unmatched.pop(i)
        else:
            missing.append(term)
    total = 2 * score / (len(query) + len(target))
    # Refuse e.g. "Part One" vs "Part Two", and a title shared as the prefix
    # of a longer, different song. An omitted leading article is benign.
    if any(term not in search.SMALL for term in [*missing,*unmatched]):
        total = min(.65, total)
    if (left.removeprefix("the ") == right.removeprefix("the ") and len(a) >= 4):
        total = max(total, .97)
    return total


@dataclass(frozen=True, slots=True)
class Request:
    artist: str
    title: str
    seconds: int = 0
    album: str = ""
    artist_id: str = ""
    explicit: bool | None = None
    reversible: bool = False
    unsplit: str = ""
    guests: tuple[str,...] = ()
    specified_album: bool = False

    @property
    def query(self) -> str:
        return self.unsplit or " ".join((self.artist, self.title)).strip()


def parse(line: str, original: dict | None = None) -> Request:
    if original is not None:
        credits = original.get("people") or [{}]
        artist_names = (original.get("artists") or "").split(", ")
        guests = [p.get("name") for p in credits[1:] if p.get("name")] or artist_names[1:]
        return Request(credits[0].get("name") or artist_names[0],
                       original.get("title") or "", int(original.get("seconds") or 0),
                       original.get("album") or "", credits[0].get("id") or "", original.get("explicit"),
                       guests=tuple(map(_artist,guests)))
    text = _BRACKETS.sub("", line.strip())[:300]
    duration = _DURATION.search(text)
    seconds = 60 * int(duration[1]) + int(duration[2]) if duration else 0
    if duration:
        text = text[:duration.start()]
    q = search.read(text) if ":" in text else None
    if q and q.title and q.artist:
        return Request(q.artist, q.title, seconds, q.album, specified_album=bool(q.album))
    parts = _SEPARATOR.split(text, maxsplit=1)
    # "Song - Live" is a title with a version suffix, not an artist and a song.
    if len(parts) == 2 and not (_DECORATION.fullmatch(search.normal(parts[1]))
                                or _EDITION.fullmatch(_normalized_title(parts[1]))):
        return Request(parts[0], parts[1], seconds, reversible=True)
    parts = _BY.split(text, maxsplit=1)
    if len(parts) == 2:
        return Request(parts[1], parts[0], seconds, unsplit=text)
    return Request("", text, seconds)


def _direct(artist: str, title: str, track: dict, credits: tuple[str, ...], guests=()) -> float:
    wanted, title_guests = _split_features(title)
    found, actual_guests = _split_features((track.get("title") or "")[:400])
    artist, byline_guests = _split_features(artist,True)
    if not found or not wanted:
        return 0.0
    people = set(actual_guests)
    names = []
    for name in credits:
        main, others = _split_features(name,True)
        names.append(main)
        people.update(others)
    who = max((_pair(artist, credit) for credit in names), default=0.0) if artist else 1.0
    people.update(name for name in names if not artist or name != artist)
    for guest in (*guests,*title_guests,*byline_guests):
        if guest not in people and not all(part in people for part in _JOIN.split(guest)):
            return .46
    if artist and found.startswith(artist + " ") and who > .7:
        # Many official videos include the artist a second time in their title.
        if found != wanted:
            found = found[len(artist)+1:]
    if not artist and credits:
        # Unstructured pasted names may use either order with no separator.
        for credit in sorted(credits, key=len, reverse=True):
            if wanted.startswith(credit + " ") and wanted != found:
                wanted = wanted[len(credit)+1:]
                break
            if wanted.endswith(" " + credit) and wanted != found:
                wanted = wanted[:-len(credit)-1]
                break
    what = _pair(wanted,found)
    if who < .73 or what < .73:
        return min(who, what, .62)
    if search.versions(wanted) != search.versions(found) or _EDITION.findall(wanted)!=_EDITION.findall(found):
        return .48
    if any(_NOISE.search(label) and label != artist for label in credits) and not _NOISE.search(wanted):
        return .45
    return .56 * what + .44 * who


def likeness(request: Request, track: dict) -> float:
    if not track.get("videoId") or not track.get("title") or track.get("episode") or track.get("available") is False:
        return 0
    credits = _credits(track)
    score = _direct(request.artist, request.title, track, credits,request.guests)
    if request.reversible and request.artist:
        score = max(score, _direct(request.title, request.artist, track, credits) - .035)
    if request.unsplit:
        # "By" and "por" occur within song titles too. The unsplit title must
        # match as a whole, and catalogue recall must preserve those words.
        if _normalized_title(request.unsplit) == _normalized_title(track["title"]):
            score = max(score, .975)
    verified_artist = False
    if request.artist_id:
        ids = [p["id"] for p in track.get("people", []) if isinstance(p, dict) and p.get("id")]
        verified_artist = request.artist_id in ids
        if ids and request.artist_id not in ids:
            # Official topic and music-video channels may have different IDs.
            score -= .065 if track.get("video") else .18
    length = int(track.get("seconds") or 0)
    if length > 0 and request.seconds > 0:
        difference = abs(length - request.seconds)
        # A matching channel ID and exact title can resolve a different album
        # cut. Without both, require a substantially closer running time.
        tolerance = .30 if verified_artist and score >= .98 else .18
        if difference > max(20, tolerance * request.seconds):
            return min(score, .58)
        score -= min(.09, difference * .004)
    if request.album and search.normal(request.album) != search.normal(track.get("album")):
        if request.specified_album:
            score = min(.70,score)
        elif track.get("album"):
            score -= .03
    if track.get("video"):
        score -= .04
    if track.get("like") == "DISLIKE":
        score -= .04
    if request.explicit is False and track.get("explicit"):
        return min(score, .58)
    return max(0.0, score)


def rank(request: Request, items: list[dict], avoid=()) -> list[tuple[float,dict]]:
    by_id = {}
    for i, item in enumerate(items):
        if not isinstance(item, dict) or item.get("videoId") in avoid:
            continue
        score = likeness(request,item)
        if score < .4:
            continue
        score -= min(i, 30) * .0007
        v = item["videoId"]
        if v not in by_id or score > by_id[v][0]:
            by_id[v] = (score,item)
    return sorted(by_id.values(), key=lambda pair: -pair[0])


def confident(request: Request, ranked: list[tuple[float,dict]]) -> dict | None:
    if not ranked or ranked[0][0] < .825:
        return None
    score, first = ranked[0]
    for other, track in ranked[1:]:
        if score - other > .045:
            break
        if search.same_song(first) == search.same_song(track):
            continue
        if _artist(first.get("artists") or "") != _artist(track.get("artists") or ""):
            # Same title by different artists, or two plausible spellings.
            if not request.artist or request.unsplit or score < .955:
                return None
        elif score < .93 and _normalized_title(first["title"]) != _normalized_title(track["title"]):
            return None
    return first
