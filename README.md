# bash-harness

[日本語](README.ja.md) · [Usage guide](USAGE.md)

A [Pi](https://pi.dev/) extension that replaces Pi’s built-in tools with a single `harness` tool. The model can run independent Bash blocks in parallel, start background jobs, and revisit specific lines of output without rerunning a command. Other extensions’ tools stay active.

**Bash runs with Pi’s permissions, without prompting for confirmation.** This is not a sandbox. Use a trusted workspace or an isolated environment.

## Install

```sh
pi install git:github.com/kmasa/bash-harness
pi
```

For a project-only install, add `-l` after `install`. Remove any manual `-e …/index.ts` entry to avoid loading the extension twice.

Try asking Pi: **“Run `seq 22`, then use the saved output ID to show me lines 10–12 without rerunning it.”** Ask it to run `bh skill` for a quick command reference. `bh` and `edit` are on the harness PATH, not installed globally.

## Requirements

- Linux x64 (tested) or arm64 (runtime available, not tested here). [Native Windows support is tracked in #1](https://github.com/kmasa/bash-harness/issues/1).
- Pi, a Node.js version supported by your Pi installation (22 or later), npm, Git, Bash, curl, tar, gzip and `sha256sum`.
- For file discovery and search, `rg` from Pi’s `<agentDir>/bin` or your PATH. If neither provides it, e.g. in a non-interactive environment, install ripgrep.

Pi installs the npm dependencies. The `postinstall` script downloads Homebrew Portable Ruby 4.0.10 from `ghcr.io`, verifies its SHA-256 checksum and extracts it into `runtime/`. Only `capture.rb`, `bh` and `edit` use it. It does not replace your shell’s Ruby. No system Ruby, Python or separate ria installation is required.

If install scripts are disabled, run `bash install-ruby.sh` in the installed package directory. Without the private runtime, the launcher falls back to `ruby` on PATH.

## Session behavior

On the first prompt, the extension can send a project overview and matching source files to the model without displaying them in chat. It disables automatic compaction and instead drops older tool calls and results from model context on a [token budget](USAGE.md#context-budget). Manual compaction remains available.

## Update or remove

```sh
pi update git:github.com/kmasa/bash-harness
pi remove git:github.com/kmasa/bash-harness
```

Choose one command and restart Pi. For a project-only removal, use `pi remove -l git:github.com/kmasa/bash-harness`.
