#!/usr/bin/env node
// Claude Code PreToolUse hook for Bash (.claude/settings.json).
// Exit 2 returns the actionable fix message directly to the agent.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const HEREDOC_RE = /^<<-?\s*(['"]?)([A-Za-z_]\w*)\1/;
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=(.*)$/;
const USERDATA_RE = /(?:^|\/|\\)\.t3(?:\/|\\)userdata(?:$|\/|\\)/;
const TRANSPARENT_WRAPPERS = new Set(["rtk", "command", "env"]);
const WRITE_CMDS = new Set(["rm", "mv", "ln", "sqlite3", "chmod", "chown", "truncate", "tee"]);
const COPY_CMDS = new Set(["cp", "rsync"]);
const RELEASE_MUTATION_SUBCMDS = new Set(["create", "upload", "delete", "delete-asset", "edit"]);
const RELEASE_SCRIPT_RE = /(?:^|\/)scripts\/(?:release-t4|package-t4-ios)\.ts$/;

const VP_VALUE_FLAGS = new Set([
  "--config",
  "-c",
  "--filter",
  "-F",
  "--project",
  "--reporter",
  "--outputFile",
  "-t",
  "--testNamePattern",
  "--maxWorkers",
  "--concurrency",
  "--timeout",
  "--tsconfig",
  "--rules",
  "--env",
  "--mode",
  "--root",
  "--dir",
  "-C",
]);

function skipHeredoc(text, start, delimiter) {
  const lines = text.slice(start).split("\n");
  const endIdx = lines.findIndex((line) => line.trim() === delimiter);
  if (endIdx < 0) return text.length;
  let offset = start;
  for (let i = 0; i <= endIdx; i += 1) {
    offset += lines[i].length + 1;
  }
  return Math.min(text.length, offset);
}

/** Splits a shell command line into simple command word arrays and write redirection targets. */
export function parseShellCommands(text) {
  const commands = [];
  const redirects = [];
  let words = [];
  let word = null;
  let expectRedirectTarget = false;
  let quote = null;
  const heredocs = [];

  const finishWord = () => {
    if (word !== null) {
      if (expectRedirectTarget) {
        redirects.push(word);
        expectRedirectTarget = false;
      } else {
        words.push(word);
      }
      word = null;
    }
  };

  const finishCommand = () => {
    finishWord();
    expectRedirectTarget = false;
    if (words.length > 0) {
      commands.push(words);
      words = [];
    }
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (!quote && ch === "<") {
      const match = text.slice(i).match(HEREDOC_RE);
      if (match) {
        heredocs.push(match[2]);
        i += match[0].length - 1;
        continue;
      }
      if (text.startsWith("<<<", i)) {
        i += 2;
        continue;
      }
    }

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        word = (word ?? "") + ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === "\\") {
        if (i + 1 < text.length) {
          word = (word ?? "") + text[i + 1];
          i += 1;
        }
      } else if (ch === '"') {
        quote = null;
      } else {
        word = (word ?? "") + ch;
      }
      continue;
    }

    if (ch === "\n") {
      finishCommand();
      if (heredocs.length > 0) {
        const pending = heredocs.splice(0);
        for (const delimiter of pending) {
          i = skipHeredoc(text, i + 1, delimiter) - 1;
        }
      }
      continue;
    }

    if (ch === "#" && word === null) {
      const nl = text.indexOf("\n", i);
      if (nl < 0) break;
      i = nl - 1;
      continue;
    }

    if (ch === "\\") {
      if (i + 1 < text.length) {
        word = (word ?? "") + text[i + 1];
        i += 1;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      word = word ?? "";
      continue;
    }

    if (ch === ">") {
      finishWord();
      if (text[i + 1] === ">") i += 1;
      expectRedirectTarget = true;
      continue;
    }

    if (ch === ";" || ch === "|" || ch === "&" || ch === "(" || ch === ")") {
      finishCommand();
      if ((ch === "|" && text[i + 1] === "|") || (ch === "&" && text[i + 1] === "&")) {
        i += 1;
      }
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r") {
      finishWord();
      continue;
    }

    word = (word ?? "") + ch;
  }

  finishCommand();
  return { commands, redirects };
}

function unwrapCommand(rawWords) {
  const envVars = [];
  let idx = 0;

  while (idx < rawWords.length) {
    const token = rawWords[idx];
    const envMatch = token.match(ENV_ASSIGN_RE);
    if (envMatch && !token.startsWith("=")) {
      envVars.push(token);
      idx += 1;
      continue;
    }
    const base = NodePath.posix.basename(token.replaceAll("\\", "/"));
    if (TRANSPARENT_WRAPPERS.has(base)) {
      idx += 1;
      while (idx < rawWords.length && rawWords[idx].startsWith("-")) {
        if (base === "env" && (rawWords[idx] === "-u" || rawWords[idx] === "-C")) idx += 1;
        idx += 1;
      }
      continue;
    }
    if (base === "bypass" && idx > 0) {
      idx += 1;
      continue;
    }
    if (base === "npx" || base === "bunx") {
      idx += 1;
      continue;
    }
    if ((base === "pnpm" || base === "vp") && rawWords[idx + 1] === "exec") {
      idx += 2;
      continue;
    }
    break;
  }

  return { envVars, words: rawWords.slice(idx) };
}

function isUserdataPath(value) {
  return USERDATA_RE.test(value.replaceAll("\\", "/"));
}

function hasPositionalArg(args, valueFlags) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") return i + 1 < args.length;
    if (arg === "--help" || arg === "-h" || arg === "--version" || arg === "-v") return true;
    if (arg.startsWith("-")) {
      const eq = arg.indexOf("=");
      if (eq < 0 && valueFlags.has(arg)) i += 1;
      continue;
    }
    return true;
  }
  return false;
}

function checkCommand(rawWords) {
  const { envVars, words } = unwrapCommand(rawWords);

  for (const assignment of envVars) {
    if (assignment.startsWith("T3CODE_HOME=") && isUserdataPath(assignment.slice(12))) {
      return "Blocked: T3CODE_HOME points at ~/.t3/userdata. Fix: Keep ~/.t3/userdata read-only; use '--home-dir .t3' or a temp directory ('mktemp -d').";
    }
  }

  if (words.length === 0) return null;
  const cmd = NodePath.posix.basename(words[0].replaceAll("\\", "/"));
  let args = words.slice(1);

  if (cmd === "effect-tsgo" && args.length > 0) {
    return checkCommand(args);
  }

  // 1. Pathless repo-wide vp check / lint / test.
  if (cmd === "vp" || cmd === "vpr") {
    const sub = args[0];
    const rest = args.slice(1);
    if (sub === "check" || sub === "lint") {
      if (!hasPositionalArg(rest, VP_VALUE_FLAGS)) {
        return `Blocked: unscoped 'vp ${sub}' scans the entire monorepo (~12 GB RAM). Fix: Run 'vp run t4:verify', 'vp run check:changed --compact', or pass explicit paths ('effect-tsgo vp check <dir>').`;
      }
    }
    if (sub === "test") {
      const testArgs = rest[0] === "run" ? rest.slice(1) : rest;
      if (!hasPositionalArg(testArgs, VP_VALUE_FLAGS)) {
        return "Blocked: unscoped 'vp test' runs the full workspace suite. Fix: Pass explicit test file paths ('vp test run <path/to/file.test.ts>') or run 'vp run t4:verify'.";
      }
    }
    if (sub === "run" && (rest[0] === "release:t4" || rest[0] === "release:t4:ios")) {
      return "Blocked: release scripts cannot be run from feature or research sessions. Fix: Leave releases to the user or the dedicated release workflow.";
    }
  }

  // 2. Pattern/name process killing.
  if (cmd === "killall") {
    return "Blocked: 'killall' can terminate the T4 Code host or unrelated apps. Fix: Kill only the exact PID captured at launch ('kill <pid>').";
  }
  if (cmd === "pkill") {
    const hasF = args.some((a) => a === "-f" || (/^-[a-zA-Z]+$/.test(a) && a.includes("f")));
    if (hasF) {
      const patterns = args.filter((a) => !a.startsWith("-"));
      const allBracketed = patterns.length > 0 && patterns.every((p) => /\[[^\]]+\]/.test(p));
      if (!allBracketed) {
        return "Blocked: unbracketed 'pkill -f' can match its own shell and the running T4 Code host. Fix: Kill only the exact PID you launched ('kill <pid>'), or use a bracketed first character (e.g. 'pkill -f \"[m]y-server\"') if unavoidable.";
      }
    }
  }

  // 3. Read-only protection for ~/.t3/userdata.
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--home-dir" || arg === "--base-dir") {
      const next = args[i + 1] ?? "";
      if (isUserdataPath(next)) {
        return `Blocked: ${arg} points at ~/.t3/userdata. Fix: Keep ~/.t3/userdata read-only; use '--home-dir .t3' or a temp directory ('mktemp -d').`;
      }
    }
    if (
      (arg.startsWith("--home-dir=") || arg.startsWith("--base-dir=")) &&
      isUserdataPath(arg.slice(arg.indexOf("=") + 1))
    ) {
      return "Blocked: server state flag points at ~/.t3/userdata. Fix: Keep ~/.t3/userdata read-only; use '--home-dir .t3' or a temp directory ('mktemp -d').";
    }
  }
  if (WRITE_CMDS.has(cmd) && args.some(isUserdataPath)) {
    return `Blocked: '${cmd}' targets ~/.t3/userdata. Fix: Keep ~/.t3/userdata strictly read-only; copy only what you need into '.t3' or a temp directory.`;
  }
  if (COPY_CMDS.has(cmd)) {
    const nonFlags = args.filter((a) => !a.startsWith("-"));
    const dest = nonFlags.at(-1);
    if (dest && isUserdataPath(dest)) {
      return `Blocked: '${cmd}' writes into ~/.t3/userdata. Fix: Keep ~/.t3/userdata strictly read-only; copy into '.t3' or a temp directory instead.`;
    }
  }

  // 4. Unauthorized release execution (allow read-only `gh release view/list`).
  if (cmd === "node" || cmd === "tsx" || cmd === "bun") {
    const scriptArg = args.find((a) => !a.startsWith("-"));
    if (scriptArg && RELEASE_SCRIPT_RE.test(scriptArg.replaceAll("\\", "/"))) {
      return `Blocked: invoking '${scriptArg}' directly is restricted. Fix: Releases are owned exclusively by the user or the dedicated release workflow.`;
    }
  }
  if (RELEASE_SCRIPT_RE.test(words[0].replaceAll("\\", "/"))) {
    return `Blocked: invoking '${words[0]}' directly is restricted. Fix: Releases are owned exclusively by the user or the dedicated release workflow.`;
  }
  if (cmd === "gh" && args[0] === "release" && RELEASE_MUTATION_SUBCMDS.has(args[1] ?? "")) {
    return `Blocked: 'gh release ${args[1]}' mutates releases. Fix: Releases are owned exclusively by the user or the dedicated release workflow (read-only 'gh release view/list' is allowed).`;
  }

  // 5. Git hook bypasses and corporate core.hooksPath override.
  if (cmd === "git") {
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === "-c" && (args[i + 1] ?? "").toLowerCase().startsWith("core.hookspath=")) {
        return "Blocked: overriding core.hooksPath bypasses the host security hook. Fix: Fix the reported check failure and re-run without '-c core.hooksPath='.";
      }
      if (arg === "--no-verify") {
        return "Blocked: '--no-verify' bypasses git hooks. Fix: Resolve the check failure and run 'vp run check:t4-precommit'.";
      }
    }
    const gitSubIdx = args.findIndex((a, idx) => {
      if (a.startsWith("-")) return false;
      const prev = args[idx - 1];
      return prev !== "-C" && prev !== "-c" && prev !== "--git-dir" && prev !== "--work-tree";
    });
    const gitSub = gitSubIdx >= 0 ? args[gitSubIdx] : undefined;
    const subArgs = gitSubIdx >= 0 ? args.slice(gitSubIdx + 1) : [];

    if (gitSub === "commit") {
      for (let i = 0; i < subArgs.length; i += 1) {
        const arg = subArgs[i];
        if (arg === "--") break;
        if (arg === "-m" || arg === "--message" || arg === "-F" || arg === "--file") {
          i += 1;
          continue;
        }
        if (arg === "-n" || (/^-[a-zA-Z]+$/.test(arg) && arg.includes("n"))) {
          return "Blocked: 'git commit -n' bypasses git hooks. Fix: Resolve the check failure and run 'vp run check:t4-precommit'.";
        }
      }
    }
    if (gitSub === "config") {
      const isRead = subArgs.some(
        (a) =>
          a === "--get" ||
          a === "--get-all" ||
          a === "--list" ||
          a === "-l" ||
          a === "--show-origin",
      );
      const nonFlags = subArgs.filter((a) => !a.startsWith("-"));
      const key = nonFlags[0]?.toLowerCase();
      if (!isRead && key === "core.hookspath" && nonFlags.length >= 2) {
        return "Blocked: modifying 'core.hooksPath' would overwrite the host corporate hook. Fix: Leave core.hooksPath unchanged and run 'vp run check:t4-precommit' directly.";
      }
      if (subArgs.includes("--unset") && key === "core.hookspath") {
        return "Blocked: unsetting 'core.hooksPath' would disable the host corporate hook. Fix: Leave core.hooksPath unchanged.";
      }
    }
  }

  // 6. Interactive CI polling loops.
  if (cmd === "gh") {
    if (args[0] === "pr" && args[1] === "checks" && args.includes("--watch")) {
      return "Blocked: 'gh pr checks --watch' polls CI in the foreground. Fix: Use the 'watch_pull_request' or 't4_ci_watch' MCP tool and end your turn.";
    }
    if (args[0] === "run" && args[1] === "watch") {
      return "Blocked: 'gh run watch' polls CI in the foreground. Fix: Use the 't4_ci_watch' MCP tool and end your turn.";
    }
  }

  return null;
}

/** Returns an actionable error string when a Bash command violates T4 safety guards, else null. */
export function inspectBashCommand(commandText) {
  if (typeof commandText !== "string" || !commandText.trim()) return null;
  const { commands, redirects } = parseShellCommands(commandText);

  for (const target of redirects) {
    if (isUserdataPath(target)) {
      return "Blocked: shell redirection writes into ~/.t3/userdata. Fix: Keep ~/.t3/userdata strictly read-only; write to '.t3' or a temp directory instead.";
    }
  }
  for (const commandWords of commands) {
    const reason = checkCommand(commandWords);
    if (reason) return reason;
  }
  return null;
}

function main() {
  let input;
  try {
    input = JSON.parse(NodeFS.readFileSync(0, "utf8"));
  } catch {
    return;
  }
  const command = input?.tool_input?.command;
  const reason = inspectBashCommand(command);
  if (reason) {
    process.stderr.write(`${reason}\n`);
    process.exit(2);
  }
}

if (
  process.argv[1] &&
  NodeFS.realpathSync(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  main();
}
