// Chat search: how a query finds chats, people and messages, and how a hit is
// shown. Pure, so the inbox and its tests share one definition of a match.
//
// The rules (2026-10-07):
// - Every word of the query must be found; order does not matter.
// - A word matches where a word starts ("sh" finds Shane, not "Marsh"), so a
//   short query never lights up the middle of unrelated words.
// - Case, accents and curly quotes never stop a match ("rene" finds René).
(function installChatSearch(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.RelayChatSearch = api;
})(typeof globalThis === "object" ? globalThis : this, function createChatSearch() {
  "use strict";

  // Fold text for comparison while remembering where every folded character
  // came from, so a hit can be highlighted in the original words.
  // Every keystroke scans the inbox in the same order. Once full, keep the
  // cached prefix until search closes. Evicting earlier messages here would
  // turn the next pass over a large inbox into all misses.
  const folds = new Map();
  const MAX_ENTRIES = 20000;
  const MAX_UNITS = 8 * 1024 * 1024;
  let cachedUnits = 0;
  function clearCache() {
    folds.clear();
    cachedUnits = 0;
  }
  function fold(text) {
    const source = String(text || "");
    const cached = folds.get(source);
    if (cached) return cached;
    const result = foldNow(source);
    // Count UTF-16 units in both strings and two units per 32-bit offset.
    const units = source.length + result.folded.length + 2 * (result.from?.length || 0);
    if (folds.size < MAX_ENTRIES && cachedUnits + units <= MAX_UNITS) {
      folds.set(source, result);
      cachedUnits += units;
    }
    return result;
  }
  function foldNow(source) {
    // ASCII and the usual title/body separator need only lowercasing.
    // Lowercase other letters individually first to preserve the original
    // context-independent handling of Greek sigma.
    let from = null;
    let cursor = 0;
    const folded = source.replace(/[^\x00-\x7f–—…]/gu, (char, index) => {
      const plain = char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
        .replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"');
      // Most hits already have the right source offsets. Only build a map
      // for expansions, dropped marks or multi-unit code points.
      if (plain.length !== char.length || char.length > 1) {
        from ??= [];
        while (cursor < index) from.push(cursor++);
        for (let i = 0; i < plain.length; i++) from.push(index);
        cursor = index + char.length;
      }
      return plain;
    }).toLowerCase();
    if (from) {
      while (cursor <= source.length) from.push(cursor++);
      from = Uint32Array.from(from);
    }
    return Object.freeze({ source, folded, from });
  }

  function sourceRange(from, start, end) {
    return from ? { start: from[start], end: from[end] } : { start, end };
  }

  function terms(query) {
    const words = fold(query).folded.split(/\s+/).filter(Boolean);
    return [...new Set(words)];
  }

  const WORDISH = /[\p{L}\p{N}]/u;
  // The first place `term` begins a word in `text`, as a range of the original.
  function findWordStart(text, term) {
    const { folded, from } = typeof text === "string" ? fold(text) : text;
    let at = folded.indexOf(term);
    while (at !== -1) {
      const before = at > 0 ? folded[at - 1] : "";
      // A term that itself starts with punctuation ("@sven", "#3") may begin anywhere.
      if (!before || !WORDISH.test(before) || !WORDISH.test(term[0])) {
        return sourceRange(from, at, at + term.length);
      }
      at = folded.indexOf(term, at + 1);
    }
    return null;
  }

  // Every place each term begins a word, for lighting words in a transcript.
  function findAll(text, queryTerms) {
    const folded = fold(text);
    const ranges = [];
    for (const term of queryTerms) {
      let from = 0;
      while (from <= folded.folded.length) {
        const at = folded.folded.indexOf(term, from);
        if (at === -1) break;
        const before = at > 0 ? folded.folded[at - 1] : "";
        if (!before || !WORDISH.test(before) || !WORDISH.test(term[0])) {
          ranges.push(sourceRange(folded.from, at, at + term.length));
        }
        from = at + 1;
      }
    }
    return mergeRanges(ranges);
  }

  // Every term found in the text, or null when one is missing.
  function matchText(text, queryTerms) {
    if (!queryTerms.length) return null;
    const folded = fold(text);
    const ranges = [];
    for (const term of queryTerms) {
      const range = findWordStart(folded, term);
      if (!range) return null;
      ranges.push(range);
    }
    return mergeRanges(ranges);
  }

  // A chat matches by its own name, or by the people in it: "shane" finds the
  // groups Shane is in, and "shane granular" finds the one called Granular.
  // score: 0 the name begins with the whole query, 1 the name holds every
  // word, 2 a member is needed to make the match.
  function matchRoom(name, people, queryTerms) {
    if (!queryTerms.length) return null;
    const nameFolded = fold(name);
    const members = (people || []).filter((person) => person && person !== name).map((person) => ({ person, folded: fold(person) }));
    const nameRanges = [];
    const memberRanges = new Map();
    for (const term of queryTerms) {
      const inName = findWordStart(nameFolded, term);
      if (inName) { nameRanges.push(inName); continue; }
      let found = false;
      for (const member of members) {
        const range = findWordStart(member.folded, term);
        if (!range) continue;
        const list = memberRanges.get(member.person) || [];
        list.push(range);
        memberRanges.set(member.person, list);
        found = true;
        break;
      }
      if (!found) return null;
    }
    const whole = queryTerms.join(" ");
    const score = !memberRanges.size && nameFolded.folded.startsWith(whole) ? 0 : !memberRanges.size ? 1 : 2;
    return {
      score,
      nameRanges: mergeRanges(nameRanges),
      members: [...memberRanges].map(([person, ranges]) => ({ person, ranges: mergeRanges(ranges) })),
    };
  }

  function mergeRanges(ranges) {
    const sorted = ranges.filter(Boolean).map((range) => ({ ...range })).sort((a, b) => a.start - b.start);
    const merged = [];
    for (const range of sorted) {
      const last = merged[merged.length - 1];
      if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
      else merged.push(range);
    }
    return merged;
  }

  // The part of a long message worth showing: the hit, with enough words
  // before it to read as a sentence, cut on word boundaries.
  function snippet(text, ranges, max = 96) {
    const source = String(text || "");
    if (!ranges.length || source.length <= max) return { text: source, ranges };
    const first = ranges[0];
    let start = 0;
    if (first.end > max - 12) {
      start = Math.max(0, first.start - 28);
      const space = source.lastIndexOf(" ", first.start - 1);
      if (space >= start) start = space + 1;
      else if (start > 0) { const next = source.indexOf(" ", start); start = next !== -1 && next < first.start ? next + 1 : first.start; }
    }
    let end = Math.min(source.length, start + max);
    if (end < source.length) {
      const space = source.lastIndexOf(" ", end);
      if (space > first.end) end = space;
    }
    const lead = start > 0 ? "…" : "";
    const tail = end < source.length ? "…" : "";
    const body = source.slice(start, end).replace(/[\s,;:]+$/u, "");
    return {
      text: lead + body + tail,
      ranges: ranges.filter((range) => range.start >= start && range.end <= start + body.length)
        .map((range) => ({ start: range.start - start + lead.length, end: range.end - start + lead.length })),
    };
  }

  function highlight(text, ranges, esc) {
    const source = String(text || "");
    let html = "";
    let at = 0;
    for (const range of ranges || []) {
      if (range.start < at) continue;
      html += esc(source.slice(at, range.start)) + `<mark class="hit">${esc(source.slice(range.start, range.end))}</mark>`;
      at = range.end;
    }
    return html + esc(source.slice(at));
  }

  return { fold, clearCache, terms, findWordStart, findAll, matchText, matchRoom, snippet, highlight };
});
