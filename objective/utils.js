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
