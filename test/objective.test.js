import { describe, it, beforeEach, afterEach } from "node:test"
import assert from "node:assert"
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"

import { createObjectiveStore } from "../objective/objective-store.js"
import { createObjectiveCommandHandler, parseObjectiveCommand } from "../objective/command.js"
import { createObjectiveLoopHandler } from "../objective/loop.js"
import { createObjectiveTools } from "../objective/tools.js"
import { ObjectivePlugin } from "../objective/index.js"

describe("Objective Plugin Test Suite", () => {
  let tempDir
  let store

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "objective-test-"))
    store = createObjectiveStore(tempDir)
  })

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  describe("ObjectiveStore", () => {
    it("should create, read, update, setStatus, and clear an objective", async () => {
      // 1. Read when no objective exists
      const initial = await store.read()
      assert.strictEqual(initial, null)

      // 2. Create an objective
      const created = await store.create({
        objective: "Test objective task",
        maxIterations: 50,
      })
      assert.strictEqual(created.objective, "Test objective task")
      assert.strictEqual(created.status, "pursuing")
      assert.strictEqual(created.max_iterations, 50)
      assert.strictEqual(created.tokens_used, 0)
      assert.strictEqual(created.iteration, 0)

      // 3. Read again
      const readObj = await store.read()
      assert.ok(readObj)
      assert.strictEqual(readObj.objective, "Test objective task")

      // 4. Update objective
      const updated = await store.update((curr) => ({
        ...curr,
        tokens_used: 1500,
      }))
      assert.ok(updated)
      assert.strictEqual(updated.tokens_used, 1500)

      // 5. Set Status
      const statusUpdated = await store.setStatus("achieved", "Completed successfully")
      assert.ok(statusUpdated)
      assert.strictEqual(statusUpdated.status, "achieved")
      assert.strictEqual(statusUpdated.history.length, 1)
      assert.strictEqual(statusUpdated.history[0].summary, "Completed successfully")
      assert.strictEqual(statusUpdated.history[0].status, "achieved")

      // 6. Clear
      await store.clear()
      const cleared = await store.read()
      assert.strictEqual(cleared, null)
    })

    it("should handle corrupted state files and recover", async () => {
      // Create .opencode folder and write corrupt JSON
      const opencodeDir = path.join(tempDir, ".opencode")
      await fs.mkdir(opencodeDir, { recursive: true })
      await fs.writeFile(path.join(opencodeDir, "objective.json"), "{ invalid: json... }", "utf8")

      const obj = await store.read()
      assert.strictEqual(obj, null)

      // Check that a backup file was created
      const files = await fs.readdir(opencodeDir)
      assert.ok(files.some((f) => f.startsWith("objective.json.corrupted.")))
    })

    it("should serialize concurrent operations through queue", async () => {
      await store.create({ objective: "Concurrent Test" })

      // Fire off multiple updates concurrently
      const promises = Array.from({ length: 10 }).map((_, index) => {
        return store.update((curr) => ({
          ...curr,
          tokens_used: curr.tokens_used + 10,
          iteration: index, // this tests order of updates execution
        }))
      })

      await Promise.all(promises)

      const final = await store.read()
      assert.ok(final)
      assert.strictEqual(final.tokens_used, 100)
    })
  })

  describe("CommandHandler", () => {
    it("should correctly parse objective commands", () => {
      assert.deepStrictEqual(parseObjectiveCommand("/objective"), { type: "status" })
      assert.deepStrictEqual(parseObjectiveCommand("/objective status"), { type: "status" })
      assert.deepStrictEqual(parseObjectiveCommand("/objective pause"), { type: "pause" })
      assert.deepStrictEqual(parseObjectiveCommand("/objective resume"), { type: "resume" })
      assert.deepStrictEqual(parseObjectiveCommand("/objective refresh"), { type: "refresh" })
      assert.deepStrictEqual(parseObjectiveCommand("/objective clear"), { type: "clear" })
      assert.deepStrictEqual(parseObjectiveCommand("/objective help"), { type: "help" })
      assert.deepStrictEqual(parseObjectiveCommand("/objective something"), {
        type: "set",
        objective: "something",
        maxIterations: undefined,
      })
      assert.deepStrictEqual(parseObjectiveCommand("objective something"), {
        type: "set",
        objective: "something",
        maxIterations: undefined,
      })
      assert.deepStrictEqual(parseObjectiveCommand("/objective something --max-iterations 25"), {
        type: "set",
        objective: "something",
        maxIterations: 25,
      })
      assert.deepStrictEqual(parseObjectiveCommand("/othercmd"), { type: "ignore" })
    })

    it("should execute set, status, pause, resume, refresh, clear, help commands", async () => {
      const handler = createObjectiveCommandHandler(store)

      // Set command
      const outputSet = {}
      await handler.handle({ command: "/objective Build tests" }, outputSet)
      assert.strictEqual(outputSet.preventDefault, true)
      assert.strictEqual(outputSet.handled, true)
      assert.strictEqual(outputSet.toast.variant, "success")
      assert.match(outputSet.toast.message, /Build tests/)

      // Help command
      const outputHelp = {}
      await handler.handle({ command: "/objective help" }, outputHelp)
      assert.strictEqual(outputHelp.toast.variant, "info")
      assert.match(outputHelp.prompt, /Objective Plugin Help/)

      // Status command
      const outputStatus = {}
      await handler.handle({ command: "/objective status" }, outputStatus)
      assert.strictEqual(outputStatus.toast.variant, "info")
      assert.match(outputStatus.toast.message, /Build tests/)

      // Pause command
      const outputPause = {}
      await handler.handle({ command: "/objective pause" }, outputPause)
      assert.strictEqual(outputPause.toast.variant, "warning")
      assert.match(outputPause.toast.message, /Build tests/)

      // Resume command
      const outputResume = {}
      await handler.handle({ command: "/objective resume" }, outputResume)
      assert.strictEqual(outputResume.toast.variant, "success")
      assert.match(outputResume.toast.message, /Build tests/)

      // Refresh command
      const outputRefresh = {}
      await handler.handle({ command: "/objective refresh" }, outputRefresh)
      assert.strictEqual(outputRefresh.toast.variant, "success")
      assert.match(outputRefresh.toast.message, /Resumed and reset metrics/)

      // Clear command
      const outputClear = {}
      await handler.handle({ command: "/objective clear" }, outputClear)
      assert.strictEqual(outputClear.toast.variant, "info")
      assert.match(outputClear.toast.message, /removed/)

      const current = await store.read()
      assert.strictEqual(current, null)
    })

    it("should parse OpenCode command hook payloads with separate command and arguments", async () => {
      const handler = createObjectiveCommandHandler(store)
      const output = {}

      await handler.handle({
        command: "objective",
        arguments: "Smoke test objective --max-iterations 2",
        sessionID: "sess-command-hook",
      }, output)

      const objective = await store.read()
      assert.ok(objective)
      assert.strictEqual(objective.objective, "Smoke test objective")
      assert.strictEqual(objective.max_iterations, 2)
      assert.strictEqual(objective.session_id, "sess-command-hook")
      assert.match(output.prompt, /Smoke test objective/)
    })
  })

  describe("LoopHandler", () => {
    it("should handle session idle and continuation prompts", async () => {
      await store.create({ objective: "Idle run", maxIterations: 5 })

      let submittedPromptText = ""
      let submittedAgent = ""
      const mockClient = {
        session: {
          promptAsync: async (args) => {
            submittedAgent = args.body.agent
            submittedPromptText = args.body.parts[0].text
          },
        },
      }

      const loop = createObjectiveLoopHandler(store, mockClient)
      const output = {}

      await loop.handleSessionIdle({ sessionID: "session-123" }, output)

      assert.strictEqual(output.toast.title, "Objective continuing")
      assert.strictEqual(submittedAgent, "objective")
      assert.match(submittedPromptText, /Active Objective:/)
      assert.match(submittedPromptText, /Idle run/)

      // Verify iteration incremented
      const obj = await store.read()
      assert.strictEqual(obj.iteration, 1)
    })

    it("should halt loop if max iterations exceeded", async () => {
      await store.create({ objective: "Iteration check", maxIterations: 5 })

      // Manually set iteration to 5
      await store.update((curr) => ({ ...curr, iteration: 5 }))

      const loop = createObjectiveLoopHandler(store, {})
      const output = {}
      await loop.handleSessionIdle({}, output)

      assert.strictEqual(output.toast.title, "Objective iteration limit reached")
      const obj = await store.read()
      assert.strictEqual(obj.status, "iteration-limited")
    })

    it("should transition state on assistant messages completing task", async () => {
      await store.create({ objective: "Task verify" })
      const loop = createObjectiveLoopHandler(store, {})

      // 1. Message indicating achievement
      const inputAchieved = {
        info: {
          role: "assistant",
          id: "msg-1",
          time: { completed: new Date().toISOString() },
        },
        text: "We finished everything!\nOBJECTIVE_ACHIEVED: Successfully validated all tests.",
      }
      const outputAchieved = {}
      await loop.handleMessageUpdated(inputAchieved, outputAchieved)

      const objAfterAchieved = await store.read()
      assert.strictEqual(objAfterAchieved.status, "achieved")
      assert.strictEqual(objAfterAchieved.history[0].summary, "Successfully validated all tests.")
      assert.match(outputAchieved.prompt, /Objective: "Task verify" has been achieved/)

      // achieved is terminal — it cannot transition back to pursuing.
      const resumeAttempt = await store.setStatus("pursuing")
      assert.strictEqual(resumeAttempt.status, "achieved")

      // Start a fresh objective to verify blocked message detection.
      await store.create({ objective: "Task verify 2" })
      const inputBlocked = {
        info: {
          role: "assistant",
          id: "msg-2",
          time: { completed: new Date().toISOString() },
        },
        text: "I cannot continue.\nOBJECTIVE_BLOCKED: API credentials are missing.",
      }
      const outputBlocked = {}
      await loop.handleMessageUpdated(inputBlocked, outputBlocked)

      const objAfterBlocked = await store.read()
      assert.strictEqual(objAfterBlocked.status, "blocked")
      assert.strictEqual(objAfterBlocked.history[0].summary, "API credentials are missing.")
      assert.match(outputBlocked.prompt, /Objective Blocked/)
    })

    it("should ignore assistant completion from a different session", async () => {
      await store.create({ objective: "Session scoped objective", sessionID: "sess-active" })
      const loop = createObjectiveLoopHandler(store, {})

      await loop.handleMessageUpdated({
        sessionID: "sess-other",
        info: {
          role: "assistant",
          id: "msg-other",
          time: { completed: new Date().toISOString() },
        },
        text: "OBJECTIVE_ACHIEVED: wrong session",
      }, {})

      const objective = await store.read()
      assert.strictEqual(objective.status, "pursuing")
      assert.strictEqual(objective.history.length, 0)
    })

    it("should only transition once for duplicate completed message updates", async () => {
      await store.create({ objective: "Duplicate completion test", sessionID: "sess-dup" })
      const loop = createObjectiveLoopHandler(store, {})
      const input = {
        sessionID: "sess-dup",
        info: {
          role: "assistant",
          id: "msg-dup",
          time: { completed: new Date().toISOString() },
        },
        text: "OBJECTIVE_ACHIEVED: duplicate-safe",
      }

      const output1 = {}
      const output2 = {}
      await Promise.all([
        loop.handleMessageUpdated(input, output1),
        loop.handleMessageUpdated(input, output2),
      ])

      const objective = await store.read()
      assert.strictEqual(objective.status, "achieved")
      assert.strictEqual(objective.history.length, 1)
      assert.match(output1.prompt || output2.prompt, /Objective: "Duplicate completion test" has been achieved/)
      assert.ok(!output1.prompt || !output2.prompt)
    })

    it("should handle compacting and state preservation", async () => {
      await store.create({ objective: "Compacting test" })
      const loop = createObjectiveLoopHandler(store, {})
      const output = { context: [] }

      await loop.handleCompacting({}, output)
      assert.strictEqual(output.context.length, 1)
      assert.match(output.context[0], /Compacting test/)
    })

    it("should handle cyclic references and deep nesting without stack overflow", async () => {
      await store.create({ objective: "Task verify" })
      const loop = createObjectiveLoopHandler(store, {})

      const inputCyclic = {
        info: {
          role: "assistant",
          id: "msg-cyclic",
          time: { completed: new Date().toISOString() },
        },
        text: "OBJECTIVE_ACHIEVED: Cyclic logic success.",
        cycle: {}
      }
      // Introduce circular reference
      inputCyclic.cycle.self = inputCyclic

      const output = {}
      // This should complete without infinite loops or stack overflow
      await loop.handleMessageUpdated(inputCyclic, output)
      
      const obj = await store.read()
      assert.strictEqual(obj.status, "achieved")
      assert.strictEqual(obj.history[0].summary, "Cyclic logic success.")
    })
  })

  describe("Tools", () => {
    it("should execute create_objective, update_objective, and get_objective tools", async () => {
      const tools = createObjectiveTools(store)

      // Test create_objective
      const createRes = JSON.parse(
        await tools.create_objective.execute({
          objective: "Tool-based objective",
          max_iterations: 10,
        }),
      )
      assert.strictEqual(createRes.ok, true)
      assert.strictEqual(createRes.objective.objective, "Tool-based objective")

      // Test get_objective
      const getRes = JSON.parse(await tools.get_objective.execute({}))
      assert.strictEqual(getRes.ok, true)
      assert.strictEqual(getRes.objective.objective, "Tool-based objective")

      // Test update_objective
      const updateRes = JSON.parse(
        await tools.update_objective.execute({
          status: "blocked",
          summary: "Tool blocked test",
        }),
      )
      assert.strictEqual(updateRes.ok, true)
      assert.strictEqual(updateRes.objective.status, "blocked")
    })
  })

  describe("Integration & Plugin Interface", () => {
    it("should register correctly and handle standard event hooks", async () => {
      const loggedMessages = []
      const mockClient = {
        app: {
          log: async (payload) => {
            loggedMessages.push(payload.body.message)
          },
        },
      }
      const ctx = {
        directory: tempDir,
        client: mockClient,
      }

      const pluginInstance = await ObjectivePlugin(ctx)
      assert.ok(loggedMessages.some((m) => /objective initialized at/.test(m)))
      assert.ok(loggedMessages.some((m) => /objective API surface:/.test(m)))
      assert.ok(pluginInstance.tool)
      assert.ok(pluginInstance.event)
      assert.ok(pluginInstance["command.execute.before"])
      assert.ok(pluginInstance["tool.execute.before"])
      assert.ok(pluginInstance["experimental.session.compacting"])
      assert.ok(pluginInstance["experimental.chat.system.transform"])

      // Verify chat system transform appends active objective instructions
      const outputTransform = { system: [] }
      await pluginInstance["experimental.chat.system.transform"]({}, outputTransform)
      // Since no objective is currently active (it was cleared / not set via tool/command in this instance), check empty
      assert.strictEqual(outputTransform.system.length, 0)

      // Now set an objective via the command.execute.before hook
      await pluginInstance["command.execute.before"]({ command: "/objective Integration Objective" }, {})

      // Run chat system transform again
      await pluginInstance["experimental.chat.system.transform"]({}, outputTransform)
      assert.strictEqual(outputTransform.system.length, 1)
      assert.match(outputTransform.system[0], /Active Objective:/)
      assert.match(outputTransform.system[0], /Integration Objective/)

      await pluginInstance["tool.execute.before"](
        { tool: "bash", sessionID: "session-ok" },
        { args: { command: "pwd" } },
      )

      await assert.rejects(
        () => pluginInstance["tool.execute.before"](
          { tool: "bash", sessionID: "session-ok" },
          { args: { command: "rm -rf /tmp/objective-plugin-test" } },
        ),
        /blocked non-whitelisted bash command/,
      )
    })
  })

  describe("Edge Case & Correctness Coverage", () => {
    it("should recover from a stale lock file with dead PID", async () => {
      const opencodeDir = path.join(tempDir, ".opencode")
      await fs.mkdir(opencodeDir, { recursive: true })
      const lockPath = path.join(opencodeDir, "objective.json.lock")
      await fs.writeFile(lockPath, "999999", "utf8")
      
      const created = await store.create({ objective: "Stale Lock recovery test" })
      assert.strictEqual(created.objective, "Stale Lock recovery test")
    })

    it("should handle update_objective tool when no active objective exists", async () => {
      const tools = createObjectiveTools(store)
      await store.clear()
      const res = JSON.parse(await tools.update_objective.execute({ status: "blocked", summary: "no obj" }))
      assert.strictEqual(res.ok, false)
      assert.match(res.error, /No active objective/)
    })

    it("should correctly validate isRecord utility behavior", async () => {
      const { isRecord } = await import("../objective/utils.js")
      assert.strictEqual(isRecord({}), true)
      assert.strictEqual(isRecord([]), false)
      assert.strictEqual(isRecord(null), false)
      assert.strictEqual(isRecord(undefined), false)
      assert.strictEqual(isRecord("string"), false)
    })

    it("should ignore non-assistant messages and duplicate message IDs", async () => {
      await store.create({ objective: "Ignore test" })
      const loop = createObjectiveLoopHandler(store, {})
      
      const inputUser = {
        info: { role: "user", id: "msg-user", time: { completed: new Date().toISOString() } },
        text: "OBJECTIVE_ACHIEVED: this should be ignored"
      }
      await loop.handleMessageUpdated(inputUser, {})
      const obj1 = await store.read()
      assert.strictEqual(obj1.status, "pursuing")
      
      const inputAssistant = {
        info: { role: "assistant", id: "msg-1", time: { completed: new Date().toISOString() } },
        text: "Work in progress"
      }
      await loop.handleMessageUpdated(inputAssistant, {})
      const obj2 = await store.read()
      assert.strictEqual(obj2.last_message_id, "msg-1")
      
      const inputDuplicate = {
        info: { role: "assistant", id: "msg-1", time: { completed: new Date().toISOString() } },
        text: "OBJECTIVE_ACHIEVED: duplicate msg should be ignored"
      }
      await loop.handleMessageUpdated(inputDuplicate, {})
      const obj3 = await store.read()
      assert.strictEqual(obj3.status, "pursuing")
    })

    it("should ignore message updates completed/created before active objective was created", async () => {
      const now = new Date()
      const createdObj = await store.create({ objective: "Old message ignore test" })
      const pastTime = new Date(now.getTime() - 10000).toISOString()
      const futureTime = new Date(now.getTime() + 10000).toISOString()
      
      // 1. Started in the past, completed in the future
      const inputPastCreated = {
        info: { role: "assistant", id: "msg-past-1", time: { created: pastTime, completed: futureTime } },
        text: "OBJECTIVE_ACHIEVED: this should be ignored because it was created in the past"
      }
      
      const loop = createObjectiveLoopHandler(store, {})
      await loop.handleMessageUpdated(inputPastCreated, {})
      
      const current1 = await store.read()
      assert.strictEqual(current1.status, "pursuing")
      
      // 2. Completed in the past (fallback path)
      const inputPastCompleted = {
        info: { role: "assistant", id: "msg-past-2", time: { completed: pastTime } },
        text: "OBJECTIVE_ACHIEVED: this should also be ignored"
      }
      await loop.handleMessageUpdated(inputPastCompleted, {})
      
      const current2 = await store.read()
      assert.strictEqual(current2.status, "pursuing")
    })

    it("should format objective status with proper emojis and transform prompts correctly", async () => {
      const handler = createObjectiveCommandHandler(store)
      
      await store.create({ objective: "Status formatting test" })
      const outputPause = {}
      await handler.handle({ command: "/objective pause" }, outputPause)
      assert.match(outputPause.prompt, /⏸️ Objective Plugin \| Paused/)
      
      const outputAchieved = {}
      await store.setStatus("achieved", "Done")
      await handler.handle({ command: "/objective status" }, outputAchieved)
      assert.match(outputAchieved.prompt, /✅ Objective Plugin \| Status/)
    })

    it("should correctly check command whitelisting", async () => {
      const { isCommandWhitelisted } = await import("../objective/utils.js")
      assert.strictEqual(isCommandWhitelisted("git status"), true)
      assert.strictEqual(isCommandWhitelisted("git diff -p"), true)
      assert.strictEqual(isCommandWhitelisted("npm install --save"), true)
      assert.strictEqual(isCommandWhitelisted("pwd"), true)
      assert.strictEqual(isCommandWhitelisted("git add ."), false)
      assert.strictEqual(isCommandWhitelisted("rm -rf /"), false)
      assert.strictEqual(isCommandWhitelisted(""), false)
      assert.strictEqual(isCommandWhitelisted(123), false)
      
      // Shell injection/chaining checks
      assert.strictEqual(isCommandWhitelisted("ls && rm -rf /"), false)
      assert.strictEqual(isCommandWhitelisted("pwd; cat /etc/passwd"), false)
      assert.strictEqual(isCommandWhitelisted("git diff | grep test"), false)
      assert.strictEqual(isCommandWhitelisted("npm install `whoami`"), false)
      assert.strictEqual(isCommandWhitelisted("pwd $(whoami)"), false)
      assert.strictEqual(isCommandWhitelisted("ls\nrm -rf /"), false)
    })

    it("should skip continuation in handleSessionIdle if there are pending permissions or questions", async () => {
      await store.create({ objective: "Pending check test" })
      
      let permissionListCalledWith = null
      let questionListCalledWith = null
      let permissionListResponse = { body: [{ id: "perm-1" }] }
      let questionListResponse = { body: [] }

      const mockClient = {
        app: { log: async () => {} },
        permission: {
          list: async (opts) => {
            permissionListCalledWith = opts
            return permissionListResponse
          }
        },
        question: {
          list: async (opts) => {
            questionListCalledWith = opts
            return questionListResponse
          }
        }
      }

      const loop = createObjectiveLoopHandler(store, mockClient, tempDir)
      const output = {}
      
      // Since mockClient returns a pending permission request, it should skip continuation
      await loop.handleSessionIdle({ sessionID: "sess-1" }, output)
      
      assert.deepStrictEqual(permissionListCalledWith, { query: { directory: tempDir } })
      assert.strictEqual(output.prompt, undefined) // no continuation prompt sent

      // Reset markers and update responses: set permission list to empty but question list to have one pending question
      permissionListCalledWith = null
      questionListCalledWith = null
      permissionListResponse = []
      questionListResponse = [{ id: "q-1" }]
      
      const output2 = {}
      // Use "sess-2" to avoid duplicate idle throttle
      await loop.handleSessionIdle({ sessionID: "sess-2" }, output2)
      assert.deepStrictEqual(questionListCalledWith, { query: { directory: tempDir } })
      assert.strictEqual(output2.prompt, undefined) // no continuation prompt sent
    })

    it("should skip continuation in handleSessionIdle if reactive gate tracking has active gates", async () => {
      await store.create({ objective: "Reactive gate test" })

      const mockClient = {
        app: { log: async () => {} }
      }
      const loop = createObjectiveLoopHandler(store, mockClient, tempDir)
      const output = {}

      // Track active gate
      loop.handleEvent({ type: "permission.asked", properties: { id: "gate-123" } })

      // Call idle handler
      await loop.handleSessionIdle({ sessionID: "sess-reactive-1" }, output)

      // Prompt should be skipped
      assert.strictEqual(output.prompt, undefined)
    })

    it("should skip continuation in handleSessionIdle if reactive question tracking has active questions", async () => {
      await store.create({ objective: "Reactive question test" })

      const mockClient = {
        app: { log: async () => {} }
      }
      const loop = createObjectiveLoopHandler(store, mockClient, tempDir)
      const output = {}

      loop.handleEvent({ type: "question.asked", properties: { id: "question-123" } })
      await loop.handleSessionIdle({ sessionID: "sess-question-1" }, output)

      assert.strictEqual(output.prompt, undefined)
    })

    it("should resume continuation in handleSessionIdle after active gate is cleared on permission.replied", async () => {
      await store.create({ objective: "Reactive gate resolution test" })

      let submittedPromptText = ""
      const mockClient = {
        app: { log: async () => {} },
        session: {
          promptAsync: async (args) => {
            submittedPromptText = args.body.parts[0].text
          }
        }
      }
      const loop = createObjectiveLoopHandler(store, mockClient, tempDir)
      
      // 1. Open gate
      loop.handleEvent({ type: "permission.asked", properties: { id: "gate-123" } })

      const output1 = {}
      await loop.handleSessionIdle({ sessionID: "sess-reactive-2" }, output1)
      assert.strictEqual(output1.prompt, undefined)

      // 2. Close gate
      loop.handleEvent({ type: "permission.replied", properties: { permissionID: "gate-123" } })

      const output2 = {}
      await loop.handleSessionIdle({ sessionID: "sess-reactive-3" }, output2)

      // Now continuation should be submitted
      assert.match(submittedPromptText, /Active Objective:/)
      assert.match(submittedPromptText, /Reactive gate resolution test/)
      assert.match(output2.toast.title, /Objective continuing/)
    })

    it("should auto-pause objective when continuation activity stale for 30 minutes", async () => {
      // Create objective with last_continuation_at set to 35 minutes ago
      const staleTime = new Date(Date.now() - 35 * 60 * 1000).toISOString()
      await store.create({ objective: "TTL auto-pause test" })
      await store.update((curr) => ({
        ...curr,
        last_continuation_at: staleTime
      }))

      const mockClient = {
        app: { log: async () => {} }
      }
      const loop = createObjectiveLoopHandler(store, mockClient, tempDir)
      const output = {}

      await loop.handleSessionIdle({ sessionID: "sess-ttl-test" }, output)

      // Should be auto-paused
      const obj = await store.read()
      assert.strictEqual(obj.status, "paused")
      assert.strictEqual(output.toast.variant, "warning")
      assert.match(output.toast.message, /No activity for 30 minutes/)
    })

    it("should skip all permission gate checks and continue in YOLO mode", async () => {
      const origYolo = process.env.OPENCODE_YOLO
      process.env.OPENCODE_YOLO = "true"

      try {
        await store.create({ objective: "YOLO mode test" })

        let submittedPromptText = ""
        const mockClient = {
          app: { log: async () => {} },
          session: {
            promptAsync: async (args) => {
              submittedPromptText = args.body.parts[0].text
            }
          }
        }
        const loop = createObjectiveLoopHandler(store, mockClient, tempDir)

        // 1. Set active gate
        loop.handleEvent({ type: "permission.asked", properties: { id: "gate-yolo" } })

        const output = {}
        await loop.handleSessionIdle({ sessionID: "sess-yolo-1" }, output)

        // Despite active gate, continuation prompt should be submitted in YOLO mode
        assert.match(submittedPromptText, /Active Objective:/)
        assert.match(submittedPromptText, /YOLO mode test/)
      } finally {
        if (origYolo === undefined) {
          delete process.env.OPENCODE_YOLO
        } else {
          process.env.OPENCODE_YOLO = origYolo
        }
      }
    })

    it("should override whitelist when setWhitelist is called or passed via plugin options", async () => {
      const { setWhitelist, isCommandWhitelisted } = await import("../objective/utils.js")

      // 1. Direct utility testing
      setWhitelist(["custom-cmd-1", "custom-cmd-2"])
      assert.strictEqual(isCommandWhitelisted("custom-cmd-1"), true)
      assert.strictEqual(isCommandWhitelisted("custom-cmd-2"), true)
      assert.strictEqual(isCommandWhitelisted("git status"), false)

      // Reset
      setWhitelist(null)
      assert.strictEqual(isCommandWhitelisted("git status"), true)

      // 2. Plugin Option configuration testing
      const mockClient = {
        app: { log: async () => {} }
      }
      const ctx = {
        directory: tempDir,
        client: mockClient,
      }

      await ObjectivePlugin(ctx, { whitelist: ["plugin-opt-cmd"] })
      assert.strictEqual(isCommandWhitelisted("plugin-opt-cmd"), true)
      assert.strictEqual(isCommandWhitelisted("git status"), false)

      // Reset for subsequent tests
      setWhitelist(null)
    })
  })
})
