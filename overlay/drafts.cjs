// Half-written words outlive the window. Relay's window starts again after an
// update, a crash or a restart of the computer, and what someone had typed but
// not sent was kept in memory only.
//
// Each kind of composer keeps its words in a Map, as before; every change to
// one also reaches the browser's own store. One account's words at a time: the
// next person to sign in here never sees them, and their first visit removes them.
(function expose(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.RelayDrafts = factory();
})(typeof globalThis === "object" ? globalThis : this, () => {
  const KEY = "relay.drafts.v1";
  const MOST = 100; // of each kind; the longest untouched go first

  /** `kept(kind, key, text)` may answer other words to keep than those on screen. */
  function create(storage, { kept = (_kind, _key, text) => text } = {}) {
    const maps = new Map();
    let owner = ""; // whose words are being saved; empty while nobody is known
    let lastOwner = "";

    function save() {
      if (!owner) return;
      const drafts = {};
      for (const [kind, map] of maps) {
        const entries = [...map].map(([key, text]) => [key, String(kept(kind, key, text) || "")]).filter(([, text]) => text.trim());
        if (entries.length) drafts[kind] = entries.slice(-MOST);
      }
      try {
        if (Object.keys(drafts).length) storage.setItem(KEY, JSON.stringify({ account:owner, drafts }));
        else storage.removeItem(KEY);
      } catch {}
    }

    class DraftMap extends Map {
      set(key, text) {
        super.delete(key); // the newest is last
        super.set(key, text);
        save();
        return this;
      }
      delete(key) { const had = super.delete(key); if (had) save(); return had; }
      clear() { if (this.size) { super.clear(); save(); } }
    }

    return {
      map(kind) {
        if (!maps.has(kind)) maps.set(kind, new DraftMap());
        return maps.get(kind);
      },
      /** Whose window this is. "" stops saving, and leaves what was saved for their return. */
      own(account) {
        const next = String(account || "");
        if (next === owner) return;
        owner = "";
        if (!next) return;
        if (lastOwner && lastOwner !== next) for (const map of maps.values()) map.clear();
        let saved = null;
        try { saved = JSON.parse(storage.getItem(KEY) || "null"); } catch {}
        if (saved?.account === next) {
          for (const [kind, map] of maps) {
            const typed = [...map];
            map.clear();
            const before = saved.drafts?.[kind];
            for (const [key, text] of Array.isArray(before) ? before : []) if (typeof text === "string") map.set(String(key), text);
            for (const [key, text] of typed) if (String(text || "").trim()) map.set(key, text);
          }
        }
        owner = lastOwner = next;
        save();
      },
    };
  }

  return { create };
});
