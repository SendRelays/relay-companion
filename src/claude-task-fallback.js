// A folder Claude has not trusted: Execute opens a draft in Claude's app, whose
// own question is the only way to trust it.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { claudeHome } from "./host-paths.js";

const names = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
export function prepareClaudeDraft({ cwd, title, persist, preflight, previousSession }) {
  if (!path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error("Choose an existing workspace folder.");
  const draftId = randomUUID();
  // This is a harmless handshake, NOT the Task. The real prompt follows only
  // after exact transcript binding and canonical server ownership. Thus a stale
  // draft, a duplicate Send, or another device cannot start the work twice.
  const caption = String(title || "Relay Task").replace(/[\r\n\x00-\x1f]/g, " ").slice(0, 80);
  const draftPrompt = `Start my Relay task. Reply only "Ready" and wait for Relay to send the task instructions in this conversation. Do not use tools or begin work from the title.\n\nTask title (context only): ${JSON.stringify(caption)}\nRelay launch reference: ${draftId}`;
  const url = `claude://code/new?${new URLSearchParams({ q: draftPrompt, folder: cwd })}`;
  // Keep well below native protocol-handler limits; never truncate context.
  if (url.length > 2000) throw new Error("This workspace path is too long for Claude's draft link. Choose a shorter local path.");
  const session = { provider: "claude", cwd, url, draftId, draftPrompt, draftCreatedAt: new Date().toISOString(), preflight,
    ...(previousSession?.nativeId ? { unusedPreparedNativeId: previousSession.nativeId } : {}) };
  persist(session);
  return session;
}

// Older versions of Relay opened Claude with the Task in the box when Remote
// Control was on; their records still say so.
export const CLAUDE_TASK_LINK_WAITING = "Ready in Claude · press Enter there to start";

// Claude can open the draft without the chosen folder (its own confirmation
// step decides), so the conversation is looked for in every project folder,
// chosen one first. The launch reference in the opening message is unique, so
// where it opened does not change which conversation it is; the Task tells the
// agent which folder to work in. Only folders touched since the draft are read.
export function findClaudeDraftSession(draft, { home = claudeHome() } = {}) {
  if (!draft?.draftId || !draft.draftPrompt || !draft.cwd) return null;
  const projects = path.join(home, "projects");
  const chosen = path.join(projects, draft.cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  const since = Date.parse(draft.draftCreatedAt) - 2000;
  const touched = (dir) => { try { return fs.statSync(dir).mtimeMs >= since; } catch { return false; } };
  const dirs = [chosen, ...names(projects).map((n) => path.join(projects, n)).filter((dir) => dir !== chosen && touched(dir))];
  const matches = [];
  for (const dir of dirs) for (const name of names(dir)) {
    if (!/^[0-9a-f-]{36}\.jsonl$/i.test(name)) continue;
    const transcript = path.join(dir, name), nativeId = name.slice(0, -6);
    let fd;
    try {
      if (fs.statSync(transcript).mtimeMs < Date.parse(draft.draftCreatedAt) - 2000) continue;
      fd = fs.openSync(transcript, "r");
      const bytes = Buffer.alloc(Math.min(fs.fstatSync(fd).size, 512 * 1024));
      fs.readSync(fd, bytes, 0, bytes.length, 0);
      const found = bytes.toString("utf8").split("\n").map((line) => { try { return JSON.parse(line); } catch { return null; } }).find((row) => {
        if (row?.type !== "user" || row.isSidechain || row.sessionId !== nativeId || !row.cwd) return false;
        const content = row.message?.content;
        const text = typeof content === "string" ? content : Array.isArray(content) ? content.filter((c) => c.type === "text").map((c) => c.text).join("\n") : "";
        return text.trim() === draft.draftPrompt;
      });
      if (found) matches.push({ ...draft, nativeId, transcript, url: `claude://resume?session=${nativeId}`, fromDraft: true,
        ...(path.resolve(found.cwd) !== path.resolve(draft.cwd) ? { openedCwd: found.cwd } : {}) });
    } catch { /* provider file being written */ }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  if (matches.length > 1) throw new Error("This Relay draft was sent in more than one Claude conversation. No Task instructions were sent. Use Copy for your agent to continue in one conversation.");
  return matches[0] || null;
}
