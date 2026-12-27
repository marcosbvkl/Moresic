"""A song-first Discover page.

Use a small set of distinct music the listener has chosen. Every personalized
candidate must have a path back to that music. Keep the path so that the
listener can see why a song was picked or explore just one of those directions.
No audio, generated descriptions or remote analysis of the listening log.
"""
from __future__ import annotations

import heapq
import math
import re
import time
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

from . import recommendations as music, search
from .cache import DAY, HOUR
from .core import AppError
from .youtube import library

SCOPES = ("all", "fresh", "artists", "library")
MAX_SEEDS = 4
_REQUEST = 45
_PERIOD = 7 * DAY


def _artist(t: dict) -> str:
    return next((a["name"] for a in t.get("people") or () if a.get("name")), None) or (t.get("artists") or "").split(", ")[0]


def _basis(s: music.Song) -> str:
    if s.boost:
        return "You asked for more like this"
    if s.liked:
        return "You liked this song"
    if s.plays > 1:
        return f"You played this {s.plays} times"
    if s.plays or s.history:
        return "From your recent listening"
    if s.saved:
        return "From your bookmarks" if s.saved == "moment" else "From Listen later"
    return "From your playlists"


def _ok(rank: music.Ranker, s: music.Song) -> bool:
    t = s.track
    return bool(music._music(t) and s.key not in rank.muted and t["videoId"] not in rank.unplayable
                and t["videoId"] not in rank.p.blocked and not rank.p.artist_hidden(t)
                and not (rank.clean and t.get("explicit")) and rank.p.ratings.get(t["videoId"],t.get("like")) != "DISLIKE")


def _directions(rank: music.Ranker) -> list[music.Song]:
    """Strong explicit evidence first. Keep weaker choices for thin histories.

    Select the best representative of an artist instead of sampling tracks
    uniformly, which would overrepresent imports and very large discographies.
    """
    p = rank.p
    pool = p.diverse or p.pool
    favorites = p.favorites + p.recent + (rank.rng.sample(pool,360) if len(pool)>360 else pool)
    unique = {s.key: s for initial in favorites if (s:=rank._version(initial)) and s.people and _ok(rank,s)}
    choices = {}
    for s in unique.values():
        authority = (1.9*s.boost + 1.1*s.liked + min(1.6,s.played*.7) + min(.7,s.history)
                     + .2*bool(s.saved) + min(1.4, s.weight*.4))
        if s.last:
            authority += .7*math.exp((s.last-rank.now)/(7*DAY))
        authority += min(.6, math.log1p(p.positive[s.key[0]])*.15)
        authority -= min(1.8,rank.skipped[s.key[0]])
        # Refresh rotates the strongest directions without giving every track
        # in a big imported playlist a lottery ticket against a favorite.
        credit = s.key[0]
        if credit not in choices or choices[credit][0] < authority:
            choices[credit] = (authority,s)
    if not choices:
        return []
    options = heapq.nlargest(30,choices.values(),key=lambda it:it[0]+(rank.rng.random()*.35 if rank.variation else 0))
    human = [row for row in options if row[1].liked or row[1].boost or row[1].played>.35 or row[1].history or row[1].saved]
    # A listener with real signals should never see an unrelated imported
    # playlist promoted as a source simply to fill all four slots.
    pool = human or options
    noisy = [(score + rank.rng.random()*(1.6 if rank.variation else .25),s) for score,s in pool]
    result = []
    while noisy and len(result)<10:
        used = {p for seed in result for p in seed.homes if p!="LM"}
        artists = {a for seed in result for a in seed.people}
        def merit(row):
            strength,s = row
            overlap = any(a in artists for a in s.people)
            return strength - 1.0*overlap - .28*bool(used.intersection(s.homes))
        best = max(range(len(noisy)), key=lambda i:merit(noisy[i]))
        result.append(noisy.pop(best)[1])
    return result


def _prepare(p, groups, video_id, variation, exclude_ids, clean, scope, native=()):
    rank = music.Ranker(p,"familiar" if scope=="library" else "discover",variation,exclude_ids,video_id,clean=clean)
    for group in groups.values():
        if rank.now-group["at"] < _PERIOD:
            rank.suppress(group["tracks"])
    rank.suppress(native)
    choices = _directions(rank)
    if not video_id:
        anchors = {s.track["videoId"]:s for s in choices[:MAX_SEEDS]}
    else:
        known = p.songs.get(video_id)
        if not known:
            row = groups.get(video_id,{})
            meta = next((t for t in row.get("tracks",[]) if t.get("videoId")==video_id),None) or library.known_track(video_id)
            if music._music(meta):
                known = music.Song(meta)
        if (video_id in p.blocked or video_id in rank.unplayable or (known and not _ok(rank,known))):
            raise AppError("This song is hidden or filtered. Choose another starting song.")
        anchors = {video_id:known}
    for v,s in anchors.items():
        rank.blocked.add(v)
        if s:
            rank.use(s)
            rank.blocked_keys.add(s.key)
    return rank,choices,anchors


@dataclass(frozen=True,slots=True)
class Connection:
    score: float
    why: str
    via: str


_UNWANTED=re.compile(r"(?:\b(?:how to play|tutorial|reaction video|type beat|karaoke|speed up|sped up|"
                     r"nightcore|slowed (?:and )?reverb|bass boosted|[0-9]+ (?:hours?|horas?))\b|"
                     r"\b(?:cover|tribute|lesson|loop|reaction|tutorial)(?: version| video)?$)")


def _noise(t: dict) -> frozenset[str]:
    # Keep "Under Cover of Night", "Final Lesson" and "In the Loop".
    # Version tags in parentheses carry more evidence than bare title words.
    text=t["title"]
    noise=set()
    for label in re.findall(r"[\[(【]([^\])】]{1,120})[\])】]|\s[-—–]\s(.+)$",text):
        noise.update(search.versions(search.normal(label[0] or label[1])))
    bare=search.normal(text)
    if _UNWANTED.search(bare):
        noise.update(search.versions(bare)-{"other"})
        if re.search(r"\b(?:how to play|tutorial|reaction video|\d+ (?:hours?|horas?))\b",bare):
            noise.add("other")
    return frozenset(noise.intersection({"karaoke","cover","other","effect","fast","slow"}))


def _sounds_like_music(t: dict, versions=frozenset()) -> bool:
    if not music._music(t):
        return False
    duration = music._number(t.get("seconds"))
    if duration and (duration < 30 or duration > 1800):
        return False
    return not (_noise(t)-versions)


def _quality(t: dict) -> tuple:
    # Prefer the official recording over a lyrics upload from the same source.
    return (music._edition(t["title"],music._key(t)[0])[1] in {"lyrics","cover","altered"},
            bool(t.get("video")), not t.get("albumId"),not t.get("seconds"))


def recommend(p: music.Profile, groups: dict, native: list[dict], *, video_id="", variation=0,
              exclude_ids=(), clean=False, scope="all", limit=36) -> dict:
    """Rank connected songs, using one vote per recording and independent source.

    A playlist shared with a favorite is evidence, but a site-wide list of
    likes is not. A new artist can enter through a song station or by appearing
    alongside favorites on a listener-curated list. Generic charts can only
    supply candidates with actual connections unless there is no taste data.
    """
    rank, choices, anchors = _prepare(p,groups,video_id,variation,exclude_ids,clean,scope,native)
    proof = defaultdict(dict)
    played_by = defaultdict(dict)
    editions = {v: _noise(s.track) if s else frozenset() for v,s in anchors.items()}
    names = {v:(s.track["title"] if s else "your starting song") for v,s in anchors.items()}
    related = {}
    waiting = []

    def connect(key, v, strength, reason, via):
        old=proof[key].get(v)
        if old is None or strength>old.score:
            proof[key][v]=Connection(strength,reason,via)

    for v,s in anchors.items():
        row=groups.get(v,{})
        songs = row.get("tracks",()) if rank.now-row.get("at",0)<_PERIOD else ()
        if not songs:
            waiting.append(v)
        pool={}
        for t in songs:
            if (not _sounds_like_music(t,editions[v]) or t["videoId"] in rank.blocked
                    or p.artist_hidden(t) or (clean and t.get("explicit"))):
                continue
            key = music._key(t)
            if key in rank.blocked_keys:
                continue
            if key in pool:
                if _quality(t)<_quality(pool[key]):
                    pool[key]=t
                continue
            # Diminishing position evidence. A repeated result in two stations
            # is stronger than a copy of the first entry in a single station.
            weight = (.48 + .96/(1+len(pool)/10)) * (.84 if rank.now-row["at"]>DAY else 1)
            connect(key,v,weight,"Similar to "+names[v],"radio")
            if key[0] and len(pool)<16:
                played_by[key[0]].setdefault(v,weight)
            pool[key]=t
        if pool:
            rank.add(list(pool.values()),"radio","",.65)
        if s:
            related[v]={pid for pid in s.homes if pid!="LM" and len(p.lists[pid]["tracks"])<=300}
    if anchors:
        rank.local(fitting=True)
    # Fresh catalogue tracks by connected artists can fill gaps even when
    # today's radio order contains nothing but already played recordings.
    rank.add([t for t in native if _sounds_like_music(t)],"home","From YouTube Music",.62)
    credits={v:music._ArtistIndex.build(music._credits(s.track)) for v,s in anchors.items() if s}
    starting_artists=music._ArtistIndex.build(credit for s in anchors.values() if s for credit in music._credits(s.track))
    def is_new(t):
        return bool(music._people(t) and not p.known_artist(t) and not starting_artists(t))
    for key,pick in list(rank.candidates.items()):
        s=pick.song
        t=s.track
        # A tagged edition is eligible when it came from a matching seed.
        allowed = frozenset().union(*(editions[v] for v in proof.get(key,())))
        if (not _sounds_like_music(t,allowed)
                or (scope in ("fresh","artists") and not pick.fresh)
                or (scope=="artists" and not is_new(t))
                or (scope=="library" and not (s.homes or s.saved or s.liked or t.get("inLibrary")))):
            rank.candidates.pop(key)
            continue
        for v,seed in anchors.items():
            if not seed:
                continue
            album=seed.track.get("albumId")
            if album and album==t.get("albumId"):
                connect(key,v,1.27,"On the same album as "+names[v],"album")
            if credits[v](t):
                same=bool(s.key[0] and s.key[0]==seed.key[0])
                connect(key,v,1.08 if same else .81,
                        "More from "+_artist(t) if same else "Shares a credit with "+names[v],"artist")
            common=related[v].intersection(s.homes)
            if common:
                pid=min(common,key=lambda pid:(len(p.lists[pid]["tracks"]),pid))
                size=len(p.lists[pid]["tracks"])
                title=p.lists[pid].get("title") or "your playlist"
                connect(key,v,.53+14/(20+size),"With "+names[v]+" in "+title,"playlist")
            elif s.key[0] and s.key[0] in rank.neighbors and rank.neighbors[s.key[0]] in related[v]:
                title=p.lists[rank.neighbors[s.key[0]]].get("title") or "your playlist"
                connect(key,v,.64,"An artist from "+title,"neighbor")
        for v,strength in played_by.get(key[0],{}).items():
            connect(key,v,strength*.36,"An artist from "+names[v]+" radio","artist_radio")
        links=proof.get(key,{})
        if not links:
            if anchors:
                rank.candidates.pop(key)
            else:
                pick.reason="From YouTube Music"
            continue
        ordered=sorted(links,key=lambda v:-links[v].score)
        first=links[ordered[0]]
        strong=[v for v in ordered if links[v].via!="artist_radio"]
        if len(strong)>=2:
            pick.reason=f"Fits {names[strong[0]]} and {names[strong[1]]}"
        else:
            pick.reason=first.why
        # Reward several independent station matches. Merely being on a
        # crowded list with several seeds is weaker than an exact radio vote.
        distinct=sum(1 for link in links.values() if link.via=="radio")
        pick.score+=1.4*first.score + min(2.7,1.65*max(0,distinct-1)+.52*max(0,len(strong)-1))
        if pick.fresh and is_new(t):
            pick.score+=.29
    results=rank.take(limit)
    for t in results:
        links=proof.get(music._key(t),{})
        t["links"]=[{"id":v,"via":edge.via,"why":edge.why}
                    for v,edge in sorted(links.items(),key=lambda it:-it[1].score)]
        t["newArtist"]=bool(t["fresh"] and is_new(t))
    all_seeds={v:{**music._public(s.track),"basis":"Your selection" if video_id else _basis(s)}
               for v,s in anchors.items() if s}
    return {"tracks":results,"seeds":list(all_seeds.values()),"directions":[
        {**music._public(s.track),"basis":_basis(s)} for s in choices if s.track["videoId"]!=video_id
    ],"personalized":bool(anchors),"partial":bool(waiting),"scope":scope,"sources":rank.sources}


def _native(account,groups):
    tracks=(music._native(account,"get_home",{"shelves":12}) or music._native(account,"get_home",{}))
    tracks+=music._native(account,"get_explore",{})
    for key in ("*home","*explore"):
        if key in groups and time.time()-groups[key]["at"]<3*DAY:
            tracks+=groups[key]["tracks"]
    return tracks


def discover(ctx, log: Path, video_id="", scope="all", variation=0, exclude_ids=(), clean=False,
             local_only=False, limit=36):
    if video_id and not re.fullmatch(r"[\w-]{1,80}",video_id):
        raise AppError("Pick a starting song from search or your library.")
    if scope not in SCOPES:
        raise AppError("Choose an available discovery filter.")
    account=library.account_key if local_only else music._online_account()
    p=music.profile(log)
    if p.account!=account:
        raise AppError("Your account changed. Reopen Discover.")
    groups=music._catalog(account)
    params=dict(video_id=video_id,scope=scope,variation=variation,exclude_ids=exclude_ids,clean=clean,limit=limit)
    waiting=[]
    if not local_only:
        ctx.check()
        deadline=time.monotonic()+music._COLD_WAIT
        # Sample likes once for a signed-in listener whose local library hasn't
        # been opened yet. This sample never impersonates the entire Liked list.
        sample=None
        if not video_id and not p.pool and account and library.account and "LM" not in p.lists:
            sample=music._request(account,"*likes")
            if sample:
                music._wait(ctx,[sample],False,min(deadline,time.monotonic()+1.4))
                waiting.append(sample)
            p=music.profile(log)
        if p.account!=account or library.account_key!=account:
            raise AppError("Your account changed. Reopen Discover.")
        native=_native(account,groups)
        _,_,anchors=_prepare(p,groups,video_id,variation,exclude_ids,clean,scope,native)
        available=not anchors and native and bool(recommend(p,groups,native,**params)["tracks"])
        wants=list(anchors) or ([] if available else ["*home","*explore"])
        warm=any(groups.get(v) for v in wants)
        for v in wants:
            row=groups.get(v,{})
            if time.time()-row.get("at",0)>HOUR or (not v.startswith("*") and row.get("requested",0)<_REQUEST):
                job=music._request(account,v,requested=_REQUEST,urgent=bool(video_id))
                if job:
                    waiting.append(job)
        if warm:
            deadline=min(deadline,time.monotonic()+music._WARM_WAIT)
        if waiting:
            music._wait(ctx,waiting,warm,deadline)
        groups=music._catalog(account)
        p=music.profile(log)
        # A tiny likes sample can arrive while the public shelves load. Use
        # the time left in this same request to fetch its actual neighbors.
        if (not anchors and p.pool and p.account==account and library.account_key==account
                and time.monotonic()<deadline):
            _,_,added=_prepare(p,groups,video_id,variation,exclude_ids,clean,scope,_native(account,groups))
            jobs=[music._request(account,v,requested=_REQUEST) for v in added
                  if time.time()-groups.get(v,{}).get("at",0)>HOUR]
            if jobs:
                music._wait(ctx,jobs,False,deadline)
                waiting.extend(j for j in jobs if j)
                groups=music._catalog(account)
                p=music.profile(log)
    if account!=library.account_key or account!=p.account:
        raise AppError("Your account changed. Reopen Discover.")
    data=recommend(p,groups,_native(account,groups),**params)
    if account!=library.account_key:
        raise AppError("Your account changed. Reopen Discover.")
    data["pending"]=any(not job.is_set() for job in waiting)
    return data
