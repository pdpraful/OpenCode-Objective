/** @typedef {import("./objective-store.js").Objective} Objective */

export const continuationPrompt = `Active Objective: {{objective}}
Iteration: {{iteration}} | Tokens: {{tokens_used}}

This is a continuation request, not a status-report request. Do not restate these instructions or only summarize the objective.

Evaluate progress:
- If the objective is already complete, output exactly OBJECTIVE_ACHIEVED: <summary>.
- If progress is impossible without outside input, output exactly OBJECTIVE_BLOCKED: <reason>.
- Otherwise, take the next concrete action now by using tools, editing files, or running the requested verification command in this turn.`

export const achievedPrompt = `------------------------------------------------
🎯 Objective Plugin | Achieved
------------------------------------------------
Objective: "{{objective}}" has been achieved in {{iteration}} iterations.

Please provide a final summary of your accomplishments and verification.
------------------------------------------------`

export const blockedPrompt = `---
## Objective Blocked

The objective "{{objective}}" is blocked after {{iteration}} iterations.

Reason: see above. Provide a summary:
- What was attempted
- What is blocking progress
- Suggested next steps to unblock
---`

/** @param {string} template @param {Objective} objective */
export function renderPrompt(template, objective) {
  return template
    .replaceAll("{{objective}}", objective.objective)
    .replaceAll("{{iteration}}", String(objective.iteration))
    .replaceAll("{{tokens_used}}", String(objective.tokens_used))
}
