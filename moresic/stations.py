"""Mood radio and multi-song mixes.

Only candidate metadata is cached. Selection runs against the current profile,
explicit feedback, session exclusions and artist history on every request.
"""
from __future__ import annotations

import re
import threading
import time
from collections import Counter, defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from . import recommendations as music
from .cache import DAY, HOUR, pages
from .core import AppError
from .search import normal
from .youtube import library


@dataclass(frozen=True, slots=True)
class Style:
    label: str
    primary: str
    alternate: str
    terms: str

    @property
    def keywords(self) -> tuple[str, ...]:
        return tuple(" " + normal(term) + " " for term in self.terms.split("|"))


# Two independent catalogue descriptions per style. The playlist phrases are
# deliberately more specific than either prompt to keep local matches relevant.
STYLES = {
    "focus": (
        Style("Piano","minimal instrumental study piano","peaceful solo piano music","piano|pianoforte|pianista|estudo de piano"),
        Style("Lo-fi","lofi study beats instrumental","lo-fi hip hop focus","lo fi|lofi|study beats|chillhop|beats para estudar"),
        Style("Ambient","deep focus ambient electronic","ambient instrumental concentration","ambient|ambiente|deep focus|soundscapes|drone"),
    ),
    "energy": (
        Style("Dance","upbeat dance electronic workout","dance club house hits","dance|edm|club hits|house music|balada eletronica|danca"),
        Style("Rock","high energy alternative rock","workout rock anthems","rock|metal|punk|grunge|rock nacional"),
        Style("Pop","upbeat running pop","uplifting power pop","pop|dance pop|upbeat|pop nacional|kpop"),
    ),
    "chill": (
        Style("Indie","chill indie dream pop","indie folk slow gems","indie|dream pop|shoegaze|indie folk"),
        Style("Beats","mellow chillhop beats","instrumental downtempo electronica","downtempo|chillhop|chill beats|trip hop|lofi"),
        Style("Acoustic","soft acoustic folk","chill acoustic guitar sessions","acoustic|acustica|acustico|violao|folk|unplugged"),
    ),
    "night": (
        Style("R&B","late night alternative rnb","slow jams r&b","rnb|r and b|r b|slow jams"),
        Style("Electronic","night drive synthwave","atmospheric electronic after hours","synthwave|after hours|night drive|darkwave|electronic|eletronica"),
        Style("Soul","midnight mellow soul","smooth neo soul","neo soul|soul|quiet storm|motown|neosoul"),
    ),
    "jazz": (
        Style("Cool jazz","classic cool instrumental jazz","small group cool jazz standards","jazz|bebop|swing|blue note|bop"),
        Style("Bossa nova","bossa nova jazz Brasil","bossa nova brasileira classicos","bossa|bossa nova|samba jazz|bossa nova brasileira"),
        Style("Modern","contemporary instrumental jazz","nu jazz jazz fusion","jazz|jazz fusion|nu jazz|jazz contemporaneo"),
    ),
    "unwind": (
        Style("Acoustic","relaxing acoustic singer songwriter","quiet unplugged guitar","unplugged|acoustic|acustica|acustico|violao|guitar"),
        Style("Classical","gentle classical chamber music","soft classical strings adagio","classical|classica|erudita|adagio|concerto|chamber|quartet|sonata"),
        Style("Nature","peaceful nature ambient soundscapes","ambient rainforest ocean meditation","natureza|nature|rainforest|forest sounds|ocean waves|chuva|meditation|meditacao"),
    ),
}
_MOOD = {
    "focus":"focus|study|concentration|estudo|estudar|foco|concentracao",
    "energy":"workout|running|energy|upbeat|academia|treino|energia|corrida",
    "chill":"chill|chillout|tranquilo|calma|relax",
    "night":"night|midnight|evening|noite|madrugada|late night",
    "jazz":"jazz|bossa|bebop",
    "unwind":"unwind|quiet|calm|sleep|relax|relaxar|descanso|dormir|paz",
}
_LABEL = {"focus":"Focus","energy":"Energy","chill":"Chill","night":"Late night","jazz":"Jazz","unwind":"Unwind"}

# Neither partial failures nor old-age entries can poison a new mix. Coalesce
# repeated requests across the page, Play button and other open windows.
_lock = threading.Lock()
_slots = threading.BoundedSemaphore(4)
_inflight: dict[tuple,threading.Event] = {}
_retry: dict[tuple,float] = {}


def _cached(account: str, text: str):
    return pages.get(pages.key(account, "station_candidates", {"q":text}))


def _search(account: str, text: str, ask: Callable) -> threading.Event | None:
    key = (account,text)
    with _lock:
        if key in _inflight:
            return _inflight[key]
        if len(_inflight) >= 16 or time.monotonic() < _retry.get(key,0):
            return None
        event = _inflight[key] = threading.Event()

    def run():
        try:
            # Queue quick style switches behind the four network slots. Each
            # caller still has a single deadline covering both searches.
            if not _slots.acquire(timeout=4):
                return
            try:
                if library.account_key != account:
                    return
                tracks = [music._public(t) for t in ask(text,"songs",48) if isinstance(t,dict) and t.get("videoId")]
            finally:
                _slots.release()
            if tracks and library.account_key == account:
                pages.put(pages.key(account,"station_candidates",{"q":text}),"station_candidates",tracks[:48])
        except (AppError, KeyError, AttributeError, TypeError, ValueError, OSError):
            pass
        finally:
            with _lock:
                _inflight.pop(key,None)
                _retry[key] = time.monotonic() + 25
                while len(_retry)>96:
                    _retry.pop(next(iter(_retry)))
                event.set()
    threading.Thread(target=run,name="Moresic mood",daemon=True).start()
    return event


def _verify(account: str):
    if library.account_key != account:
        raise AppError("The account changed. Open this station again.")


def _metadata(t: dict) -> str:
    return " " + normal(" ".join(str(t.get(k) or "") for k in ("title","album","artists"))) + " "


def _matches(text: str, words) -> bool:
    return any(word in text for word in words)


_NOISE = re.compile(r"\b(?:karaoke|reaction|tutorial|how to|type beat|sped up|slowed reverb|"
                    r"podcast|lesson|aula de|como tocar|playback|advertisement|[0-9]+ (?:hours?|horas?))\b")


def _suitable(t: dict, clean: bool) -> bool:
    if not music._music(t) or (clean and t.get("explicit")) or t.get("like")=="DISLIKE":
        return False
    duration=music._number(t.get("seconds"))
    return (not duration or 38 <= duration <= 1200) and not _NOISE.search(_metadata(t))


def _local_mood(p: music.Profile, rank: music.Ranker, mood: str, style: Style) -> None:
    """Prefer real curation (playlist names) to coincidental title words."""
    keywords = style.keywords
    topics = tuple(" " + normal(v) + " " for v in _MOOD[mood].split("|"))
    source = {}
    for pid,pl in p.lists.items():
        if pid in ("LM","SE"):
            continue
        name = " " + normal(pl.get("title") or "") + " "
        if _matches(name,keywords):
            source[pid] = 1.7 + .65 * _matches(name,topics)
        elif _matches(name,topics):
            source[pid] = .6
    # Library evidence is bounded even for a six-figure collection.
    if len(p.pool) <= 1800:
        candidates = p.pool
    else:
        focused = [s for s in p.pool if any(pid in source for pid in s.homes)]
        candidates = {s.key:s for s in (p.favorites+rank.rng.sample(focused,min(580,len(focused)))+
                      rank.rng.sample(p.pool,850))}.values()
    for song in candidates:
        t = song.track
        pid = max((pid for pid in song.homes if pid in source), key=source.get,default=None)
        strength = source.get(pid,0)
        subject = _metadata(t)
        tagged = _matches(subject,keywords)
        if not tagged and strength < 1:
            continue
        if not _suitable(t,rank.clean):
            continue
        evidence = (p.lists[pid].get("title") or "") if pid else ""
        label = ("From " + evidence) if evidence else "In your library · " + style.label
        rank._offer(song, "library", strength + .95*tagged, label)


def mood_tracks(p: music.Profile, mood: str, style: Style, responses, mode="mix", variation=0,
                exclude_ids=(), clean=False, limit=36):
    rank = music.Ranker(p, mode, variation, exclude_ids, clean=clean)
    for pool in responses:
        rank.suppress(pool)
    _local_mood(p,rank,mood,style)
    keywords = style.keywords
    label = _LABEL[mood] + " · " + style.label
    # Reciprocal rank fusion across queries. A duplicate response within one
    # query votes only once, and repeated uploads can't swamp a smaller source.
    relevance, overlap = Counter(), Counter()
    for songs in responses:
        valid = [t for t in songs if _suitable(t,clean)]
        covered = set()
        for position, t in enumerate(valid):
            key = music._key(t)
            if key not in covered:
                covered.add(key)
                relevance[key] += 6/(6+position)
                overlap[key] += 1
        rank.add(valid,"catalog",label,.65)
    for key, item in rank.candidates.items():
        item.score += relevance[key] + .85*(overlap[key]>1)
        if _matches(_metadata(item.song.track),keywords):
            item.score += .72
        if overlap[key]>1 and item.source=="catalog":
            item.reason = "Strong match for " + style.label
    selected = rank.take(limit)
    return {"tracks":selected, "sources":rank.sources, "mode":mode, "title":label,
            "personalized":bool(p.pool), "hidden":p.hidden}


def mood_station(ctx, log: Path, ask: Callable, mood: str, style: int, mode: str, variation: int,
                 exclude_ids: list, clean: bool, local_only: bool, limit: int):
    if mood not in STYLES or not 0<=style<len(STYLES[mood]):
        raise AppError("Choose a style in this mood station.")
    card = STYLES[mood][style]
    queries = [card.primary,card.alternate]
    if not local_only:
        music._online_account()
    account = library.account_key
    responses = [_cached(account,q) for q in queries]
    if not local_only:
        jobs = [_search(account,q,ask) for q,saved in zip(queries,responses) if not saved or saved[1]>6*HOUR]
        if jobs:
            music._wait(ctx, jobs, bool(any(responses) or library.cached_playlists()))
            responses = [_cached(account,q) for q in queries]
    _verify(account)
    songs = [saved[0] for saved in responses if saved and saved[1]<21*DAY]
    data = mood_tracks(music.profile(log),mood,card,songs,mode,variation,exclude_ids,clean,limit)
    _verify(account)
    data["partial"] = len(songs)<2
    return data


def _balance(shortlist: list[dict], evidence: dict, limit: int) -> list[dict]:
    """Expose all the selected influences, without forcing a low-quality pick.

    Keep the personal ranking as a prior. A recording connected to two seeds
    counts half toward each. The short lookahead prevents one prolific seed
    dominating the opening and spaces lead artists through the resulting mix.
    """
    out, remaining = [], list(enumerate(shortlist))
    exposure = Counter()
    while remaining and len(out)<limit:
        previous = [music._key(t)[0] for t in out[-3:]]
        def cost(pair):
            n,t = pair
            key = music._key(t)
            supports = evidence.get(key,{})
            repeated = sum(exposure[seed] for seed in supports)/len(supports) if supports else 0
            penalty = sum((3,7,18)[3-len(previous)+i] for i, artist in enumerate(previous) if artist and key[0]==artist)
            # Costs are in positions in the already ranked shortlist.
            return n + 4.5*repeated + penalty
        at = min(range(min(len(remaining),16)),key=lambda i:cost(remaining[i]))
        _,choice = remaining.pop(at)
        out.append(choice)
        supporters = evidence.get(music._key(choice),{})
        for seed in supporters:
            exposure[seed] += 1/len(supporters)
    return out


def blend_tracks(p: music.Profile, seed_ids: list[str], groups: dict, mode="mix", variation=0, exclude_ids=(),
                 clean=False, limit=36):
    """Combine personal radio neighborhoods, album credits and co-curated playlists.

    Only evidence tied to a chosen anchor enters the pool. A general home or
    library item isn't a suitable substitute when there is no connection.
    """
    rank = music.Ranker(p, mode, variation, exclude_ids, clean=clean)
    anchors, stations = {}, {}
    for v in seed_ids:
        row = groups.get(v,{})
        pool = row.get("tracks",[]) if rank.now-row.get("at",0)<7*DAY else []
        seed = p.songs.get(v)
        metadata = next((t for t in pool if t.get("videoId")==v),None)
        if metadata and (not music._music(metadata) or p.artist_hidden(metadata) or metadata.get("like")=="DISLIKE" or
                         (clean and metadata.get("explicit"))):
            continue
        if seed is None:
            metadata = metadata or library.known_track(v)
            if music._music(metadata):
                seed = music.Song(metadata)
        if v in p.blocked or (seed and (p.artist_hidden(seed.track) or seed.key in rank.muted or seed.track.get("like")=="DISLIKE" or
                                       (clean and seed.track.get("explicit")))):
            continue
        if seed and any(s and s.key == seed.key for s in anchors.values()):
            continue
        anchors[v] = seed
        stations[v] = pool
        if seed:
            rank.use(seed)
            rank.blocked_keys.add(seed.key)
            if seed.key[0]:
                rank.queue = (rank.queue+[seed.key[0]])[-4:]
    rank.blocked.update(seed_ids)
    for pool in stations.values():
        rank.suppress(pool)
    if len(anchors) < 2:
        raise AppError("Choose at least two different recordings that match your preferences.")
    rank.local(fitting=True)
    evidence = defaultdict(dict)
    for v, tracks in stations.items():
        seed = anchors[v]
        reason = ("Similar to " + seed.track["title"]) if seed else "From a selected song’s radio"
        relevant = [t for t in tracks if music._music(t) and t["videoId"] not in seed_ids and
                    not (clean and t.get("explicit"))]
        rank.add(relevant, "radio", reason, .94)
        for i,t in enumerate(relevant):
            # Score a single recording once in each neighborhood, even if the
            # catalogue returned an album track, single and video together.
            evidence[music._key(t)].setdefault(v, 8/(8+i))
    homes = {v:set(pid for pid in s.homes if pid!="LM" and len(p.lists[pid]["tracks"])<=400)
             for v,s in anchors.items() if s}
    for key,pick in list(rank.candidates.items()):
        song = pick.song
        for v,seed in anchors.items():
            if seed is None:
                continue
            same_release = seed.track.get("albumId") and seed.track["albumId"]==song.track.get("albumId")
            same_artist = set(seed.people).intersection(song.people)
            shared_list = homes[v].intersection(song.homes)
            if shared_list or same_release or same_artist:
                weight = .38 + .19*bool(shared_list) + .22*bool(same_release) + .14*bool(same_artist)
                evidence[key][v] = max(weight, evidence[key].get(v,0))
        proof = evidence.get(key)
        if not proof:
            rank.candidates.pop(key)
            continue
        pick.score += min(2.4,sum(proof.values())*.75 + .98*(len(proof)-1))
        titles = [anchors[v].track["title"] for v in proof if anchors[v]]
        if len(proof)>1:
            pick.reason = ("Connects " + " and ".join(titles[:2])) if len(titles)>=2 else "Fits multiple starting songs"
    shortlist = rank.take(min(125, limit+16))
    result = _balance(shortlist,evidence,limit)
    return {"mode":mode, "tracks":result, "seeds":[music._public(s.track) for s in anchors.values() if s],
            "personalized":True, "sources":rank.sources, "hidden":p.hidden,
            "partial":len(anchors)<len(seed_ids) or any(not t for t in stations.values())}


def blend(ctx, log: Path, video_ids: list[str], mode: str, variation: int, exclude_ids: list[str], clean: bool,
          local_only: bool, limit: int):
    seeds = list(dict.fromkeys(v.strip() for v in video_ids if v.strip()))
    if not 2<=len(seeds)<=4 or not all(re.fullmatch(r"[\w-]{1,80}",v) for v in seeds):
        raise AppError("Choose two to four different songs to blend.")
    account = library.account_key if local_only else music._online_account()
    groups = music._catalog(account)
    if not local_only:
        ctx.check()
        profile = music.profile(log)
        jobs = [music._request(account,v,requested=36) for v in seeds
                if v not in profile.blocked and time.time()-groups.get(v,{}).get("at",0)>HOUR]
        if jobs:
            music._wait(ctx,jobs,any(groups.get(v) for v in seeds) or bool(profile.pool))
            groups=music._catalog(account)
    _verify(account)
    data=blend_tracks(music.profile(log),seeds,groups,mode,variation,exclude_ids,clean,limit)
    _verify(account)
    return data
