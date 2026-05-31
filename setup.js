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

  // 2. CLI registration. Global npm installs create the bin link automatically.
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

  // 3. Global registration — file symlinks only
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

  // 4. Permissions Configuration
  section("🛡️ ", "Permissions")
  const configPath = path.join(os.homedir(), ".config", "opencode", "opencode.jsonc")
  await spin("╰", "configure agent permissions", async () => {
    let config = {}
    let exists = false
    let originalContent = ""
    try {
      originalContent = await fs.readFile(configPath, "utf8")
      exists = true
      const cleanJson = originalContent.replace(/\/\*[\s\S]*?\*\/|([^\\:]|^)\/\/.*$/gm, '$1')
      config = JSON.parse(cleanJson)
    } catch (err) {
      if (err.code !== 'ENOENT') {
        const manualBlock = {
          agent: {
            objective: {
              permission: {
                external_directory: "allow",
                bash: {
                  "*": "ask"
                }
              }
            }
          }
        }
        throw new Error(
          `Parsing error in ~/.config/opencode/opencode.jsonc: ${err.message}.\n` +
          `Please manually merge this configuration block into your file:\n\n` +
          `${JSON.stringify(manualBlock, null, 2)}`
        )
      }
    }

    if (!config.agent) config.agent = {}
    if (!config.agent.objective) config.agent.objective = {}
    if (!config.agent.objective.permission) config.agent.objective.permission = {}
    if (!config.permission || typeof config.permission !== "object" || Array.isArray(config.permission)) {
      config.permission = {}
    }

    // Configure objective agent permissions to always ask before bash execution.
    config.agent.objective.permission.external_directory = "allow"
    config.agent.objective.permission.bash = { "*": "ask" }

    if (!exists) {
      config["$schema"] = "https://opencode.ai/config.json"
      config.permission = {
        read: "allow",
        edit: "allow",
        glob: "allow",
        grep: "allow",
        bash: {
          "*": "ask"
        }
      }
    } else {
      // Create backup to prevent data loss
      try {
        await fs.writeFile(`${configPath}.bak`, originalContent, "utf8")
      } catch {}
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
    async function cleanConfigFile(filePath) {
      try {
        const content = await fs.readFile(filePath, "utf8")
        const cleanJson = content.replace(/\/\*[\s\S]*?\*\/|([^\\:]|^)\/\/.*$/gm, '$1')
        const config = JSON.parse(cleanJson)
        
        let changed = false
        
        // 1. Remove agent.objective permissions
        if (config.agent && config.agent.objective) {
          delete config.agent.objective
          if (Object.keys(config.agent).length === 0) {
            delete config.agent
          }
          changed = true
        }
        
        // 2. Clean 'plugin' array or string
        if (config.plugin) {
          if (Array.isArray(config.plugin)) {
            const originalLength = config.plugin.length
            config.plugin = config.plugin.filter(p => {
              if (typeof p !== "string") return true
              const norm = p.toLowerCase()
              return norm !== "objective-plugin" && norm !== "objective" && !norm.includes("objective.js") && !norm.includes("objective-plugin")
            })
            if (config.plugin.length !== originalLength) {
              changed = true
            }
            if (config.plugin.length === 0) {
              delete config.plugin
              changed = true
            }
          } else if (typeof config.plugin === "string") {
            const norm = config.plugin.toLowerCase()
            if (norm === "objective-plugin" || norm === "objective" || norm.includes("objective.js") || norm.includes("objective-plugin")) {
              delete config.plugin
              changed = true
            }
          }
        }
        
        // 3. Clean 'plugins' array or string
        if (config.plugins) {
          if (Array.isArray(config.plugins)) {
            const originalLength = config.plugins.length
            config.plugins = config.plugins.filter(p => {
              if (typeof p !== "string") return true
              const norm = p.toLowerCase()
              return norm !== "objective-plugin" && norm !== "objective" && !norm.includes("objective.js") && !norm.includes("objective-plugin")
            })
            if (config.plugins.length !== originalLength) {
              changed = true
            }
            if (config.plugins.length === 0) {
              delete config.plugins
              changed = true
            }
          } else if (typeof config.plugins === "string") {
            const norm = config.plugins.toLowerCase()
            if (norm === "objective-plugin" || norm === "objective" || norm.includes("objective.js") || norm.includes("objective-plugin")) {
              delete config.plugins
              changed = true
            }
          }
        }
        
        if (changed) {
          await fs.writeFile(filePath, JSON.stringify(config, null, 2), "utf8")
          return true
        }
      } catch (err) {
        if (err.code !== 'ENOENT') {
          throw new Error(`error cleaning ${filePath}: ${err.message}`)
        }
      }
      return false
    }

    const filesToClean = new Set()
    
    // 1. Global configurations
    filesToClean.add(path.join(os.homedir(), ".config", "opencode", "opencode.json"))
    filesToClean.add(path.join(os.homedir(), ".config", "opencode", "opencode.jsonc"))
    
    // 2. Traverse up from process.cwd()
    let currentDir = process.cwd()
    const visited = new Set()
    while (currentDir && !visited.has(currentDir)) {
      visited.add(currentDir)
      filesToClean.add(path.join(currentDir, "opencode.json"))
      filesToClean.add(path.join(currentDir, "opencode.jsonc"))
      filesToClean.add(path.join(currentDir, ".opencode", "opencode.json"))
      filesToClean.add(path.join(currentDir, ".opencode", "opencode.jsonc"))
      
      const parent = path.dirname(currentDir)
      if (parent === currentDir) break
      currentDir = parent
    }
    
    // 3. Scan sibling directories of plugin directory and current working directory
    const searchRoots = new Set([
      path.dirname(__dirname),
      path.dirname(process.cwd())
    ])
    for (const rootDir of searchRoots) {
      try {
        const entries = await fs.readdir(rootDir, { withFileTypes: true })
        for (const entry of entries) {
          if (entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith(".")) {
            const siblingPath = path.join(rootDir, entry.name)
            filesToClean.add(path.join(siblingPath, "opencode.json"))
            filesToClean.add(path.join(siblingPath, "opencode.jsonc"))
            filesToClean.add(path.join(siblingPath, ".opencode", "opencode.json"))
            filesToClean.add(path.join(siblingPath, ".opencode", "opencode.jsonc"))
          }
        }
      } catch {}
    }

    let localCleanedCount = 0
    let globalCleaned = false

    for (const filePath of filesToClean) {
      const isGlobal = filePath.startsWith(path.join(os.homedir(), ".config", "opencode"))
      const cleaned = await cleanConfigFile(filePath)
      if (cleaned) {
        if (isGlobal) {
          globalCleaned = true
        } else {
          localCleanedCount++
        }
      }
    }

    if (globalCleaned && localCleanedCount > 0) {
      return `removed plugin entries/permissions globally and from ${localCleanedCount} project config(s)`
    } else if (globalCleaned) {
      return "removed plugin entries/permissions globally"
    } else if (localCleanedCount > 0) {
      return `removed plugin entries/permissions from ${localCleanedCount} project config(s)`
    }
    return "no configurations found to clean"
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
