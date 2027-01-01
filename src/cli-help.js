// `relay uninstall --help` used to uninstall Relay: the flag was parsed, then
// ignored, and the command ran. Asking how a command works never runs it.

// These read their own arguments: a build's command line can hold a --help of
// its own, and the protocol helper prints its own usage.
const OWN_ARGUMENTS = new Set(["build", "land", "protocol"]);

/** Whether this command line asks what the command does instead of asking for it. */
export function asksForHelp(command, args = []) {
  if (["help", "--help", "-h"].includes(command)) return true;
  if (OWN_ARGUMENTS.has(command)) return false;
  return args.includes("--help") || args.includes("-h");
}
