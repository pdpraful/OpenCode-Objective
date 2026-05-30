import { createObjectiveCommandHandler } from "./command.js"
import { createObjectiveStore } from "./objective-store.js"
import { createObjectiveLoopHandler } from "./loop.js"
import { createObjectiveTools } from "./tools.js"
import { extractSessionID, get, isCommandWhitelisted, isRecord } from "./utils.js"

/** @type {import("@opencode-ai/plugin").Plugin} */
export const ObjectivePlugin = async (ctx, options) => {
  const rootFromCtx = ctx.directory || ctx.worktree || ctx.root
  const root = rootFromCtx || process.cwd()
  const store = createObjectiveStore(root)
  const command = createObjectiveCommandHandler(store, ctx.client)
  const loop = createObjectiveLoopHandler(store, ctx.client, root)
  const objectiveTools = createObjectiveTools(store)

  // Configure command whitelist from plugin options if provided
  if (options && Array.isArray(options.whitelist)) {
    const { setWhitelist } = await import("./utils.js")
    setWhitelist(options.whitelist)
    await loop.log(ctx.client, "info", `objective: custom whitelist configured with ${options.whitelist.length} entries`)
  }

  await loop.log(ctx.client, "info", `objective initialized at ${root}`)

  // Validate/log which client APIs are present so missing surfaces are diagnosable.
  const hasPromptAsync = isRecord(ctx.client?.session) && typeof ctx.client.session.promptAsync === "function"
  const hasPrompt = isRecord(ctx.client?.session) && typeof ctx.client.session.prompt === "function"
  const hasLog = isRecord(ctx.client?.app) && typeof ctx.client.app.log === "function"
  await loop.log(ctx.client, "info", `objective API surface: promptAsync=${hasPromptAsync} prompt=${hasPrompt} log=${hasLog} root=${root}`)

  if (!rootFromCtx) {
    await loop.log(ctx.client, "warn", `objective: no ctx.directory/worktree/root set; falling back to process.cwd() (${root})`)
  }

  return {
    tool: objectiveTools,
    event: async ({ event }) => {
      try {
        // Track permission gate lifecycle for ALL events (reactive gate detection)
        loop.handleEvent(event)

        if (event.type === "session.idle") {
          await loop.handleSessionIdle(event.properties, {})
        }
        if (event.type === "message.updated") {
          await loop.handleMessageUpdated(event.properties, {})
        }
      } catch (err) {
        await loop.log(ctx.client, "error", `Error handling event ${event.type}: ${err.message}`)
      }
    },
    "command.execute.before": async (input, output) => {
      try {
        await command.handle(input, output)
      } catch (err) {
        await loop.log(ctx.client, "error", `Error in command.execute.before: ${err.message}`)
      }
    },
    "tool.execute.before": async (input, output) => {
      try {
        const toolName = get(input, "tool")
        if (toolName !== "bash") return

        const objective = await store.read()
        if (!objective || objective.status !== "pursuing") return

        const sessionID = extractSessionID(input)
        if (objective.session_id && sessionID && objective.session_id !== sessionID) return

        const commandText = get(output, "args.command")
        if (typeof commandText !== "string") return
        if (isCommandWhitelisted(commandText)) return

        throw new Error(`objective: blocked non-whitelisted bash command: ${commandText}`)
      } catch (err) {
        await loop.log(ctx.client, "error", `Error in tool.execute.before: ${err.message}`)
        throw err
      }
    },
    "experimental.session.compacting": async (input, output) => {
      try {
        await loop.handleCompacting(input, output)
      } catch (err) {
        await loop.log(ctx.client, "error", `Error in session compaction: ${err.message}`)
      }
    },
    "experimental.chat.system.transform": async (_input, output) => {
      try {
        const objective = await store.read()
        // Only inject the system prompt when actively pursuing the objective.
        if (!objective || objective.status !== "pursuing") return
        const text = `Active Objective: ${objective.objective}
Status: ${objective.status} | Iteration: ${objective.iteration} | Tokens: ${objective.tokens_used}

When status is pursuing, work toward the objective. When done, output OBJECTIVE_ACHIEVED: <summary>. If blocked, output OBJECTIVE_BLOCKED: <reason>.
Manage state using create_objective, update_objective, and get_objective tools.
Continuation prompts are work requests. Do not answer them by repeating the objective or instructions; either emit OBJECTIVE_ACHIEVED/OBJECTIVE_BLOCKED or take the next concrete tool-backed action immediately.
DO NOT call unavailable tools like 'stat'. If you need to check file status, metadata, or existence, use 'bash' (e.g. running 'stat <file>' or '[ -f <file> ]') or use other file tools.`
        if (Array.isArray(output.system)) {
          output.system.push(text)
        } else if (typeof output.system === "string") {
          output.system += `\n\n${text}`
        } else {
          output.system = [text]
        }
      } catch (err) {
        await loop.log(ctx.client, "error", `Error in system transform: ${err.message}`)
      }
    },
  }
}

export default ObjectivePlugin
