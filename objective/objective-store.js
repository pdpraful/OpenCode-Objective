import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"

export const objectiveStatuses = ["pursuing", "paused", "achieved", "iteration-limited", "blocked"]

/**
 * Allowed status transitions. `achieved` is terminal (no transitions).
 * The only way to escape a terminal state is store.create() (fresh objective).
 * @type {Record<string, string[]>}
 */
export const allowedTransitions = {
  pursuing: ["paused", "achieved", "blocked", "iteration-limited"],
  paused: ["pursuing", "achieved", "blocked"],
  blocked: ["paused"],
  "iteration-limited": ["paused"],
  achieved: [],
}

/** @typedef {"pursuing"|"paused"|"achieved"|"iteration-limited"|"blocked"} ObjectiveStatus */

/**
 * @typedef {object} ObjectiveHistoryEntry
 * @property {number} iteration
 * @property {string} summary
 * @property {string} status
 * @property {string} [created_at]
 */

/**
 * @typedef {object} Objective
 * @property {string} objective
 * @property {ObjectiveStatus} status
 * @property {string} [session_id]
 * @property {string} created_at
 * @property {string} [updated_at]
 * @property {number} tokens_used
 * @property {number} iteration
 * @property {number} max_iterations
 * @property {string} [last_message_id]
 * @property {string} [last_response_text]
 * @property {string} [last_continuation_at]
 * @property {ObjectiveHistoryEntry[]} history
 */

/**
 * @param {unknown} objective
 * @returns {Objective}
 */
export function normalizeObjective(objective) {
  if (!objective || typeof objective !== "object") throw new Error("Invalid objective")
  const g = /** @type {Record<string, unknown>} */ (objective)
  const objectiveText = typeof g.objective === "string" ? g.objective.trim() : ""
  if (!objectiveText) throw new Error("Objective is required")
  const status = objectiveStatuses.includes(/** @type {ObjectiveStatus} */ (g.status))
    ? /** @type {ObjectiveStatus} */ (g.status)
    : "paused"
  return {
    objective: objectiveText,
    status,
    session_id: typeof g.session_id === "string" ? g.session_id : undefined,
    created_at: typeof g.created_at === "string" ? g.created_at : new Date().toISOString(),
    updated_at: typeof g.updated_at === "string" ? g.updated_at : undefined,
    tokens_used: nonNegativeInt(g.tokens_used, 0),
    iteration: nonNegativeInt(g.iteration, 0),
    max_iterations: positiveInt(g.max_iterations, 100),
    last_message_id: typeof g.last_message_id === "string" ? g.last_message_id : undefined,
    last_response_text: typeof g.last_response_text === "string" ? g.last_response_text : undefined,
    last_continuation_at: typeof g.last_continuation_at === "string" ? g.last_continuation_at : undefined,
    history: Array.isArray(g.history)
      ? g.history.map((entry) => ({
          iteration: nonNegativeInt(entry?.iteration, 0),
          summary: typeof entry?.summary === "string" ? entry.summary : "",
          status: typeof entry?.status === "string" ? entry.status : "",
          created_at: typeof entry?.created_at === "string" ? entry.created_at : undefined,
        }))
      : [],
  }
}

async function acquireLock(lockPath, retries = 20, delay = 50) {
  for (let i = 0; i < retries; i++) {
    try {
      await writeFile(lockPath, String(process.pid), { flag: "wx", encoding: "utf8" })
      return true
    } catch (err) {
      if (err.code !== "EEXIST") throw err
      
      // Attempt stale lock recovery
      try {
        const existingPidStr = await readFile(lockPath, "utf8")
        const pid = parseInt(existingPidStr.trim(), 10)
        if (Number.isInteger(pid)) {
          try {
            process.kill(pid, 0)
          } catch (killErr) {
            if (killErr.code === "ESRCH") {
              console.warn(`objective-store: removing stale lock file from dead PID ${pid}`)
              await rm(lockPath, { force: true })
              continue // retry immediate write
            }
          }
        }
      } catch (readErr) {
        // file could have been deleted, or permissions error; fallback to delay
      }

      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
  throw new Error(`Timeout acquiring lock on objective store: ${lockPath}`)
}

async function releaseLock(lockPath) {
  try {
    await rm(lockPath, { force: true })
  } catch {}
}

/**
 * @param {string} root
 */
export function createObjectiveStore(root) {
  const opencodeDir = path.join(root, ".opencode")
  const filePath = path.join(opencodeDir, "objective.json")
  const lockPath = `${filePath}.lock`

  let queue = Promise.resolve()
  /**
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  function enqueue(fn) {
    return new Promise((resolve, reject) => {
      queue = queue.then(async () => {
        let lockAcquired = false
        try {
          await mkdir(opencodeDir, { recursive: true })
          await acquireLock(lockPath)
          lockAcquired = true
          const result = await fn()
          resolve(result)
        } catch (err) {
          reject(err)
        } finally {
          if (lockAcquired) {
            await releaseLock(lockPath)
          }
        }
      })
    })
  }

  /** @returns {Promise<Objective|null>} */
  async function readDirect() {
    try {
      const raw = await readFile(filePath, "utf8")
      return normalizeObjective(JSON.parse(raw))
    } catch (error) {
      if (isNotFound(error)) return null
      // Log error, rename corrupted file with unique timestamp, and return null to recover
      console.error("objective: State file corrupted, attempting to recover.", error)
      try {
        const corruptedPath = `${filePath}.corrupted.${Date.now()}`
        await rename(filePath, corruptedPath)
      } catch (backupError) {
        console.error("objective: Failed to backup corrupted file:", backupError)
      }
      return null
    }
  }

  /** @param {Objective} objective */
  async function writeDirect(objective) {
    const parsed = normalizeObjective({
      ...objective,
      updated_at: new Date().toISOString(),
    })
    await mkdir(opencodeDir, { recursive: true })
    const tmpPath = `${filePath}.tmp`
    await writeFile(tmpPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8")
    await rename(tmpPath, filePath)
    return parsed
  }

  /** @returns {Promise<Objective|null>} */
  function read() {
    return enqueue(readDirect)
  }

  /** @param {Objective} objective */
  function write(objective) {
    return enqueue(() => writeDirect(objective))
  }

  /**
   * @param {{ objective: string, maxIterations?: number, sessionID?: string }} input
   */
  function create(input) {
    return enqueue(() => {
      const now = new Date().toISOString()
      return writeDirect({
        objective: input.objective.trim(),
        status: "pursuing",
        session_id: input.sessionID,
        created_at: now,
        updated_at: now,
        tokens_used: 0,
        iteration: 0,
        max_iterations: input.maxIterations ?? 100,
        history: [],
      })
    })
  }

  /**
   * @param {(objective: Objective) => Objective | Promise<Objective>} mutator
   */
  function update(mutator) {
    return enqueue(async () => {
      const current = await readDirect()
      if (!current) return null
      const next = await mutator(current)
      if (!next) return null
      return writeDirect(next)
    })
  }

  /**
   * @param {ObjectiveStatus} status
   * @param {string} [summary]
   */
  function setStatus(status, summary) {
    return enqueue(async () => {
      const current = await readDirect()
      if (!current) return null
      // Enforce state machine: if the transition is not allowed, no-op (return unchanged).
      if (current.status !== status) {
        const allowed = allowedTransitions[current.status] ?? []
        if (!allowed.includes(status)) return current
      }
      return writeDirect({
        ...current,
        status,
        history: summary
          ? [
              ...current.history,
              {
                iteration: current.iteration,
                summary,
                status,
                created_at: new Date().toISOString(),
              },
            ]
          : current.history,
      })
    })
  }

  function clear() {
    return enqueue(async () => {
      await rm(filePath, { force: true })
    })
  }

  return { path: filePath, read, write, create, update, setStatus, clear }
}

/** @param {unknown} error */
function isNotFound(error) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"
}

/** @param {unknown} value @param {number} fallback */
function positiveInt(value, fallback) {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : fallback
}

/** @param {unknown} value @param {number} fallback */
function nonNegativeInt(value, fallback) {
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 ? n : fallback
}
