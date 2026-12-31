import { createHash } from "node:crypto";
import { promises as fs, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { hashFile, INLINE_FILE_MAX_BYTES, INLINE_TOTAL_MAX_BYTES, uploadLocalFile } from "./relay-upload.mjs";

// A relay body is untrusted content; if a prompt-injected agent is talked into
// attaching a local file, relay_send must not become an exfiltration channel for
// secrets. Refuse the highest-signal secret locations, deliberately
// conservatively so ordinary work files still attach.
//
// There is no size limit (2026-12-10): a larger file is kept for a shorter time
// once sent. Large files are hashed and uploaded as streams, never read whole,
// so size costs no memory. RELAY_ATTACHMENT_MAX_BYTES still sets a cap for
// anyone who wants one.
/** What one request body holds once base64-encoded (25 MiB less overhead). */
const INLINE_REQUEST_MAX_BYTES = 18 * 1024 * 1024;
function maxAttachmentBytes() {
  const raw = Number(process.env.RELAY_ATTACHMENT_MAX_BYTES);
  return Number.isFinite(raw) && raw > 0 ? raw : Infinity;
}
// Path segments that overwhelmingly hold credentials. Matched case-insensitively
// against the resolved path's segments. Kept tight so ordinary work files still attach.
const SECRET_DIR_SEGMENTS = new Set([
  ".ssh", ".aws", ".gnupg", ".gpg", ".kube", ".docker",
  ".password-store", "keychains", ".relay",
]);
// Basenames that are almost always key material — NOT broad extensions. Deliberately
// excludes bare ".key" (Apple Keynote decks) and ".pem" (often public certs), and
// "credentials.<doc>" (documents ABOUT credentials). Only names that are specifically
// SSH/GPG private keys or clearly-secret credential stores. ".env.example" and its
// like are the copies made to be shared.
const SECRET_BASENAME_RE = /(^\.env($|\.(?!(?:[\w-]+\.)*(?:example|sample|template|dist)$))|^id_(rsa|dsa|ecdsa|ed25519)$|^id_(rsa|dsa|ecdsa|ed25519)\.pem$|\.p12$|\.pfx$|\.keystore$|^credentials\.(json|ya?ml|toml|ini)$|^\.?secrets?\.(json|ya?ml|toml|env)$|^\.netrc$|^\.pgpass$)/i;
// Returns null if the path is a refused (secret) location; otherwise the resolved path.
// Non-throwing so one bad path skips (with a logged warning) instead of failing the
// whole batch.
function safeAttachmentPathOrNull(filePath, trustedLocalRoot = "", baseDir = process.cwd()) {
  const resolved = path.resolve(baseDir, filePath);
  if (trustedLocalRoot) {
    const root = path.resolve(trustedLocalRoot);
    if (resolved === root || resolved.startsWith(root + path.sep)) return resolved;
  }
  // A link in the folder an agent was given can point at the keys: what is read
  // is the file behind it, so that is the one that must be allowed too.
  return holdsSecrets(resolved) || holdsSecrets(fileBehindLinks(resolved)) ? null : resolved;
}

function fileBehindLinks(resolved) {
  // A file that is not there is reported when it is read.
  try { return realpathSync.native(resolved); } catch { return resolved; }
}

function holdsSecrets(resolved) {
  const home = os.homedir();
  const segments = resolved.split(path.sep).map((s) => s.toLowerCase());
  for (const seg of segments) {
    if (SECRET_DIR_SEGMENTS.has(seg)) return true;
  }
  // credential-bearing subtrees under ~/.config (but not the whole dir)
  const configRoot = path.join(home, ".config");
  if (resolved.startsWith(configRoot + path.sep)) {
    const rest = resolved.slice(configRoot.length + 1).toLowerCase();
    if (/^(gh|gcloud|op|1password)[\\/]|^git[\\/]credentials/.test(rest)) return true;
  }
  return SECRET_BASENAME_RE.test(path.basename(resolved));
}

const CONTENT_TYPES = new Map([
  [".csv", "text/csv"],
  [".doc", "application/msword"],
  [".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  [".gif", "image/gif"],
  [".htm", "text/html"],
  [".html", "text/html"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".json", "application/json"],
  [".md", "text/markdown"],
  [".m4v", "video/x-m4v"],
  [".mov", "video/quicktime"],
  [".mp4", "video/mp4"],
  [".mpeg", "video/mpeg"],
  [".mpg", "video/mpeg"],
  [".pdf", "application/pdf"],
  [".png", "image/png"],
  [".ppt", "application/vnd.ms-powerpoint"],
  [".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  [".rtf", "application/rtf"],
  [".tex", "application/x-tex"],
  [".text", "text/plain"],
  [".txt", "text/plain"],
  [".webp", "image/webp"],
  [".webm", "video/webm"],
  [".xls", "application/vnd.ms-excel"],
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [".zip", "application/zip"],
]);

export function hasAttachmentPayload(value, depth = 0) {
  if (!value || depth > 6) return false;
  if (Array.isArray(value)) return value.some((item) => hasAttachmentPayload(item, depth + 1));
  if (typeof value !== "object") return false;
  if ((Array.isArray(value.files) && value.files.length) || (Array.isArray(value.attachments) && value.attachments.length)) return true;
  return Object.values(value).some((item) => item && typeof item === "object" && hasAttachmentPayload(item, depth + 1));
}

/** A list as an agent gave it: some hosts hand a list over as its JSON text, or one path on its own. */
function agentList(value, field) {
  if (value === undefined || value === null || value === "") return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return [];
    if (!text.startsWith("[")) return [text];
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed;
    } catch { /* refused below */ }
  }
  throw new Error(`Nothing was sent: ${field} must be a list. Pass each file as one item, then retry with the same idempotencyKey.`);
}

/**
 * The attachments of a send an agent asked for. A file that will not travel
 * stops the send and is named: the message says "attached", so sending it
 * without the file and calling that a success misleads both people. The list
 * of places never to attach from cannot be switched off by the call itself.
 */
export async function prepareAgentAttachments(args = {}, options = {}) {
  const files = agentList(args.files, "files");
  const attachments = agentList(args.attachments, "attachments");
  const unnamed = files.find((item) => !(typeof item === "string" ? item.trim() : item && (item.path || item.filePath)));
  if (unnamed !== undefined) throw new Error("Nothing was sent: every item in files needs the path of a file on this computer.");
  const refused = localAttachmentSpecs({ files, attachments }).map((spec) => spec.path)
    .filter((filePath) => !safeAttachmentPathOrNull(filePath, "", options.baseDir));
  if (refused.length) {
    throw new Error(
      `Nothing was sent: Relay does not attach files that usually hold passwords or keys (${refused.join(", ")}). `
      + "Send again without them, and tell the person they were left out.",
    );
  }
  return prepareOrdinaryRelayAttachments({ files, attachments, idempotencyKey: args.idempotencyKey }, options);
}

/**
 * The attachments a send carries. Files named by path travel inline when they
 * are small; larger ones are uploaded first with `upload` (see relay-upload.mjs)
 * and named by uploadId. Without an `upload` api every file goes inline, as
 * before, and the request body limit (about 18 MB in all) applies.
 */
/**
 * For JSON.stringify, when asking whether two sends are the same message: a
 * retry uploads a large file again and gets a new upload id for the same file.
 */
export function sameFileAgain(key, value) {
  if (!value || typeof value !== "object" || !value.uploadId || !value.sha256) return value;
  const { uploadId: _uploadId, ...file } = value;
  return file;
}

export async function prepareOrdinaryRelayAttachments(args = {}, { baseDir = process.cwd(), upload = null } = {}) {
  const passthrough = passthroughAttachments(args);
  const local = await readLocalAttachmentSpecs(localAttachmentSpecs(args), args.trustedLocalRoot, baseDir, { canUpload: Boolean(upload) });
  const out = [...passthrough];
  for (const [index, file] of local.entries()) {
    const base = {
      id: file.id || ordinaryAttachmentId(file, index, args.idempotencyKey),
      name: file.name,
      contentType: file.contentType,
      bytes: file.bytes,
      sha256: file.sha256,
      ...(file.revises ? { revises: file.revises } : {}),
    };
    if (file.body) {
      out.push({ ...base, contentBase64: file.body.toString("base64") });
    } else {
      const uploadId = await uploadLocalFile(upload, {
        filePath: file.path, name: file.name, contentType: file.contentType, bytes: file.bytes, sha256: file.sha256,
      });
      out.push({ ...base, uploadId });
    }
  }
  return out;
}

function localAttachmentSpecs(args = {}) {
  const specs = [];
  for (const item of arrayOf(args.files)) {
    if (typeof item === "string") specs.push({ path: item });
    else if (item && typeof item === "object") specs.push({ ...item, path: item.path || item.filePath });
  }
  for (const item of arrayOf(args.attachments)) {
    if (item && typeof item === "object" && (item.path || item.filePath)) {
      specs.push({ ...item, path: item.path || item.filePath });
    }
  }
  return specs.filter((spec) => typeof spec.path === "string" && spec.path.trim().length > 0);
}

function passthroughAttachments(args = {}) {
  return arrayOf(args.attachments).filter((item) => !(item && typeof item === "object" && (item.path || item.filePath)));
}

async function readLocalAttachmentSpecs(specs, trustedLocalRoot = "", baseDir = process.cwd(), { canUpload = false } = {}) {
  const out = [];
  const cap = maxAttachmentBytes();
  const accepted = [];
  let aggregateBytes = 0;
  let inlineBytes = 0;
  for (const [index, spec] of specs.entries()) {
    const filePath = safeAttachmentPathOrNull(spec.path, trustedLocalRoot, baseDir);
    if (!filePath) {
      // Skip a clearly-secret file rather than fail the whole send; the agent can
      // re-send without it, and a prompt-injected exfiltration attempt is quietly denied.
      console.error(`[relay] refusing to attach a secret-looking file: ${path.resolve(baseDir, spec.path)}`);
      continue;
    }
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) throw new Error(`Attachment path is not a file: ${filePath}`);
    if (stat.size > cap) {
      throw new Error(
        `Attachment ${path.basename(filePath)} is ${(stat.size / 1024 / 1024).toFixed(1)} MB, over the ${(cap / 1024 / 1024).toFixed(0)} MB limit.`,
      );
    }
    aggregateBytes += stat.size;
    // A caller with no way to upload sends every file inline, in one request.
    if (!canUpload && aggregateBytes > INLINE_REQUEST_MAX_BYTES) {
      throw new Error(
        `Attachments total ${(aggregateBytes / 1024 / 1024).toFixed(1)} MB, more than one request carries inline. Send them through Relay Companion, which uploads files of any size.`,
      );
    }
    if (aggregateBytes > cap) {
      throw new Error(
        `Attachments total ${(aggregateBytes / 1024 / 1024).toFixed(1)} MB, over the ${(cap / 1024 / 1024).toFixed(0)} MB per-call limit.`,
      );
    }
    accepted.push({ index, spec, filePath, stat });
  }
  for (const { index, spec, filePath, stat } of accepted) {
    // Small files ride inline; the rest are left on disk for an upload.
    const inline = !canUpload || (stat.size <= INLINE_FILE_MAX_BYTES && inlineBytes + stat.size <= INLINE_TOTAL_MAX_BYTES);
    const body = inline ? await fs.readFile(filePath) : null;
    if (body) inlineBytes += body.length;
    const name = String(spec.name || spec.filename || path.basename(filePath)).trim() || `attachment-${index + 1}`;
    const sha256 = body ? createHash("sha256").update(body).digest("hex") : await hashFile(filePath);
    out.push({
      id: spec.id,
      path: filePath,
      name,
      filename: name,
      contentType: spec.contentType || inferContentType(name),
      bytes: body ? body.length : stat.size,
      sha256,
      body,
      ...(typeof spec.revises === "string" && spec.revises.trim() ? { revises: spec.revises.trim() } : {}),
    });
  }
  return out;
}

function ordinaryAttachmentId(file, index, idempotencyKey) {
  const sendHash = createHash("sha256")
    .update(String(idempotencyKey || "relay_mcp_ordinary"))
    .digest("hex")
    .slice(0, 12);
  return `att_${sendHash}_${index}_${file.sha256.slice(0, 16)}`;
}

function inferContentType(filename) {
  return CONTENT_TYPES.get(path.extname(filename).toLowerCase()) || "application/octet-stream";
}

function arrayOf(value) {
  return Array.isArray(value) ? value : [];
}
