"use strict";
/* One parser for playlist filtering, search refinements and suggestions. Keep source offsets for
   highlighting in the original script. A WeakMap lets old lists go when the user leaves a page. */
const trackFilter = (() => {
  const cache = new WeakMap();
  const segments = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
  const tokens = /(?:[\p{L}\p{N}]\.)+[\p{L}\p{N}]\.?(?![\p{L}\p{N}])|[\p{L}\p{M}\p{N}]+(?:[’ʼ‘'＇$!@][\p{L}\p{M}\p{N}]+)*|[&＆]/gu;
  const special = { "æ": "ae", "œ": "oe", "ø": "o", "ł": "l", "đ": "d", "ð": "d", "ı": "i", "ß": "ss",
    "$": "s", "!": "i", "@": "a", "&": "and", "ς": "σ" };
  function clean(value) {
    if (/^[a-z0-9]+$/i.test(value)) return value.toLowerCase();
    return value.normalize("NFKC").toLowerCase().replace(/[À-ɏḀ-ỿ]+/gu, word => word.normalize("NFD").replace(/\p{M}/gu, ""))
      .replace(/[\u0640\u064b-\u065f\u0670\u06d6-\u06ed]/gu, "")
      .replace(/[æœøłđðıß$!@&ς’ʼ‘'.]/gu, c => special[c] || "");
  }
  function normal(value) {
    return (String(value ?? "").match(tokens) || []).map(clean).join(" ");
  }
  function parse(text, device = false) {
    const parts = { terms: [], artist: "", album: "", title: "", exclude: [], quoted: {}, playlist: "", states: [] };
    const source = String(text ?? "").slice(0, 300).replace(/[“”„«»＂]/g, '"');
    for (const m of source.matchAll(/(?:^|\s)(?:(artist|artista|[aá]lbum|title|t[ií]tulo|in|is):\s*|(-)(?=\S))?(?:"([^"]*)("|$)|(\S+))/gi)) {
      const value = (m[5] || m[3] || "").trim();
      if (!value || /^(?:artist|artista|[aá]lbum|title|t[ií]tulo|in|is):$/i.test(value)) continue;
      if (m[2]) parts.exclude.push(value);
      else if (m[1]) {
        const name = normal(m[1]), field = ({ artista: "artist", titulo: "title" })[name] || name;
        if (device && name === "in") parts.playlist = value;
        else if (device && name === "is") parts.states.push(normal(value));
        else if (name === "is" || name === "in") parts.terms.push(m[0].trim());
        else { parts[field] = value; parts.quoted[field] = !!m[4]; }
      } else parts.terms.push(m[4] ? '"' + value + '"' : value);
    }
    return parts;
  }

  /* At most two edits; a swap of adjacent letters counts as one. Numeric identifiers stay literal. */
  function near(a, b, budget) {
    if (Math.abs(a.length - b.length) > budget) return false;
    if (!budget) return a === b;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (i === Math.min(a.length, b.length)) return true;
    const x = a.slice(i + 1), y = b.slice(i + 1), left = budget - 1;
    return near(x, y, left) || near(x, b.slice(i), left) || near(a.slice(i), y, left) ||
      (a[i] === b[i + 1] && a[i + 1] === b[i] && near(x.slice(1), y.slice(1), left));
  }
  function clause(value, field = "", exact = false) {
    const text = normal(value), size = text.length, compact = text.replaceAll(" ", "");
    const continuous = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0e00-\u0e7f]/u.test(text);
    const typos = !exact && size >= 4 && size <= 40 && !/[\s\d]/u.test(text);
    const answers = new Map();
    function close(word) {
      if (!typos || word.length < size - 2) return false;
      let answer = answers.get(word);
      if (answer === undefined) {
        answer = near(text, word, size >= 8 ? 2 : 1) || (word.length > size && near(text, word.slice(0, size), 1));
        answers.set(word, answer);
      }
      return answer;
    }
    function literal(label) {
      if (!label) return false;
      if (exact && !continuous) return (" " + label + " ").includes(" " + text + " ");
      return label.includes(text) || (size >= 4 && compact === label.replaceAll(" ", ""));
    }
    return { text, field, exact, continuous, typos, literal, close };
  }

  function fields(track) {
    const title = track.title, artists = track.kind === "artist" ? title : track.artists;
    const album = track.kind === "album" ? title : track.album;
    let item = cache.get(track);
    if (!item || item.title !== title || item.artists !== artists || item.album !== album ||
        item.subtitle !== track.subtitle || item.homes !== track.in) {
      const labels = { title: normal(title), artists: normal(artists), album: normal(album) };
      if (track.subtitle || Array.isArray(track.in)) labels.other = normal([track.subtitle, ...(track.in || [])].join(" "));
      item = { title, artists, album, homes: track.in, subtitle: track.subtitle, labels, all: Object.values(labels) };
      cache.set(track, item);
    }
    return item;
  }
  function accepts(item, rule, fuzzy) {
    const labels = rule.field ? [item.labels[rule.field]] : item.all;
    if (labels.some(rule.literal)) return true;
    if (!fuzzy || !rule.typos) return false;
    item.words ||= Object.fromEntries(Object.entries(item.labels).map(([k, v]) => [k, v.split(" ")]));
    return rule.field ? item.words[rule.field].some(rule.close) : Object.values(item.words).some(words => words.some(rule.close));
  }

  /* Build the index-to-source map only for visible labels. Folded units from a ligature, an accent
     or an emoji sequence all refer back to their original grapheme. Always escape the raw text. */
  function highlight(value, rules, fuzzy) {
    const raw = String(value ?? "");
    if (!raw || !rules.length) return esc(raw);
    const offsets = [], spans = [], words = [];
    let text = "";
    for (const match of raw.matchAll(tokens)) {
      const word = clean(match[0]);
      if (!word) continue;
      if (text) { text += " "; offsets.push(null); }
      const from = match.index, to = from + match[0].length;
      words.push({ from, to, word });
      if (word.length === match[0].length) {
        for (let i = from; i < to; i++) offsets.push([i, i + 1]);
      } else if (segments) {
        const map = [];
        for (const {segment, index} of segments.segment(match[0])) {
          const span = [from + index, from + index + segment.length];
          for (let i = clean(segment).length; i; i--) map.push(span);
        }
        offsets.push(...(map.length === word.length ? map : Array(word.length).fill([from, to])));
      } else offsets.push(...Array(word.length).fill([from, to]));
      text += word;
    }
    for (const rule of rules) {
      if (!rule.literal(text)) {
        if (fuzzy && rule.typos) for (const { word, from, to } of words) if (rule.close(word)) spans.push([from, to]);
        continue;
      }
      if (!text.includes(rule.text)) { spans.push([0, raw.length]); continue; }
      for (let i = text.indexOf(rule.text); i >= 0; i = text.indexOf(rule.text, i + 1)) {
        const end = i + rule.text.length;
        if (rule.exact && !rule.continuous && ((i && text[i - 1] !== " ") || (end < text.length && text[end] !== " "))) continue;
        if (offsets[i] && offsets[end - 1]) spans.push([offsets[i][0], offsets[end - 1][1]]);
      }
    }
    if (!spans.length) return esc(raw);
    let result = "", last = 0;
    for (const [from, to] of spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
      if (to <= last) continue;
      if (last < from) result += esc(raw.slice(last, from));
      result += "<mark>" + esc(raw.slice(Math.max(last, from), to)) + "</mark>";
      last = to;
    }
    return result + esc(raw.slice(last));
  }

  function compile(text) {
    const p = parse(Array.isArray(text) ? text.join(" ") : text);
    const rules = p.terms.map(value => clause(value, "", value.startsWith('"'))).filter(r => r.text);
    for (const key of ["artist", "title", "album"]) {
      if (!p[key]) continue;
      const rule = clause(p[key], key === "artist" ? "artists" : key, p.quoted[key]);
      if (rule.text) rules.push(rule);
    }
    const exclude = p.exclude.map(value => clause(value, "", true)).filter(r => r.text);
    const length = rules.length + exclude.length;
    let guessed = false;
    function matches(track, fuzzy = true) {
      if (!length) return true;
      const item = fields(track);
      return !exclude.some(rule => accepts(item, rule, false)) && rules.every(rule => accepts(item, rule, fuzzy));
    }
    function indices(tracks, only) {
      const hits = [], canGuess = rules.some(rule => rule.typos);
      function scan(fuzzy) {
        tracks.forEach((track, i) => {
          if ((!only || only.has(i)) && matches(track, fuzzy)) hits.push(i);
        });
      }
      // A typo fallback must not add unrelated rows to a filter which already has exact matches.
      scan(false);
      guessed = !hits.length && canGuess;
      if (guessed) scan(true);
      return hits;
    }
    function mark(text, field = "") {
      return highlight(text, rules.filter(r => !field || !r.field || field === r.field), guessed);
    }
    return { length, matches, indices, mark };
  }
  return { compile, parse, normal };
})();
