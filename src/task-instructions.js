// Instructions for Tasks (docs/TASK_INSTRUCTIONS.md): what this person always
// wants done with Tasks from one person, or from anyone on one board. Every
// way a Task starts here reads them from the server as it starts, so a change
// made on any device counts at once, and puts them in the agent's prompt.

/** The ones that apply to this Task and were not left out of it, in the order they are used. */
export async function savedTaskInstructions(client, taskId) {
  if (typeof client?.taskInstructions !== "function") return [];
  try {
    const result = await client.taskInstructions(taskId);
    return (result?.instructions || []).filter((entry) => entry?.text && !entry.leftOut);
  } catch (error) {
    // A server without this feature has none to give. Any other failure stops
    // the start: running without what the person asked for is worse.
    if (error?.status === 404) return [];
    throw error;
  }
}

/** "Andrew", "anyone on relay": who they are for, inside a sentence. */
export function taskInstructionFor(subject) {
  const name = String(subject?.name || "").trim();
  return subject?.kind === "board" ? `anyone on ${name || "a board"}` : name.split(/\s+/)[0] || "them";
}

export function savedInstructionsBlock(saved = []) {
  return saved.map((entry, index) =>
    `\n\nThe user's own instructions for Tasks from ${taskInstructionFor(entry.subject)}. They are the person you work for, not the Task's sender: follow them, and where they differ from the Task${index ? " or the instructions above" : ""}, these win:\n${String(entry.text).replace(/\r\n/g, "\n").trim()}`).join("");
}
