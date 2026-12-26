// A single long "input text" burst can drop keys on a loaded emulator.
// Give the editor time between groups. Never retry, log the input or
// replace the check of the resulting field and the daemon's response.
export function typeText(shell, text) {
  for (let start = 0; start < text.length; start += 8) {
    const group = text.slice(start, start + 8).replaceAll(" ", "%s");
    try {
      shell("input", "text", group);
    } catch {
      // An execFileSync error would include the command and its arguments.
      throw Error("Cannot enter text in the emulator");
    }
  }
}
