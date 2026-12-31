export * from "../skill/relay/scripts/relay-attachments.mjs";

/** The uploads api relay-upload.mjs drives, over this Companion's client. */
export function companionUploadApi(client) {
  return {
    start: (body) => client.startUpload(body),
    signParts: (uploadId, partNumbers) => client.signUploadParts(uploadId, partNumbers),
    complete: (uploadId, body) => client.completeUpload(uploadId, body),
    abort: (uploadId) => client.abortUpload(uploadId),
  };
}
