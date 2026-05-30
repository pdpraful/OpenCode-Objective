/**
 * Deep property accessor.
 * @param {unknown} value
 * @param {string} path
 * @returns {unknown}
 */
export function get(value, path) {
  return path.split(".").reduce((current, key) => {
    if (!isRecord(current)) return undefined
    return current[key]
  }, value)
}

/**
 * Type guard for plain objects (excluding arrays and null).
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Appends prompt/text/parts to command or loop output.
 * @param {unknown} output
 * @param {string} text
 */
export function appendPrompt(output, text) {
  if (!isRecord(output)) return
  output.text = text
  output.prompt = text
  output.parts = [{ type: "text", text }]
}

/**
 * Sets toast attributes on the output object.
 * @param {unknown} output
 * @param {string} title
 * @param {string} message
 * @param {"info"|"success"|"warning"|"error"} variant
 */
export function setToast(output, title, message, variant) {
  if (!isRecord(output)) return
  output.toast = { title, message, variant, duration: 5_000 }
  output.title = title
  output.message = message
  output.variant = variant
}

/**
 * Marks a command output as handled to prevent fallback processing.
 * @param {unknown} output
 */
export function markHandled(output) {
  if (!isRecord(output)) return
  output.preventDefault = true
  output.handled = true
  output.cancel = true
}

/**
 * Triggers a toast notification both on output object and via OpenCode Client TUI if available.
 * @param {unknown} client
 * @param {unknown} output
 * @param {string} title
 * @param {string} message
 * @param {"info"|"success"|"warning"|"error"} variant
 */
export function triggerToast(client, output, title, message, variant) {
  setToast(output, title, message, variant)
  if (client && typeof client === "object" && "tui" in client) {
    const tui = /** @type {any} */ (client).tui
    if (tui && typeof tui === "object" && "showToast" in tui && typeof tui.showToast === "function") {
      tui.showToast({ message: `${title}: ${message}` }).catch(() => {})
    }
  }
}

/** @type {string[]} Default whitelisted command prefixes for safe execution. */
const DEFAULT_WHITELIST = [
  "git status",
  "git diff",
  "git show",
  "git log",
  "git rev-parse",
  "git cat-file",
  "npm",
  "grep",
  "ls",
  "find",
  "pwd"
]

/** @type {string[]|null} Custom whitelist override, set via setWhitelist(). */
let customWhitelist = null

/**
 * Sets a custom whitelist of command prefixes, overriding DEFAULT_WHITELIST.
 * Pass null or undefined to reset to the default whitelist.
 * @param {string[]|null|undefined} prefixes
 */
export function setWhitelist(prefixes) {
  if (prefixes == null) {
    customWhitelist = null
    return
  }
  if (!Array.isArray(prefixes) || !prefixes.every(p => typeof p === "string")) {
    throw new TypeError("setWhitelist expects an array of strings or null")
  }
  customWhitelist = prefixes
}

/**
 * Checks if a bash command is in our whitelisted safe list.
 * Prevents shell command chaining and injection.
 * @param {string} cmd
 * @returns {boolean}
 */
export function isCommandWhitelisted(cmd) {
  if (!cmd || typeof cmd !== "string") return false
  const trimmed = cmd.trim()

  // Prevent shell command chaining and substitution/expansion syntax
  // Rejects operators: ;, &, |, `, $, (, ), \n, \r
  if (/[\&\;\|`\$\(\)\n\r]/g.test(trimmed)) {
    return false
  }

  const prefixes = customWhitelist || DEFAULT_WHITELIST
  for (const prefix of prefixes) {
    if (trimmed === prefix || trimmed.startsWith(prefix + " ") || trimmed.startsWith(prefix + "\t")) {
      return true
    }
  }
  return false
}

/**
 * Extracts sessionID from event/command input payloads.
 * @param {unknown} input
 * @returns {string|undefined}
 */
export function extractSessionID(input) {
  return extractString(input, [
    "sessionID",
    "properties.sessionID",
    "event.properties.sessionID",
    "payload.properties.sessionID",
  ])
}

/**
 * Extracts a string value from input object using candidate paths.
 * @param {unknown} input
 * @param {string[]} paths
 * @returns {string|undefined}
 */
export function extractString(input, paths) {
  for (const path of paths) {
    const value = get(input, path)
    if (typeof value === "string") return value
  }
  return undefined
}


