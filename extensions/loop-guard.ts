// loop-guard — break coding-loop retry spirals.
//
// Tracks consecutive tool errors per tool name. The 1st failure is often a
// transient typo, so stay silent; on the 2nd, 4th, 6th... consecutive failure
// of the same tool, append a nudge to the tool_result telling the model to
// re-read fresh and change strategy instead of retrying verbatim. A success
// resets that tool's counter. FAIL-OPEN: any problem returns undefined and
// never breaks the tool result.
//
// Generic and host-independent: no paths, models, or operator-specific
// configuration. MIT-compatible.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  const consecutiveErrors = new Map<string, number>();

  const reset = () => consecutiveErrors.clear();

  pi.on("session_start", async () => {
    reset();
  });

  pi.on("agent_start", async () => {
    reset();
  });

  pi.on("tool_result", async (event: any) => {
    try {
      const toolName = String(event.toolName ?? "unknown");
      if (!event.isError) {
        consecutiveErrors.set(toolName, 0);
        return undefined;
      }
      const count = (consecutiveErrors.get(toolName) ?? 0) + 1;
      consecutiveErrors.set(toolName, count);
      if (count < 2 || count % 2 !== 0) return undefined;
      if (!Array.isArray(event?.content)) return undefined;
      return {
        content: [
          ...event.content,
          {
            type: "text",
            text:
              '\n\n[LOOP GUARD] Tool "' +
              toolName +
              '" failed ' +
              count +
              ' times in a row. Stop retrying the same call — re-read the target file or error output fresh and change strategy (never alternate between broken attempts).',
          },
        ],
        structuredContent: event.structuredContent,
        details: event.details,
        isError: event.isError,
        usage: event.usage,
      };
    } catch {
      return undefined; // fail-open
    }
  });
}