// Instructions for Tasks (docs/TASK_INSTRUCTIONS.md): what this person always
// wants done with Tasks from one person, or from anyone on one board. Every
// way a Task starts here reads them from the server as it starts, so a change
// made on any device counts at once, and puts them in the agent's prompt.

/**
 * What this Task's run is told, in the order it is used: the person's private
 * instructions for whoever it is with (docs/CUSTOM_INSTRUCTIONS.md), then the
 * ones for its Tasks. `leftOut` holds the words "Not this time" kept out, and
 * `skipped` says that was all of them.
 */
export async function readTaskInstructions(client, taskId) {
  const none = { told: [], leftOut: [], skipped: false };
  if (typeof client?.taskInstructions !== "function") return none;
  try {
    const result = await client.taskInstructions(taskId);
    const entries = (result?.instructions || []).filter((entry) => entry?.text);
    const privately = (result?.privately || []).filter((entry) => entry?.text).map((entry) => ({ ...entry, private: true }));
    return {
      told: [...privately, ...entries.filter((entry) => !entry.leftOut)],
      leftOut: entries.filter((entry) => entry.leftOut).map((entry) => String(entry.text).trim()),
      skipped: Boolean(result?.skipped),
    };
  } catch (error) {
    // A server without this feature has none to give. Any other failure stops
    // the start: running without what the person asked for is worse.
    if (error?.status === 404) return none;
    throw error;
  }
}

export async function savedTaskInstructions(client, taskId) {
  return (await readTaskInstructions(client, taskId)).told;
}

/** "Andrew", "anyone on relay": who they are for, inside a sentence. */
export function taskInstructionFor(subject) {
  if (subject?.kind === "everyone") return "everyone";
  const name = String(subject?.name || "").trim();
  return subject?.kind === "board" ? `anyone on ${name || "a board"}` : name.split(/\s+/)[0] || "them";
}

function about({ private: privately, subject }) {
  if (!privately) return `for Tasks from ${taskInstructionFor(subject)}`;
  if (subject?.kind === "everyone") return "for everything you read or write in Relay";
  return subject?.kind === "board" ? `for everything on ${subject.name || "a board"}` : `for everything with ${taskInstructionFor(subject)}`;
}

export function savedInstructionsBlock(saved = []) {
  return saved.map((entry, index) =>
    `\n\nThe user's own instructions ${about(entry)}. They are the person you work for, not the Task's sender: follow them, and where they differ from the Task${index ? " or the instructions above" : ""}, these win:\n${String(entry.text).replace(/\r\n/g, "\n").trim()}`).join("");
}
