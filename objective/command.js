import { appendPrompt, get, markHandled, triggerToast, extractSessionID } from "./utils.js"

/** @typedef {ReturnType<import("./objective-store.js").createObjectiveStore>} ObjectiveStore */

/**
 * @typedef {(
 *   | { type: "set"; objective: string; maxIterations?: number }
 *   | { type: "status" }
 *   | { type: "pause" }
 *   | { type: "resume" }
 *   | { type: "refresh" }
 *   | { type: "clear" }
 *   | { type: "help" }
 *   | { type: "ignore" }
 * )} CommandAction
 */

/**
 * @param {ObjectiveStore} store
 * @param {unknown} [client]
 */
export function createObjectiveCommandHandler(store, client) {
  /** @param {unknown} input @param {unknown} output */
  async function handle(input, output) {
    const raw = extractCommand(input)
    const action = parseObjectiveCommand(raw)
    if (action.type === "ignore") return

    markHandled(output)

    const triggerToastLocal = (title, message, variant) => {
      triggerToast(client, output, title, message, variant)
    }

    if (action.type === "set") {
      const sessionID = extractSessionID(input)
      const objective = await store.create({
        objective: action.objective,
        maxIterations: action.maxIterations,
        sessionID,
      })
      const preview = getObjectivePreview(objective.objective)
      triggerToastLocal("🎯 Objective Started", preview, "success")
      appendPrompt(
        output,
        `${formatObjectiveStatus(objective, "Started")}\n` +
        `Important: Any previous objectives, iterations, and context are now obsolete. Focus entirely on achieving the new active objective: "${objective.objective}".\n` +
        `When complete, output OBJECTIVE_ACHIEVED: <summary>.`
      )
      return
    }

    if (action.type === "status") {
      const objective = await store.read()
      if (!objective) {
        triggerToastLocal("ℹ️ Objective Status", "No active objective.", "info")
        appendPrompt(output, "No active objective.")
        return
      }
      const label = objective.status.toUpperCase()
      const preview = getObjectivePreview(objective.objective)
      triggerToastLocal(`Objective status: ${label}`, preview, "info")
      appendPrompt(output, formatObjectiveStatus(objective, "Status"))
      return
    }

    if (action.type === "pause") {
      const objective = await store.setStatus("paused", "Paused by /objective pause.")
      if (!objective) {
        triggerToastLocal("Objective Paused", "No active objective.", "warning")
        appendPrompt(output, "No active objective.")
        return
      }
      const preview = getObjectivePreview(objective.objective)
      triggerToastLocal("⏸️ Objective Paused", preview, "warning")
      appendPrompt(output, formatObjectiveStatus(objective, "Paused"))
      return
    }

    if (action.type === "resume") {
      const objective = await store.setStatus("pursuing", "Resumed by /objective resume.")
      if (!objective) {
        triggerToastLocal("Objective Resumed", "No active objective.", "warning")
        appendPrompt(output, "No active objective.")
        return
      }
      const preview = getObjectivePreview(objective.objective)
      triggerToastLocal("🎯 Objective Resumed", preview, "success")
      appendPrompt(output, formatObjectiveStatus(objective, "Resumed"))
      return
    }

    if (action.type === "refresh") {
      const objective = await store.update((current) => {
        if (current.status === "achieved") return current
        return {
          ...current,
          status: "pursuing",
          iteration: 0,
          tokens_used: 0,
        }
      })
      if (!objective) {
        triggerToastLocal("Objective Refreshed", "No active objective.", "warning")
        appendPrompt(output, "No active objective.")
        return
      }
      if (objective.status === "achieved") {
        triggerToastLocal("Objective refresh blocked", "Achieved objectives are terminal. Start a new objective instead.", "warning")
        appendPrompt(output, formatObjectiveStatus(objective, "Refresh Blocked"))
        return
      }
      const preview = getObjectivePreview(objective.objective)
      triggerToastLocal("🔄 Objective Refreshed", `Resumed and reset metrics: ${preview}`, "success")
      appendPrompt(output, formatObjectiveStatus(objective, "Refreshed"))
      return
    }

    if (action.type === "clear") {
      await store.clear()
      const statusText = `------------------------------------------------
🎯 Objective Plugin | Clear
------------------------------------------------
The active objective was successfully removed.
------------------------------------------------`
      triggerToastLocal("Objective cleared", "The active objective was removed.", "info")
      appendPrompt(output, statusText)
      return
    }

    if (action.type === "help") {
      const helpText = `🎯 Objective Plugin Help:
- /objective <text> [--max-iterations <count>] : Start a new objective
- /objective status : Show progress of current objective
- /objective pause  : Pause continuation loop
- /objective resume : Resume continuation loop
- /objective refresh: Reset metrics back to 0
- /objective clear  : Clear the active objective`
      triggerToastLocal("Objective Help", "Help menu shown in chat.", "info")
      appendPrompt(output, helpText)
      return
    }
  }

  return { handle }
}

/** @param {string} raw @returns {CommandAction} */
export function parseObjectiveCommand(raw) {
  const normalized = raw.trim()
  if (!normalized.startsWith("/objective") && !normalized.startsWith("objective")) return { type: "ignore" }

  const withoutSlash = normalized.startsWith("/") ? normalized.slice(1) : normalized
  const rest = withoutSlash.replace(/^objective\s*/, "").trim()

  if (!rest) return { type: "status" }

  const lowerRest = rest.toLowerCase()
  if (lowerRest === "status") return { type: "status" }
  if (lowerRest === "pause") return { type: "pause" }
  if (lowerRest === "resume") return { type: "resume" }
  if (lowerRest === "refresh") return { type: "refresh" }
  if (lowerRest === "clear") return { type: "clear" }
  if (lowerRest === "help") return { type: "help" }

  const maxIterationsRegex = /(?:^|\s)--max-iterations(?:=|\s+)(\d+)(?:\s|$)/
  const maxIterationsMatch = rest.match(maxIterationsRegex)
  const maxIterations = maxIterationsMatch ? Number(maxIterationsMatch[1]) : undefined

  let objective = rest.replace(maxIterationsRegex, " ").trim()

  if (
    (objective.startsWith('"') && objective.endsWith('"')) ||
    (objective.startsWith("'") && objective.endsWith("'"))
  ) {
    objective = objective.slice(1, -1).trim()
  }

  if (!objective) return { type: "status" }
  return { type: "set", objective, maxIterations }
}

function getObjectivePreview(text, limit = 60) {
  return text.length > limit ? text.slice(0, limit) + "..." : text
}

/** @param {{ objective: string, status: string, iteration: number, tokens_used: number }} objective */
function formatObjectiveStatus(objective, actionTitle = "Status") {
  const statusEmoji = {
    pursuing: "🎯",
    paused: "⏸️",
    achieved: "✅",
    "iteration-limited": "⚠️",
    blocked: "🛑",
  }[objective.status] || "ℹ️"
  const label = objective.status.toUpperCase()
  return `------------------------------------------------
${statusEmoji} Objective Plugin | ${actionTitle}
------------------------------------------------
Active: ${objective.objective}
State: ${label} | Iteration: ${objective.iteration} | Tokens: ${objective.tokens_used.toLocaleString()}
------------------------------------------------`
}

/** @param {unknown} input */
function extractCommand(input) {
  const name = [
    get(input, "name"),
    get(input, "properties.name"),
    get(input, "event.properties.name"),
    get(input, "payload.properties.name"),
  ].find((value) => typeof value === "string")
  const args = [
    get(input, "arguments"),
    get(input, "properties.arguments"),
    get(input, "event.properties.arguments"),
    get(input, "payload.properties.arguments"),
  ].find((value) => typeof value === "string")

  if (name === "objective") return `objective ${args ?? ""}`

  const commandName = [
    get(input, "command"),
    get(input, "properties.command"),
    get(input, "event.properties.command"),
    get(input, "payload.properties.command"),
  ].find((value) => typeof value === "string")

  if (commandName === "objective" || commandName === "/objective") {
    return `objective ${args ?? ""}`
  }

  const candidates = [
    commandName,
    get(input, "arguments"),
    get(input, "text"),
  ]
  return candidates.find((value) => typeof value === "string") ?? ""
}
