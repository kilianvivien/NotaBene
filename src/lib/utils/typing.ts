/**
 * Whether the student is in the middle of typing (plan §2.1 step 2).
 *
 * Background work asks before it starts: a vocabulary harvest, a PDF being
 * indexed, a scheduled backup and a cleanup can all wait for a pause, and a
 * keystroke cannot wait for them. Nothing here can hold work for ever, since
 * nobody types without pausing.
 */
const REST_MS = 2_000;

let lastTyped = Number.NEGATIVE_INFINITY;

export function noteTyping(): void {
  lastTyped = performance.now();
}

/** Resolves at the first pause in typing; at once when nobody is typing. */
export async function typingRests(restMs = REST_MS): Promise<void> {
  for (;;) {
    const left = restMs - (performance.now() - lastTyped);
    if (left <= 0) return;
    await new Promise((resolve) => setTimeout(resolve, Math.ceil(left)));
  }
}
