---
description: "Durable autonomous objective loop. Persists a task across sessions and auto-continues until done."
subtask: false
agent: objective
---

$ARGUMENTS

Start pursuing an objective:
```
/objective <task description> [--max-iterations <n>]
```

Control commands:
```
/objective status           show current objective, iteration, and token usage
/objective pause            pause the continuation loop
/objective resume           resume a paused objective
/objective refresh          reset iteration/token counters and resume
/objective clear            remove the active objective
/objective help             show this reference
```

Options:
- `--max-iterations <n>` — max continuation loops (default: 100)

The agent signals completion with `OBJECTIVE_ACHIEVED: <summary>` or a blocker with `OBJECTIVE_BLOCKED: <reason>`.
State is persisted to `.opencode/objective.json` in the current project.
