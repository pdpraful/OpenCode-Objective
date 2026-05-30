# /objective — OpenCode Plugin

Durable autonomous objective loop for **OpenCode**. Lets AI agents pursue complex, multi-turn tasks across sessions — with iteration guards, state persistence, and automatic continuation.

---

## Install & Setup

### Prerequisites

- Node.js 18 or newer
- npm available on your `PATH`
- OpenCode installed and configured for the account you use to run setup

### One-Prompt OpenCode Setup

Copy this prompt into OpenCode to have it install and verify the plugin for you:

```text
Set up the OpenCode Objective Plugin.

Run this command:

npm install -g git+https://github.com/pdpraful/OpenCode-Objective.git

Then run this verification command:

objective-plugin

If either command fails, stop and show me the exact command and error output.
If setup succeeds, tell me to restart OpenCode and then run /objective help in a project.
```

### Manual Install

```bash
npm install -g git+https://github.com/pdpraful/OpenCode-Objective.git
```

The repository must be public for the HTTPS install command to work.

The npm install command pulls the package from GitHub and installs the `objective-plugin` CLI command from the package `bin` entry:

```json
"bin": {
  "objective-plugin": "./setup.js"
}
```

Then run setup:

```bash
objective-plugin
```

Setup performs four actions:

1. Verifies the Node.js version.
2. Creates OpenCode symlinks:
   - `~/.config/opencode/plugin/objective.js`
   - `~/.config/opencode/command/objective.md`
3. Merges objective-agent permissions into `~/.config/opencode/opencode.jsonc`, including external-directory access for projects on external volumes.

Restart OpenCode after install so it reloads the plugin, command, and permission config.

### Verify Installation

Run one command:

```bash
objective-plugin
```

If setup succeeds, the plugin symlink, command symlink, CLI command, and OpenCode permission block are in place. Restart OpenCode, then open a project and run:

```text
/objective help
```

---

## How It Works

1. You type `/objective <task>` in OpenCode chat.
2. The plugin reads the command and saves your objective to `.opencode/objective.json` before the first agent response.
3. When OpenCode becomes idle, the plugin sends a continuation prompt so the agent keeps working without another message from you.
4. The agent finishes by sending `OBJECTIVE_ACHIEVED: <summary>` or stops with `OBJECTIVE_BLOCKED: <reason>`.
5. The plugin updates the objective state and stops the loop.

OpenCode custom commands are still LLM-backed. The plugin hooks the command lifecycle to create/update durable state; it does not rely on the command template alone.

---

## Commands

| Command | Description |
|---------|-------------|
| `/objective <task>` | Start pursuing a new objective |
| `/objective <task> --max-iterations 50` | Set with custom iteration cap |
| `/objective status` | Show current objective, iteration, and token usage |
| `/objective pause` | Pause the continuation loop |
| `/objective resume` | Resume a paused objective |
| `/objective refresh` | Reset iteration/token counters and resume |
| `/objective clear` | Remove the active objective entirely |
| `/objective help` | Show command reference |

---

## Agent Tools

The plugin exposes three tools the agent uses to manage objective state programmatically:

### `create_objective`
Set or reset the active objective.

| Arg | Type | Default | Description |
|-----|------|---------|-------------|
| `objective` | string | required | What to achieve — include a verifiable stopping condition |
| `max_iterations` | number | 100 | Max continuation loops before halting |

### `update_objective`
Transition the objective status.

| Arg | Type | Description |
|-----|------|-------------|
| `status` | enum | `pursuing` · `paused` · `achieved` · `blocked` · `iteration-limited` |
| `summary` | string | Note recorded in history (required for `achieved`/`blocked`) |

### `get_objective`
Read the current objective state. No arguments.

---

## State Machine

```mermaid
stateDiagram-v2
    state "pursuing" as pursuing
    state "paused" as paused
    state "achieved" as achieved
    state "blocked" as blocked
    state "iteration-limited" as iteration_limited

    [*] --> pursuing: start objective

    pursuing --> paused: pause command
    pursuing --> achieved: achievement signal
    pursuing --> blocked: blocked signal
    pursuing --> iteration_limited: iteration limit

    paused --> pursuing: resume or refresh
    blocked --> paused: resume command
    iteration_limited --> paused: refresh command

    achieved --> [*]
```

- `achieved` is **terminal** — only `create_objective` or `/objective refresh` can start a new loop
- `blocked` and `iteration-limited` can be resumed via `/objective resume` → `paused`, then `/objective refresh`

---

## State file

Each project stores objective state in `.opencode/objective.json`:

```json
{
  "objective": "Build unit tests with 100% coverage",
  "status": "pursuing",
  "session_id": "ses_...",
  "iteration": 3,
  "tokens_used": 12400,
  "max_iterations": 100,
  "created_at": "2026-05-30T10:00:00.000Z",
  "updated_at": "2026-05-30T10:05:00.000Z",
  "history": []
}
```

The file is project-local (inside `.opencode/`). Do not commit this runtime state; this repository ignores `.opencode/` by default.

---

## Limits

- **Iteration cap**: loop halts after `max_iterations` continuations.
- **Iteration limit** sets status to `iteration-limited` and stops the loop.

---

## Token Usage Disclaimer

The Objective Plugin can automatically submit continuation prompts while an objective is active. Each continuation can trigger additional model calls in OpenCode and may consume tokens from the configured AI provider.

Token counters shown by the plugin are best-effort operational estimates based on OpenCode message metadata or text-size fallback estimates. They are not a billing ledger and may differ from provider invoices, especially when caching, reasoning tokens, tool calls, retries, or provider-specific accounting are involved.

Use `--max-iterations`, `/objective status`, `/objective pause`, and `/objective clear` to control usage. By installing or using this plugin, you are responsible for monitoring token consumption, API usage, and any related provider costs.

---

## Safety Controls & Configuration

The Objective Plugin includes safety controls that help prevent infinite loops, pause for your permission gates, and restrict command execution:

### 1. Permission Gate Auto-Pause
To prevent the plugin from continuing while OpenCode is waiting for your approval or clarification:
* **Reactive Gate Tracking**: The plugin tracks `permission.asked`/`permission.updated` and `permission.replied` events to maintain a list of active gates. It also tracks `question.asked`/`question.replied`/`question.rejected` events. Auto-continuation is suspended if any permission request or question is pending.
* **Polling Safety Net**: If supported by the client, the plugin also checks `/permission` and `/question` REST API endpoints to confirm there are no outstanding requests before resuming the loop.
* **External Directory Access**: The installer configures `permission.external_directory = "allow"` globally and for the `objective` agent so projects on external volumes do not get stuck on directory approval prompts during continuation.

### 2. YOLO Mode
In development environments where commands are auto-approved, you can bypass all permission checks by setting the environment variable:
```bash
export OPENCODE_YOLO=true
```
When YOLO mode is active, the plugin continues execution without checking for pending permissions or questions.

### 3. Inactivity TTL Auto-Pause
If no continuation activity is logged for 30 minutes (e.g., due to a disconnected runner or terminal environment), the plugin automatically transitions the objective to `paused` and triggers a warning notification.

### 4. Configurable Command Whitelist
The plugin enforces strict command whitelisting to protect against command injection and shell chaining:
* **Default Whitelist**: Allows standard non-destructive commands (`git status`, `git diff`, `git show`, `git log`, `git rev-parse`, `git cat-file`, `npm`, `grep`, `ls`, `find`, `pwd`).
* **Custom Whitelist**: You can configure a custom whitelist by initializing the plugin with options:
  ```javascript
  ObjectivePlugin(ctx, { whitelist: ["custom-cmd-1", "custom-cmd-2"] })
  ```
  Or programmatically:
  ```javascript
  import { setWhitelist } from "./objective/utils.js";
  setWhitelist(["custom-cmd-1", "custom-cmd-2"]);
  ```

---


## Example flow

### 1. Start a task

```
/objective Refactor auth module to use JWT and add tests --max-iterations 50
```

Plugin creates `.opencode/objective.json`, injects objective into system prompt, begins loop.

### 2. Agent works autonomously

On each idle, the plugin sends:

```
## Active Objective Check

Current Objective: Refactor auth module to use JWT and add tests
Iteration: 2 | Tokens used: 8400

1. Is the objective achieved? If YES → OBJECTIVE_ACHIEVED: <summary>
2. Are you blocked? If YES → OBJECTIVE_BLOCKED: <reason>
3. Continue working. Execute the next action immediately.
```

### 3. Agent completes

```
All tests passing. JWT auth fully implemented.
OBJECTIVE_ACHIEVED: Refactored auth to JWT, added 12 tests, all green.
```

Plugin sets `status: achieved`, fires success toast, stops loop.

### 4. Agent gets blocked

```
OBJECTIVE_BLOCKED: No access to production database credentials.
```

The plugin sets `status: blocked`, shows a warning, and stops the loop. After you resolve the blocker, run:

```
/objective resume
```

---

## Uninstall

```bash
objective-plugin uninstall
```

Uninstall is idempotent and safe to run more than once. It removes:

- `~/.config/opencode/plugin/objective.js`
- `~/.config/opencode/command/objective.md`
- the global `objective-plugin` CLI command installed by npm
- the `agent.objective` permission block in `~/.config/opencode/opencode.jsonc`

Restart OpenCode after uninstall.

Uninstall does not remove per-project `.opencode/objective.json` state files. It also leaves top-level OpenCode permissions, such as `permission.external_directory`, in place so it does not accidentally revert settings that may be shared with other OpenCode workflows. Review `~/.config/opencode/opencode.jsonc` manually if you want to tighten those settings.

---

## License

MIT License

Copyright (c) 2026 Praful Dusane

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files, to deal in the software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the software, and to permit persons to whom the software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES, OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT, OR OTHERWISE, ARISING FROM, OUT OF, OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
