import { achievedPrompt, blockedPrompt, continuationPrompt, renderPrompt } from "./prompts.js"
import { appendPrompt, get, isRecord, triggerToast, extractSessionID, extractString } from "./utils.js"


/** @typedef {import("./objective-store.js").Objective} Objective */
/** @typedef {ReturnType<import("./objective-store.js").createObjectiveStore>} ObjectiveStore */

const OBJECTIVE_ACHIEVED = /(?:^|\n)\s*OBJECTIVE_ACHIEVED:\s*(.+)/i
const OBJECTIVE_BLOCKED = /(?:^|\n)\s*OBJECTIVE_BLOCKED:\s*(.+)/i

/**
 * @param {ObjectiveStore} store
 * @param {unknown} [client]
 * @param {string} [root]
 */
export function createObjectiveLoopHandler(store, client, root) {
  let inFlight = false
  let lastIdleKey = ""
  let lastIdleAt = 0
  /** @type {Set<string>} Track active permission gate IDs (from permission.updated/permission.asked events) */
  let activeGates = new Set()
  /** @type {Set<string>} Track active question IDs when the client emits question lifecycle events. */
  let activeQuestions = new Set()

  const triggerToastLocal = (output, title, message, variant) => {
    triggerToast(client, output, title, message, variant)
  }

  /**
   * Reactively tracks permission gate lifecycle from SSE events.
   * Called for EVERY event received by the plugin.
   * @param {{ type: string, properties?: Record<string, unknown> }} event
   */
  function handleEvent(event) {
    if (!event || !event.type) return
    // Track new permission gates
    if (event.type === "permission.updated" || event.type === "permission.asked") {
      const id = event.properties?.id || event.properties?.requestID
      if (id) {
        activeGates.add(String(id))
        log(client, "debug", `objective: gate opened — ${event.type} id=${id} (active: ${activeGates.size})`).catch(() => {})
      }
    }
    // Clear resolved gates
    if (event.type === "permission.replied") {
      const id = event.properties?.permissionID || event.properties?.requestID
      if (id) {
        activeGates.delete(String(id))
        log(client, "debug", `objective: gate closed — permission.replied id=${id} (active: ${activeGates.size})`).catch(() => {})
      }
    }
    if (event.type === "question.asked") {
      const id = event.properties?.id || event.properties?.requestID
      if (id) {
        activeQuestions.add(String(id))
        log(client, "debug", `objective: question opened — id=${id} (active: ${activeQuestions.size})`).catch(() => {})
      }
    }
    if (event.type === "question.replied" || event.type === "question.rejected") {
      const id = event.properties?.questionID || event.properties?.requestID || event.properties?.id
      if (id) {
        activeQuestions.delete(String(id))
        log(client, "debug", `objective: question closed — ${event.type} id=${id} (active: ${activeQuestions.size})`).catch(() => {})
      }
    }
  }

  /** @param {unknown} input @param {unknown} output */
  async function handleSessionIdle(input, output) {
    if (inFlight) return
    // YOLO mode: OpenCode auto-approves everything, skip all gate checks
    const isYolo = process.env.OPENCODE_YOLO === "true" || process.env.OPENCODE_YOLO === "1"
    const sessionID = extractSessionID(input)
    const idleKey = sessionID || `unknown-${Date.now()}-${Math.random()}`
    const now = Date.now()
    if (idleKey === lastIdleKey && now - lastIdleAt < 2_000) return
    lastIdleKey = idleKey
    lastIdleAt = now

    const objective = await store.read()
    if (!objective || objective.status !== "pursuing") return

    // Reactive gate check: if we've seen permission.asked events without matching replied events, skip.
    if (!isYolo && activeGates.size > 0) {
      await log(client, "info", `objective: ${activeGates.size} active gate(s) tracked via events; skipping continuation`)
      return
    }
    if (!isYolo && activeQuestions.size > 0) {
      await log(client, "info", `objective: ${activeQuestions.size} active question(s) tracked via events; skipping continuation`)
      return
    }

    // Check if there are any pending permission requests or question prompts in the session
    // to avoid sending continuation prompts while the user is actively being prompted.
    if (!isYolo) {
    try {
      if (client && typeof client === "object") {
        let pendingPermissions = []
        let pendingQuestions = []

        // 1. Try raw client._client.get API (v2 REST endpoint on standard client)
        if ("_client" in client && client._client && typeof client._client.get === "function") {
          try {
            const res = await client._client.get({
              url: "/permission",
              query: root ? { directory: root } : {}
            })
            pendingPermissions = Array.isArray(res) ? res :
                                 (res && Array.isArray(res.data) ? res.data :
                                 (res && Array.isArray(res.body) ? res.body : []))
          } catch (err) {
            await log(client, "debug", `objective: direct get /permission failed: ${err.message}`)
          }

          try {
            const res = await client._client.get({
              url: "/question",
              query: root ? { directory: root } : {}
            })
            pendingQuestions = Array.isArray(res) ? res :
                               (res && Array.isArray(res.data) ? res.data :
                               (res && Array.isArray(res.body) ? res.body : []))
          } catch (err) {
            await log(client, "debug", `objective: direct get /question failed: ${err.message}`)
          }
        }

        // 2. Fallback to client.permission.list if list was empty and it exists (mock or library v2/v1)
        if (pendingPermissions.length === 0 && "permission" in client && client.permission && typeof client.permission.list === "function") {
          try {
            // Try v1 queryOpts format first (matches test mock and legacy v1 client)
            const queryOpts = root ? { query: { directory: root } } : {}
            let res = await client.permission.list(queryOpts)
            let list = Array.isArray(res) ? res :
                       (res && Array.isArray(res.body) ? res.body : [])
            
            // Try v2 direct parameters format if that returned nothing
            if (list.length === 0) {
              res = await client.permission.list(root ? { directory: root } : {})
              list = Array.isArray(res) ? res :
                     (res && Array.isArray(res.data) ? res.data :
                     (res && Array.isArray(res.body) ? res.body : []))
            }
            pendingPermissions = list
          } catch (err) {
            await log(client, "debug", `objective: client.permission.list failed: ${err.message}`)
          }
        }

        // 3. Fallback to client.question.list if list was empty and it exists (mock or library v2/v1)
        if (pendingQuestions.length === 0 && "question" in client && client.question && typeof client.question.list === "function") {
          try {
            // Try v1 queryOpts format first (matches test mock and legacy v1 client)
            const queryOpts = root ? { query: { directory: root } } : {}
            let res = await client.question.list(queryOpts)
            let list = Array.isArray(res) ? res :
                       (res && Array.isArray(res.body) ? res.body : [])
            
            // Try v2 direct parameters format if that returned nothing
            if (list.length === 0) {
              res = await client.question.list(root ? { directory: root } : {})
              list = Array.isArray(res) ? res :
                     (res && Array.isArray(res.data) ? res.data :
                     (res && Array.isArray(res.body) ? res.body : []))
            }
            pendingQuestions = list
          } catch (err) {
            await log(client, "debug", `objective: client.question.list failed: ${err.message}`)
          }
        }

        // 4. Skip continuation if either has pending prompts
        if (pendingPermissions.length > 0) {
          await log(client, "info", `objective: session is idle but has ${pendingPermissions.length} pending permission requests; skipping continuation`)
          return
        }
        if (pendingQuestions.length > 0) {
          await log(client, "info", `objective: session is idle but has ${pendingQuestions.length} pending question prompts; skipping continuation`)
          return
        }
      }
    } catch (err) {
      await log(client, "warn", `objective: error checking pending permissions/questions: ${err.message}`)
    }
    }

    if (objective.iteration === 0) {
      lastIdleKey = ""
      lastIdleAt = 0
    }

    // Cross-instance dedup: if another instance just triggered a continuation
    // (within the last 3 seconds), skip to avoid double-driving the session.
    if (objective.last_continuation_at) {
      const lastAt = Date.parse(objective.last_continuation_at)
      if (Number.isFinite(lastAt) && Date.now() - lastAt < 3_000) return
    }

    // TTL check: auto-pause if no activity for 30 minutes (configurable)
    if (objective.last_continuation_at) {
      const staleness = Date.now() - Date.parse(objective.last_continuation_at)
      if (Number.isFinite(staleness) && staleness > 30 * 60 * 1000) {
        await store.setStatus("paused", "Auto-paused: no continuation activity for 30 minutes.")
        triggerToastLocal(output, "Objective auto-paused", "No activity for 30 minutes", "warning")
        await log(client, "warn", `objective: auto-paused due to 30-minute TTL expiration`)
        return
      }
    }

    if (objective.iteration >= objective.max_iterations) {
      await store.setStatus("iteration-limited", `Iteration limit reached (max: ${objective.max_iterations}).`)
      triggerToastLocal(output, "Objective iteration limit reached", objective.objective, "warning")
      return
    }

    // Set inFlight before the store mutation to close the race with concurrent idle events.
    inFlight = true
    const next = await store.update((current) => {
      if (!current || current.status !== "pursuing") return current
      return {
        ...current,
        iteration: current.iteration + 1,
        last_continuation_at: new Date().toISOString(),
        history: [
          ...current.history,
          {
            iteration: current.iteration + 1,
            summary: "Injected continuation prompt.",
            status: "in_progress",
            created_at: new Date().toISOString(),
          },
        ],
      }
    })
    if (!next || next.status !== "pursuing") {
      inFlight = false
      return
    }

    const prompt = renderPrompt(continuationPrompt, next)

    appendPrompt(output, prompt)
    triggerToastLocal(output, "Objective continuing", `${next.objective} (iteration ${next.iteration})`, "info")

    try {
      if (sessionID) {
        await submitPrompt(client, sessionID, prompt)
      }
    } finally {
      inFlight = false
    }
  }

  /** @param {unknown} input @param {unknown} output */
  async function handleMessageUpdated(input, output) {
    if (inFlight) return
    const objective = await store.read()
    if (!objective || objective.status !== "pursuing") return

    const sessionID = extractSessionID(input)
    if (objective.session_id && sessionID && objective.session_id !== sessionID) {
      await log(client, "info", `objective: ignoring message from session ${sessionID}; active objective belongs to ${objective.session_id}`)
      return
    }

    const role = extractString(input, [
      "info.role",
      "properties.info.role",
      "event.properties.info.role",
    ])
    if (role !== "assistant") return

    const created = get(input, "info.time.created") || get(input, "properties.info.time.created")
    const completed = get(input, "info.time.completed") || get(input, "properties.info.time.completed")
    if (!completed) return

    const messageTimeStr = created || completed
    if (messageTimeStr && objective.created_at) {
      const msgTime = Date.parse(messageTimeStr)
      const objectiveTime = Date.parse(objective.created_at)
      if (Number.isFinite(msgTime) && Number.isFinite(objectiveTime) && msgTime < objectiveTime) {
        await log(client, "info", `objective: ignoring message completed/created at ${messageTimeStr} as it is older than the active objective created at ${objective.created_at}`)
        return
      }
    }

    const messageID = extractString(input, [
      "info.id",
      "properties.info.id",
      "event.properties.info.id",
    ])
    if (messageID && messageID === objective.last_message_id) return

    const text = await extractResponseText(input, client)
    const tokens = extractTokens(input) ?? estimateTokens(text)
    const achieved = text.match(OBJECTIVE_ACHIEVED)
    const blocked = text.match(OBJECTIVE_BLOCKED)
    let transitioned = false

    const updated = await store.update((current) => {
      if (!current || current.status !== "pursuing") return current
      if (current.session_id && sessionID && current.session_id !== sessionID) return current
      if (messageID && messageID === current.last_message_id) return current

      /** @type {Objective} */
      const next = {
        ...current,
        tokens_used: current.tokens_used + (tokens ?? 0),
        last_message_id: messageID ?? current.last_message_id,
        last_response_text: text || current.last_response_text,
      }

      if (achieved) {
        next.status = "achieved"
        transitioned = true
        next.history = [
          ...next.history,
          {
            iteration: next.iteration,
            summary: achieved[1]?.trim() || "Objective achieved.",
            status: "achieved",
            created_at: new Date().toISOString(),
          },
        ]
      } else if (blocked) {
        next.status = "blocked"
        transitioned = true
        next.history = [
          ...next.history,
          {
            iteration: next.iteration,
            summary: blocked[1]?.trim() || "Objective blocked.",
            status: "blocked",
            created_at: new Date().toISOString(),
          },
        ]
      }

      return next
    })

    if (!updated) return

    if (achieved && transitioned) {
      const prompt = renderPrompt(achievedPrompt, updated)
      appendPrompt(output, prompt)
      triggerToastLocal(output, "Objective achieved", achieved[1]?.trim() || updated.objective, "success")
      if (sessionID) {
        inFlight = true
        try {
          await submitPrompt(client, sessionID, prompt)
        } finally {
          inFlight = false
        }
      }
      return
    }

    if (blocked && transitioned) {
      appendPrompt(output, renderPrompt(blockedPrompt, updated))
      triggerToastLocal(output, "Objective blocked", blocked[1]?.trim() || updated.objective, "warning")
    }
  }

  /** @param {unknown} _input @param {unknown} output */
  async function handleCompacting(_input, output) {
    const objective = await store.read()
    if (!objective) return
    const context = `## objective State

- Objective: ${objective.objective}
- Status: ${objective.status}
- Iteration: ${objective.iteration}
- Tokens: ${objective.tokens_used}
- Store: ${store.path}

Continue preserving this objective state after compaction.`

    if (isRecord(output) && Array.isArray(output.context)) {
      output.context.push(context)
    }
  }

  /**
   * @param {unknown} opencodeClient
   * @param {"info"|"warn"|"error"} level
   * @param {string} message
   */
  async function log(opencodeClient, level, message) {
    const app = isRecord(opencodeClient) ? opencodeClient.app : undefined
    const logger = isRecord(app) ? app.log : undefined
    if (typeof logger !== "function") return
    await logger.call(app, {
      body: {
        service: "objective",
        level,
        message,
      },
    })
  }

  return { handleEvent, handleSessionIdle, handleMessageUpdated, handleCompacting, log }
}

/** @param {unknown} client @param {string} sessionID @param {string} text */
async function submitPrompt(client, sessionID, text) {
  try {
    const session = isRecord(client) ? client.session : undefined
    if (!isRecord(session)) return

    const promptAsync = session.promptAsync
    if (typeof promptAsync === "function") {
      await promptAsync.call(session, {
        path: { id: sessionID },
        body: { agent: "objective", parts: [{ type: "text", text }] },
      })
      return
    }

    const prompt = session.prompt
    if (typeof prompt === "function") {
      await prompt.call(session, {
        path: { id: sessionID },
        body: { agent: "objective", parts: [{ type: "text", text }] },
      })
    }
  } catch (err) {
    console.error("objective: Failed to submit prompt:", err)
  }
}

/** @param {unknown} input @param {unknown} client */
async function extractResponseText(input, client) {
  const direct = extractString(input, [
    "text",
    "info.text",
    "properties.text",
    "properties.info.text",
    "event.properties.text",
    "event.properties.info.text",
  ])
  if (direct) return direct

  const sessionID = extractSessionID(input)
  const messageID = extractString(input, ["info.id", "properties.info.id", "event.properties.info.id"])
  if (!sessionID || !messageID) return ""

  const session = isRecord(client) ? client.session : undefined
  const messages = isRecord(session) ? session.messages : undefined
  if (typeof messages !== "function") return ""

  try {
    const result = await messages.call(session, { path: { id: sessionID } })
    return collectTextForMessage(result, messageID) || ""
  } catch {
    return ""
  }
}

/** @param {unknown} value @param {string} messageID */
function collectTextForMessage(value, messageID) {
  const chunks = []
  const stack = [value]
  let nodesVisited = 0
  const maxNodes = 5000
  const seen = new Set()

  while (stack.length > 0) {
    if (nodesVisited++ > maxNodes) break
    const node = stack.pop()
    if (node === null || node === undefined) continue

    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        stack.push(node[i])
      }
      continue
    }

    if (typeof node === "object") {
      if (seen.has(node)) continue
      seen.add(node)

      const id =
        typeof node.messageID === "string"
          ? node.messageID
          : typeof node.id === "string"
            ? node.id
            : undefined

      if (id === messageID && typeof node.text === "string") {
        chunks.push(node.text)
      }

      const keys = Object.keys(node)
      for (let i = keys.length - 1; i >= 0; i--) {
        const val = node[keys[i]]
        if (typeof val === "object" && val !== null) {
          stack.push(val)
        }
      }
    }
  }
  return chunks.reverse().join("\n")
}

/** @param {unknown} input */
function extractTokens(input) {
  const candidates = [
    extractNumber(input, [
      "info.tokens.total",
      "properties.info.tokens.total",
      "event.properties.info.tokens.total",
    ]),
    sumNumbers(input, [
      "info.tokens.input",
      "info.tokens.output",
      "info.tokens.reasoning",
      "info.tokens.cache.read",
      "info.tokens.cache.write",
      "properties.info.tokens.input",
      "properties.info.tokens.output",
    ]),
  ]
  return candidates.find((value) => typeof value === "number" && Number.isFinite(value))
}

/**
 * Heuristically estimates tokens in text using a crude 4 characters per token ratio.
 * Note: This is an approximation and might undercount non-Latin scripts or overcount code symbols.
 * @param {string} text
 */
function estimateTokens(text) {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  return Math.ceil(trimmed.length / 4)
}

/** @param {unknown} input @param {string[]} paths */
function extractNumber(input, paths) {
  for (const path of paths) {
    const value = get(input, path)
    if (typeof value === "number") return value
  }
  return undefined
}

/** @param {unknown} input @param {string[]} paths */
function sumNumbers(input, paths) {
  let sum = 0
  let found = false
  for (const path of paths) {
    const value = get(input, path)
    if (typeof value === "number") {
      sum += value
      found = true
    }
  }
  return found ? sum : undefined
}
