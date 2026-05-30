# Contribution Guide

## Development

```bash
# Clone and install
git clone https://github.com/pdpraful/OpenCode-Objective.git
cd OpenCode-Objective
npm install
node setup.js      # register with local OpenCode

# Run tests
npm test
```

For local re-registration after changing paths or moving the clone:

```bash
node setup.js
```

For a clean local uninstall:

```bash
node setup.js uninstall
```

## Pre-Push Checklist

Run these before pushing changes to GitHub:

```bash
git status --short
npm test
npm pack --dry-run
find . \( -path './.git' -o -path './node_modules' -o -path './.opencode' \) -prune -o \
  \( -name '._*' -o -name '.DS_Store' -o -name 'hello.txt' -o -name '*dummy*' \) -print
```

Expected result:

- `git status --short` only shows intentional source, docs, test, or package metadata changes
- tests pass
- `npm pack --dry-run` lists only expected package files such as `README.md`, `LICENSE`, `objective.js`, `objective/`, `objective.md`, `setup.js`, and `package.json`
- the `find` command prints nothing
- `.opencode/`, `node_modules/`, local state files, temp files, and dummy files are not staged

## Project Structure

```text
objective-plugin/
├── objective.js              # Package entrypoint (re-exports ObjectivePlugin)
├── objective.md              # OpenCode command definition
├── setup.js                  # Install/setup script and CLI entrypoint
├── package.json
├── objective/
│   ├── index.js              # Plugin factory — wires hooks
│   ├── tools.js              # create_objective / update_objective / get_objective
│   ├── tool-compat.js        # Minimal tool helper used by tests/package installs
│   ├── command.js            # /objective command parser and handler
│   ├── loop.js               # session.idle / message.updated handlers
│   ├── prompts.js            # Continuation, achieved, blocked prompts
│   └── objective-store.js    # File-backed state store with locking and queue
└── test/
    └── objective.test.js     # Full test suite (Node native test runner)
```

## How Registration Works

`setup.js` creates two file symlinks:

```text
~/.config/opencode/plugin/objective.js  ->  <package>/objective.js
~/.config/opencode/command/objective.md ->  <package>/objective.md
```

OpenCode auto-scans `~/.config/opencode/{plugin,plugins}/*.{js,ts}` and `~/.config/opencode/{command,commands}/**/*.md` on startup.

The setup script also configures the `objective` agent in `~/.config/opencode/opencode.jsonc` to ask by default for shell commands while allowing known-safe prefixes for git inspection, npm, grep, ls, find, and pwd. It also enables external-directory access so projects on external volumes can run without getting stuck behind directory approval prompts.
