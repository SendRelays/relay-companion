import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import http from "node:http";
import https from "node:https";

// Relay has no file size limit (2026-12-10): a larger file is simply kept for
// a shorter time once sent. A small file still travels inline with the send;
// anything bigger is uploaded straight to storage first (POST /v1/uploads) and
// the send names it by uploadId, so no request body ever carries it.

const MiB = 1024 * 1024;
/** A file at most this big goes inline (base64) with the send. */
export const INLINE_FILE_MAX_BYTES = 4 * MiB;
/** Inline files together stay under the 25 MiB request body once base64-encoded. */
export const INLINE_TOTAL_MAX_BYTES = 12 * MiB;

const PART_CONCURRENCY = 4;
const PART_ATTEMPTS = 4;
const SIGN_BATCH = 16;
/** A signed URL this close to its expiry is renewed before use. */
const URL_MARGIN_MS = 60_000;

/** Hex SHA-256 of a file, streamed, so a file of any size hashes in constant memory. */
export function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(filePath)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * PUT bytes [start, end] of a file to a signed URL with exactly the signed
 * headers. Plain node:http(s) rather than fetch, so Content-Length is the
 * signed value and the body streams from disk.
 */
function putFileRange(signed, filePath, start, end) {
  const url = new URL(signed.url);
  const transport = url.protocol === "https:" ? https : url.protocol === "http:" ? http : null;
  if (!transport) return Promise.reject(new Error(`Upload URL has an unsupported scheme: ${url.protocol}`));
  const length = end >= start ? end - start + 1 : 0;
  const headers = { ...signed.headers, "content-length": String(length) };
  return new Promise((resolve, reject) => {
    const req = transport.request(url, { method: "PUT", headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const status = res.statusCode || 0;
        if (status >= 200 && status < 300) return resolve({ etag: String(res.headers.etag || "") });
        const text = Buffer.concat(chunks).toString("utf8").slice(0, 400);
        reject(Object.assign(new Error(`Upload PUT answered ${status}${text ? `: ${text}` : ""}`), { status, code: "storage_refused" }));
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    // Generous: a part is at most a few hundred MiB on a slow link.
    req.setTimeout(30 * 60_000, () => req.destroy(Object.assign(new Error("Upload PUT timed out"), { code: "ETIMEDOUT" })));
    if (length === 0) return req.end();
    createReadStream(filePath, { start, end }).on("error", (error) => req.destroy(error)).pipe(req);
  });
}

function nearlyExpired(signed) {
  const at = Date.parse(signed?.expiresAt || "");
  return !Number.isFinite(at) || at - Date.now() < URL_MARGIN_MS;
}

/**
 * Upload one local file and return its uploadId.
 * `api` speaks to Relay: { start(body), signParts(uploadId, partNumbers),
 * complete(uploadId, body), abort(uploadId) }, each resolving parsed JSON.
 */
export async function uploadLocalFile(api, { filePath, name, contentType, bytes, sha256 }) {
  const started = await api.start({ name, contentType, bytes, ...(sha256 ? { sha256 } : {}) });
  const uploadId = started.uploadId;
  try {
    if (started.strategy === "single") {
      await withRetries(() => putFileRange(started.single, filePath, 0, bytes - 1));
      await api.complete(uploadId, {});
      return uploadId;
    }
    const { partCount, partBytes } = started.multipart;
    const signed = new Map(started.multipart.parts.map((part) => [part.partNumber, part]));
    const etags = new Map();
    let next = 1;
    const signFrom = async (partNumber) => {
      const numbers = [];
      for (let n = partNumber; n <= partCount && numbers.length < SIGN_BATCH; n += 1) {
        if (!etags.has(n)) numbers.push(n);
      }
      const fresh = await api.signParts(uploadId, numbers);
      for (const part of fresh.parts || []) signed.set(part.partNumber, part);
    };
    const uploadPart = async (partNumber) => {
      let lastError;
      for (let attempt = 1; attempt <= PART_ATTEMPTS; attempt += 1) {
        let part = signed.get(partNumber);
        if (!part || nearlyExpired(part) || attempt > 1) {
          await signFrom(partNumber);
          part = signed.get(partNumber);
        }
        const start = (partNumber - 1) * partBytes;
        const end = Math.min(start + partBytes, bytes) - 1;
        try {
          const { etag } = await putFileRange(part, filePath, start, end);
          if (!etag) throw new Error(`Storage returned no ETag for part ${partNumber}`);
          etags.set(partNumber, etag);
          return;
        } catch (error) {
          lastError = error;
          if (attempt < PART_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
        }
      }
      throw lastError;
    };
    const worker = async () => {
      while (next <= partCount) {
        const partNumber = next;
        next += 1;
        await uploadPart(partNumber);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PART_CONCURRENCY, partCount) }, worker));
    const parts = [...etags.entries()].sort((a, b) => a[0] - b[0]).map(([partNumber, etag]) => ({ partNumber, etag }));
    await api.complete(uploadId, { parts });
    return uploadId;
  } catch (error) {
    await Promise.resolve(api.abort(uploadId)).catch(() => {});
    throw Object.assign(
      new Error(`Uploading ${name} (${(bytes / MiB).toFixed(1)} MB) failed: ${error instanceof Error ? error.message : String(error)}. Nothing was sent; retry the same call.`),
      // The cause says whether to wait for the connection or give up (outbox.cjs).
      { code: "attachment_upload_failed", cause: error },
    );
  }
}

async function withRetries(run, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      lastError = error;
      // A refused signature (expired URL) cannot be fixed by retrying the same URL.
      if (error?.status === 403 || attempt === attempts) break;
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
  throw lastError;
}

/** The api object uploadLocalFile needs, over a generic request(method, path, body). */
export function uploadApiOver(request) {
  return {
    start: (body) => request("POST", "/v1/uploads", body),
    signParts: (uploadId, partNumbers) => request("POST", `/v1/uploads/${encodeURIComponent(uploadId)}/parts`, { partNumbers }),
    complete: (uploadId, body) => request("POST", `/v1/uploads/${encodeURIComponent(uploadId)}/complete`, body),
    abort: (uploadId) => request("DELETE", `/v1/uploads/${encodeURIComponent(uploadId)}`),
  };
}
