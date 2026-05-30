#!/usr/bin/env node
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { fileURLToPath } from "node:url"
import { execFile } from "node:child_process"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const isUninstall = process.argv.includes("uninstall") || process.argv.includes("--uninstall")

if (process.env.OBJECTIVE_SETUP_IN_PROGRESS === "true") {
  process.exit(0)
}

// ─── ANSI ─────────────────────────────────────────────────────────────────────
const c = {
  reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m",
  green: "\x1b[32m", yellow: "\x1b[33m", red: "\x1b[31m", cyan: "\x1b[36m",
}
const green  = (s) => `${c.green}${s}${c.reset}`
const yellow = (s) => `${c.yellow}${s}${c.reset}`
const red    = (s) => `${c.red}${s}${c.reset}`
const cyan   = (s) => `${c.cyan}${s}${c.reset}`
const dim    = (s) => `${c.dim}${s}${c.reset}`
const bold   = (s) => `${c.bold}${s}${c.reset}`
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "")
const pad = (text, width) => text + " ".repeat(Math.max(0, width - stripAnsi(text).length))
const isTruthy = (value) => ["1", "true", "yes"].includes(String(value ?? "").toLowerCase())
const isNpmGlobalInstall = () =>
  isTruthy(process.env.npm_config_global) || process.env.npm_config_location === "global"
const isNodeModulesInstall = () =>
  path.basename(__dirname) === "objective-plugin" && path.basename(path.dirname(__dirname)) === "node_modules"

const FRAMES  = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
const CHECK   = green("✓")
const WARN    = yellow("⚠")
const FAIL    = red("✗")
const W       = 56

// ─── UI primitives ────────────────────────────────────────────────────────────
const hideCursor = () => process.stdout.write("\x1b[?25l")
const showCursor = () => process.stdout.write("\x1b[?25h")
const clearLine  = () => process.stdout.write("\r\x1b[K")

function section(emoji, name) {
  console.log(`  ${emoji}  ${cyan(bold(name))}`)
}

/**
 * Run `fn`, showing a spinner on the current line until it resolves.
 * fn() may return a note string. Throws on failure.
 * @param {"├"|"╰"} conn  tree connector
 * @param {string} label  step label
 * @param {() => Promise<string|undefined>} fn
 * @param {{ warn?: boolean, fatal?: boolean }} opts
 */
async function spin(conn, label, fn, { warn = false, fatal = false } = {}) {
  let frame = 0
  const prefix = () => `  ${dim(conn)} ${label}`
  process.stdout.write(`${prefix()}  ${cyan(FRAMES[0])}`)
  const iv = setInterval(() => {
    frame = (frame + 1) % FRAMES.length
    process.stdout.write(`\r${prefix()}  ${cyan(FRAMES[frame])}`)
  }, 80)

  const finish = (icon, note) => {
    clearInterval(iv)
    clearLine()
    const noteStr = note ? dim(`  ${note}`) : ""
    process.stdout.write(`${pad(`${prefix()}${noteStr}`, W + 8)}  ${icon}\n`)
  }

  try {
    const note = await fn()
    finish(CHECK, note ?? "")
  } catch (err) {
    if (warn) {
      finish(WARN, err.message)
      return
    }
    finish(FAIL, err.message)
    if (fatal) {
      footer(false)
      showCursor()
      process.exit(1)
    }
    throw err
  }
}

function header() {
  const title  = bold("Objective Plugin")
  const action = dim(isUninstall ? "uninstall" : "install")
  const line   = "─".repeat(W)
  console.log()
  console.log(`  ╭${line}╮`)
  console.log(`  │  ${pad(`🎯  ${title}  ${action}`, W - 1)}│`)
  console.log(`  ╰${line}╯`)
  console.log()
}

function footer(ok) {
  const line = "─".repeat(W)
  console.log()
  if (ok) {
    if (isUninstall) {
      console.log(`  ╭${line}╮`)
      console.log(`  │  ${pad(`🗑️   ${green(bold("Uninstall complete"))}`, W + 8)}│`)
      console.log(`  │  ${pad(`     ${dim("↻  Restart OpenCode to apply changes")}`, W + 4)}│`)
      console.log(`  ╰${line}╯`)
    } else {
      console.log(`  ╭${line}╮`)
      console.log(`  │  ${pad(`🎉  ${green(bold("Install complete"))}`, W + 8)}│`)
      console.log(`  │  ${pad(`     ${dim("↻  Restart OpenCode to apply changes")}`, W + 4)}│`)
      console.log(`  │  ${pad(`     ${dim("⚡  npm test  — run the test suite")}`, W + 4)}│`)
      console.log(`  ╰${line}╯`)
    }
  } else {
    const msg = isUninstall ? "Uninstall failed" : "Install failed"
    console.log(`  ╭${line}╮`)
    console.log(`  │  ${pad(`💥  ${red(bold(msg))}`, W + 8)}│`)
    console.log(`  ╰${line}╯`)
  }
  console.log()
}

/**
 * Create an idempotent file symlink at `linkPath` pointing to `target`.
 * Removes any existing path first (force), then symlinks as "file".
 * @param {string} target   absolute path to link to
 * @param {string} linkPath absolute path of the symlink to create
 * @param {string} note     short display path for the spinner
 * @returns {Promise<string>}
 */
async function createFileSymlink(target, linkPath, note) {
  await fs.mkdir(path.dirname(linkPath), { recursive: true })
  try { await fs.rm(linkPath, { recursive: true, force: true }) } catch {}
  await fs.symlink(target, linkPath, "file")
  return note
}

// ─── Setup logic ──────────────────────────────────────────────────────────────
async function runSetup() {
  hideCursor()
  header()

  // 1. Node.js version
  section("🔍", "Environment")
  await spin("╰", "Node.js", async () => {
    const ver = process.versions.node
    const major = parseInt(ver.split(".")[0], 10)
    if (major < 18) throw new Error(`v${ver} — requires ≥ 18`)
    return `v${ver}`
  }, { fatal: true })
  console.log()

  // 2. Mock SDK
  section("📦", "Mock SDK")
  await spin("╰", "@opencode-ai/plugin", async () => {
    const dir = path.join(__dirname, "node_modules", "@opencode-ai", "plugin")
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, "tool.js"), `export function tool(config) {
  return config;
}

const schemaItem = () => {
  const self = { int: () => self, positive: () => self, optional: () => self, describe: () => self };
  return self;
};

tool.schema = {
  string: () => schemaItem(),
  number: () => schemaItem(),
  enum: () => schemaItem(),
};
`, "utf8")
    await fs.writeFile(path.join(dir, "package.json"), JSON.stringify({
      name: "@opencode-ai/plugin", version: "1.0.0", type: "module",
      exports: { "./tool": "./tool.js" },
    }, null, 2) + "\n", "utf8")
  }, { fatal: true })
  console.log()

  // 3. CLI registration. Global npm installs create the bin link automatically.
  section("🔌", "CLI")
  const skipLink = isNpmGlobalInstall() || isNodeModulesInstall()
  await spin("╰", skipLink ? "npm bin" : "npm link", async () => {
    if (skipLink) {
      return "objective-plugin command provided by npm"
    }
    const linkEnv = { ...process.env, OBJECTIVE_SETUP_IN_PROGRESS: "true" }
    delete linkEnv.npm_config_global
    delete linkEnv.NPM_CONFIG_GLOBAL
    delete linkEnv.npm_config_location
    delete linkEnv.NPM_CONFIG_LOCATION
    await execFileAsync("npm", ["link"], {
      cwd: __dirname,
      env: linkEnv
    })
    return "objective-plugin command registered"
  }, { fatal: true })
  console.log()

  // 4 & 5. Global registration — file symlinks only
  section("🔗", "Registration")
  const pluginLinkPath  = path.join(os.homedir(), ".config", "opencode", "plugin", "objective.js")
  const commandLinkPath = path.join(os.homedir(), ".config", "opencode", "command", "objective.md")

  await spin("├", "objective.js plugin", async () =>
    createFileSymlink(path.join(__dirname, "objective.js"), pluginLinkPath, "~/.config/opencode/plugin/objective.js")
  , { fatal: true })

  await spin("╰", "objective.md command", async () =>
    createFileSymlink(path.join(__dirname, "objective.md"), commandLinkPath, "~/.config/opencode/command/objective.md")
  , { fatal: true })
  console.log()

  // 5. Permissions Configuration
  section("🛡️ ", "Permissions")
  const configPath = path.join(os.homedir(), ".config", "opencode", "opencode.jsonc")
  await spin("╰", "configure agent permissions", async () => {
    let config = {}
    let exists = false
    try {
      const content = await fs.readFile(configPath, "utf8")
      exists = true
      const cleanJson = content.replace(/\/\*[\s\S]*?\*\/|([^\\:]|^)\/\/.*$/gm, '$1')
      config = JSON.parse(cleanJson)
    } catch (err) {
      if (err.code !== 'ENOENT') {
        throw new Error(`parsing error: ${err.message}`)
      }
    }

    if (!config.agent) config.agent = {}
    if (!config.agent.objective) config.agent.objective = {}
    if (!config.agent.objective.permission) config.agent.objective.permission = {}
    if (!config.agent.objective.permission.bash) config.agent.objective.permission.bash = {}
    if (!config.permission || typeof config.permission !== "object" || Array.isArray(config.permission)) {
      config.permission = {}
    }

    config.agent.objective.permission.external_directory = "allow"
    config.permission.external_directory = "allow"

    const bashPerms = config.agent.objective.permission.bash
    bashPerms["*"] = "ask"
    bashPerms["git status*"] = "allow"
    bashPerms["git diff*"] = "allow"
    bashPerms["git show*"] = "allow"
    bashPerms["git log*"] = "allow"
    bashPerms["git rev-parse*"] = "allow"
    bashPerms["git cat-file*"] = "allow"
    bashPerms["npm*"] = "allow"
    bashPerms["grep*"] = "allow"
    bashPerms["ls*"] = "allow"
    bashPerms["find*"] = "allow"
    bashPerms["pwd*"] = "allow"

    if (!exists) {
      config["$schema"] = "https://opencode.ai/config.json"
      config.permission = {
        read: "allow",
        edit: "allow",
        glob: "allow",
        grep: "allow",
        external_directory: "allow",
        bash: {
          "*": "ask"
        }
      }
    }

    await fs.mkdir(path.dirname(configPath), { recursive: true })
    await fs.writeFile(configPath, JSON.stringify(config, null, 2), "utf8")
    return exists ? "merged into opencode.jsonc" : "created opencode.jsonc"
  }, { warn: true })
  console.log()

  // 6. Verification
  section("🧪", "Verification")
  await spin("╰", "module integrity", async () => {
    const { createObjectiveStore } = await import("./objective/objective-store.js")
    const store  = createObjectiveStore(__dirname)
    const active = await store.read()
    if (!active) return "no active objective"
    const preview = active.objective.slice(0, 32) + (active.objective.length > 32 ? "…" : "")
    return `${active.status}  "${preview}"`
  }, { fatal: true })

  footer(true)
  showCursor()
}

// ─── Uninstall logic ──────────────────────────────────────────────────────────
async function runUninstall() {
  hideCursor()
  header()

  const pluginLinkPath  = path.join(os.homedir(), ".config", "opencode", "plugin", "objective.js")
  const commandLinkPath = path.join(os.homedir(), ".config", "opencode", "command", "objective.md")
  const configPath      = path.join(os.homedir(), ".config", "opencode", "opencode.jsonc")

  section("🗑️ ", "Removing symlinks & permissions")

  await spin("├", "objective.js plugin", async () => {
    const exists = await fs.lstat(pluginLinkPath).then(() => true).catch(() => false)
    if (!exists) return "already removed"
    await fs.rm(pluginLinkPath, { force: true })
    return "~/.config/opencode/plugin/objective.js"
  }, { fatal: true })

  await spin("├", "objective.md command", async () => {
    const exists = await fs.lstat(commandLinkPath).then(() => true).catch(() => false)
    if (!exists) return "already removed"
    await fs.rm(commandLinkPath, { force: true })
    return "~/.config/opencode/command/objective.md"
  }, { fatal: true })

  await spin("├", "npm unlink", async () => {
    try {
      await execFileAsync("npm", ["unlink", "-g", "objective-plugin"], { cwd: __dirname })
      return "objective-plugin command removed"
    } catch {
      return "already unlinked"
    }
  })

  await spin("╰", "clean agent permissions", async () => {
    try {
      const content = await fs.readFile(configPath, "utf8")
      const cleanJson = content.replace(/\/\*[\s\S]*?\*\/|([^\\:]|^)\/\/.*$/gm, '$1')
      const config = JSON.parse(cleanJson)
      if (config.agent && config.agent.objective) {
        delete config.agent.objective
        if (Object.keys(config.agent).length === 0) {
          delete config.agent
        }
        await fs.writeFile(configPath, JSON.stringify(config, null, 2), "utf8")
        return "removed objective agent permissions"
      }
      return "no permissions to remove"
    } catch (err) {
      if (err.code === 'ENOENT') return "opencode.jsonc not found"
      throw new Error(`update error: ${err.message}`)
    }
  }, { warn: true })

  footer(true)
  showCursor()
}

// ─── Entry point ──────────────────────────────────────────────────────────────
const run = isUninstall ? runUninstall : runSetup
run().catch((err) => {
  showCursor()
  console.error(red(`\n  Fatal: ${err.message}\n`))
  process.exit(1)
})
