# Objective Plugin Documentation & Philosophy

The **Objective Plugin** is a stateful orchestration layer for **OpenCode** designed to support autonomous, multi-turn AI agents working toward complex, long-running objectives. 

---

## 1. Design Philosophy

Typical LLM chat interfaces operate on a simple **request-response** paradigm. While powerful, this structure is poorly suited for autonomous coding tasks that require dozens of steps (compiling, running tests, fixing errors, refactoring). 

The Objective Plugin introduces three core architectural principles to enable true agentic autonomy:

1. **Durable State Persistence**: The active objective is saved in `.opencode/objective.json`. Even if the workspace is reloaded, the chat session compacted, or the compiler restarted, the agent retains the objective and its execution context.
2. **Autonomous Continuation Loop**: When an agent finishes a turn without completing the objective, OpenCode fires a `session.idle` event. The plugin catches this and automatically prompts the agent to continue, preventing the loop from stalling.
3. **Safety Guardrails**: Autonomous loops can run away. The plugin enforces safety boundaries via user-defined maximum iteration counts.

---

## 2. Architecture & Data Flow

The plugin is structured into distinct, modular components:

* **ObjectiveStore (`objective-store.js`)**: An atomic, file-backed state repository with concurrency queuing, stale-lock detection/recovery, and automatic recovery of corrupted state files.
* **Command Handler (`command.js`)**: Router and command parser for slash commands (e.g. `/objective status`, `/objective pause`).
* **Loop Handler (`loop.js`)**: The engine that drives the continuation loop, extracts token usage from message outputs, and parses assistant messages for termination conditions (`OBJECTIVE_ACHIEVED` / `OBJECTIVE_BLOCKED`).
* **Plugin Entry Point (`index.js`)**: Exposes registered tools (`create_objective`, `update_objective`, `get_objective`) and hooks into OpenCode lifecycle hooks.

### Execution Loop Diagram

```text
                         +──────────────────────────+
                         │  User: /objective cmd    │
                         +─────────────┬────────────+
                                       │
                                       ▼
                         +──────────────────────────+
                         │     Command Handler      │
                         +─────────────┬────────────+
                                       │
                                       ▼
                         +──────────────────────────+
                         │  .opencode/objective.json│◄─────────────────────┐
                         +─────────────┬────────────+                      │
                                       │                                   │
               ┌───────────────────────┴───────────────────────┐           │
               ▼                                               ▼           │
  +─────────────────────────+                     +────────────────────────+   │
  │    System Transform     │                     │   session.idle Event   │   │
  +────────────┬────────────+                     +────────────┬───────────+   │
               │                                               │           │
               ▼                                               ▼           │
  +─────────────────────────+                     +────────────────────────+   │
  │ System Prompt Injected  │                     │      Loop Handler      │   │
  +─────────────────────────+                     +────────────┬───────────+   │
                                                               │           │
                                                               ▼           │
                                                  +────────────────────────+   │
                                                  │  Submit Continuation   │   │
                                                  +────────────┬───────────+   │
                                                               │           │
                                                               ▼           │
                                                  +────────────────────────+   │
                                                  │   Agent Execution      │   │
                                                  +────────────┬───────────+   │
                                                               │           │
                                                               ▼           │
                                                  +────────────────────────+   │
                                                  │ message.updated Event  │   │
                                                  +────────────┬───────────+   │
                                                               │           │
                                                               ▼           │
                                                  +────────────────────────+   │
                                                  │Check Assistant Response│   │
                                                  +────┬───────┬───────┬───+   │
                                                       │       │       │       │
                     ┌─────────────────────────────────┘       │       └───────┼───┐
                     ▼                                         ▼               ▼   │
        +─────────────────────────+               +────────────────────────+   │   │
        │ Status: ACHIEVED        │               │ Status: BLOCKED        │   │   │
        │ (OBJECTIVE_ACHIEVED)    │               │ (OBJECTIVE_BLOCKED)    │   │   │
        +─────────────────────────+               +────────────────────────+   │   │
                                                                               │   │
                                                  +────────────────────────+   │   │
                                                  │ Update Tokens & Iters  ├───┘   │
                                                  +────────────────────────+       │
                                                                                   │
                                                  +────────────────────────+       │
                                                  │Status:ITERATION-LIMITED◄───────┘
                                                  +────────────────────────+
```

---

## 3. Lifecycle Hooks

The plugin integrates into OpenCode using the following event hooks:

| Hook Name | Purpose |
|---|---|
| `command.execute.before` | Reads slash command payloads before the command template runs so objective state is persisted before the first agent response. |
| `tool.execute.before` | Enforces the objective shell command whitelist for active objective sessions. |
| `session.idle` | Triggers whenever the AI finishes its turn and the UI goes idle, driving auto-continuation. |
| `message.updated` | Fired when the AI assistant emits a response. Used to parse tokens and detect termination phrases. |
| `experimental.chat.system.transform` | Dynamic prompt injector. Prepends the active objective, current status, and iteration limits to the hidden system prompt. |
| `experimental.session.compacting` | Injects state metadata into the compression context when chat history is compacted, ensuring state remains persistent. |

---

## 4. Termination, Safety Guards & Recovery

### Termination
The continuation loop runs until one of the following occurs:
- **Achieved**: The assistant outputs `OBJECTIVE_ACHIEVED: <summary>`.
- **Blocked**: The assistant outputs `OBJECTIVE_BLOCKED: <reason>`.
- **Iteration Limit**: The loop count reaches the max allowed iterations.
- **Paused**: The user enters `/objective pause`.
- **Auto-Paused**: Bounded inactivity or manual state transition.

### Safety Guards
The plugin features robust guardrails to prevent runaway AI agent loops and protect system resources:
1. **Reactive Permission and Question Gates**: The loop handler listens to all event hooks. When a `permission.asked`, `permission.updated`, or `question.asked` event is captured, the corresponding request ID is tracked. Continuation prompts are withheld while any permission request or question is active. Matching `permission.replied`, `question.replied`, and `question.rejected` events clear the gate.
2. **YOLO Mode**: Bypasses all permission gate checks if `process.env.OPENCODE_YOLO` is set to `"true"` or `"1"`.
3. **Inactivity TTL**: An auto-pause safety net triggers if no continuation loop activity occurs for 30 minutes, preventing orphaned or disconnected sessions from consuming tokens.
4. **Command Whitelisting**: Checks shell commands against a configurable whitelist to prevent shell command injection or chaining. A custom whitelist can be passed via plugin config options or set via `setWhitelist(prefixes)`.
5. **External Directory Access**: The installer configures top-level and `objective` agent `external_directory` permission so projects on external volumes can continue without getting trapped behind directory approval prompts.

### Recovery & Locking Safety
To prevent file-system collisions across parallel processes:
- All file writes are enqueued and serialized.
- Writes use a `.lock` file. If the process holding a lock crashes, the store reads the lock's PID, detects process deadness via signal checking, automatically prunes the lock, and resumes.
- Corrupted JSON files are backed up dynamically with a timestamp prefix (`.corrupted.<timestamp>`) and reset automatically to prevent startup loops.
