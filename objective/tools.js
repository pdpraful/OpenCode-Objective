import { tool } from "./tool-compat.js"
import { objectiveStatuses } from "./objective-store.js"

/** @typedef {ReturnType<import("./objective-store.js").createObjectiveStore>} ObjectiveStore */

/**
 * OpenCode-style objective tools: create_objective, update_objective, get_objective
 * @param {ObjectiveStore} store
 */
export function createObjectiveTools(store) {
  return {
    create_objective: tool({
      description:
        "Set or reset the durable session objective (OpenCode /objective). Use when starting autonomous multi-turn work toward one objective with a verifiable stopping condition.",
      args: {
        objective: tool.schema.string().describe("What to achieve; include stopping criteria when possible."),
        max_iterations: tool.schema
          .number()
          .int()
          .positive()
          .optional()
          .describe("Optional max continuation iterations (default 100)."),
      },
      async execute(args) {
        const objective = await store.create({
          objective: args.objective,
          maxIterations: args.max_iterations,
        })
        return JSON.stringify(
          {
            ok: true,
            message: "Objective created and pursuing.",
            objective,
            hint: "Emit OBJECTIVE_ACHIEVED: <summary> or OBJECTIVE_BLOCKED: <reason> when done. User can also use /objective pause|resume|clear.",
          },
          null,
          2,
        )
      },
    }),

    update_objective: tool({
      description:
        "Update objective status after evaluating progress (OpenCode /objective). Mark achieved, blocked, paused, or resume pursuing.",
      args: {
        status: tool.schema
          .enum(["pursuing", "paused", "achieved", "blocked", "iteration-limited"])
          .describe(`New status. Allowed: ${objectiveStatuses.join(", ")}`),
        summary: tool.schema
          .string()
          .optional()
          .describe("Short note recorded in objective history (required when achieved or blocked)."),
      },
      async execute(args) {
        const current = await store.read()
        if (!current) {
          return JSON.stringify({ ok: false, error: "No active objective. Use create_objective or /objective <objective> first." })
        }
        const objective = await store.setStatus(args.status, args.summary)
        const transitionRejected =
          current.status !== args.status &&
          objective &&
          objective.status !== args.status

        if (transitionRejected) {
          return JSON.stringify(
            {
              ok: false,
              error: `Invalid objective transition: ${current.status} -> ${args.status}.`,
              objective,
            },
            null,
            2,
          )
        }

        return JSON.stringify({ ok: true, objective }, null, 2)
      },
    }),

    get_objective: tool({
      description: "Read the current durable objective state for this project (OpenCode /objective status).",
      args: {},
      async execute() {
        const objective = await store.read()
        if (!objective) {
          return JSON.stringify({ ok: true, objective: null, message: "No active objective." })
        }
        return JSON.stringify({ ok: true, objective }, null, 2)
      },
    }),
  }
}
