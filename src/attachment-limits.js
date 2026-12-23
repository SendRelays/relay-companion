// The largest file Relay keeps a copy of by itself. A larger one is saved from
// its file card, which streams to Downloads and shows how far it has got.
export const ATTACHMENT_DOWNLOAD_CAP = 200 * 1024 * 1024;

/** True once Relay has deleted the file's bytes, or its expiry has passed. */
export function attachmentExpired(attachment, nowMs = Date.now()) {
  if (attachment?.expiredAt) return true;
  const expiresAt = Date.parse(String(attachment?.expiresAt || ""));
  return Number.isFinite(expiresAt) && expiresAt <= nowMs;
}

export const attachmentTooLargeToCache = (attachment) => Number(attachment?.bytes) > ATTACHMENT_DOWNLOAD_CAP;

/** No later attempt can cache this file, so nothing should keep retrying it. */
export const attachmentNeverCacheable = (attachment, nowMs = Date.now()) =>
  attachmentTooLargeToCache(attachment) || attachmentExpired(attachment, nowMs);
