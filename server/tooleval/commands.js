/**
 * Programs sparkDash runs on a Spark for Tool Eval. Same approach as the model launchers
 * (llmlaunch/commands.js): the program is shipped base64-encoded so no quoting layer can
 * mangle it, and a benchmark run is DETACHED (setsid) with its output going to files under
 * ~/.cache/sparkdash/tooleval/<runId>/, so closing the browser or restarting sparkDash
 * never kills a long run, and the output can be re-attached later.
 *
 * Arguments reach the tool as a NUL-delimited, base64 list (argv, no shell). Secrets (API
 * key, header values) arrive on STDIN as `NAME=base64` lines and are exported only inside
 * the program, so they never appear on any command line.
 */

import { ARG_SPEC } from "./spec.js";

export const TE_EXIT = "__TEEXIT__";
/** The exit marker for one program: `__TEEXIT__<nonce>:<code>`. The nonce is per run and only the wrapper knows it. */
export const exitToken = (nonce = "") => `${TE_EXIT}${nonce}:`;

/** Flags whose NEXT argument is a path on the Spark, where a leading "~/" means $HOME. */
const PATH_FLAGS = ["--json-file", ...ARG_SPEC.filter((s) => s.kind === "path" || s.name === "scenario-pack").map((s) => s.flag)];
const PATH_CASE = PATH_FLAGS.join("|");
/** bash: expand "~/" only for the argument right after a path flag (never in free text such as a system prompt). */
const EXPAND_HOME = `
for ((i=1;i<\${#ARGS[@]};i++)); do
  case "\${ARGS[$((i-1))]}" in ${PATH_CASE})
    case "\${ARGS[$i]}" in "~/"*) ARGS[$i]="$HOME/\${ARGS[$i]#\\~/}";; esac;;
  esac
done`;
export const RUN_ROOT = "$HOME/.cache/sparkdash/tooleval";
export const WORK_DIR = "$HOME/.local/share/sparkdash/tool-eval";
/** Where the tool is expected (uv tool install puts it in ~/.local/bin). */
const PATH_LINE = 'export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/usr/local/bin:$PATH"';

export function runDirRef(runId) {
  return `~/.cache/sparkdash/tooleval/${runId}`;
}

function wrap(program) {
  const b64 = Buffer.from(program, "utf8").toString("base64");
  return `bash -c "$(printf %s '${b64}' | base64 -d)"`;
}

/** Secrets arrive as `NAME=base64(value)` lines on stdin; a blank line ends the block. */
const READ_SECRETS = `
while IFS= read -r line; do
  [ -z "$line" ] && break
  k=\${line%%=*}; v=\${line#*=}
  case "$k" in TOOL_EVAL_API_KEY|TOOL_EVAL_HEADERS) export "$k=$(printf %s "$v" | base64 -d)";; esac
done
`;

/** stdin payload for a program that starts with READ_SECRETS. */
export function secretsPayload(env) {
  const lines = Object.entries(env || {})
    .filter(([k]) => k === "TOOL_EVAL_API_KEY" || k === "TOOL_EVAL_HEADERS")
    .map(([k, v]) => `${k}=${Buffer.from(String(v), "utf8").toString("base64")}`);
  return `${lines.join("\n")}\n\n`;
}

const HELPERS = `
# A pid only counts while the run has not written its exit file and the process still looks like our wrapper
# (guards against a recycled pid being mistaken for, or signalled as, the run).
ours() { [ -r "/proc/$PID/cmdline" ] || return 0; tr '\\0' ' ' < "/proc/$PID/cmdline" 2>/dev/null | grep -qF -- "$X"; }
alive() { [ "$PID" != 0 ] || return 1; [ -f "$X" ] && return 1; { kill -0 "$PID" 2>/dev/null || kill -0 -- "-$PID" 2>/dev/null; } || return 1; ours; }
# Follow events (stderr JSONL) and output together; tail prints a "==> file <==" header whenever the source changes.
follow() {
  tail -n "$1" -F "$E" "$L" 2>/dev/null &
  T=$!
  while alive; do sleep 1; done
  sleep 1
  kill "$T" 2>/dev/null
  wait "$T" 2>/dev/null
}
`;

function dirs(runId) {
  return `
RD="${RUN_ROOT}/${runId}"; WD="${WORK_DIR}"
mkdir -p "$RD" "$WD" || exit 1
L="$RD/stdout.log"; E="$RD/events.jsonl"; R="$RD/result.json"; X="$RD/exit"; P="$RD/pid"
PID=$(cat "$P" 2>/dev/null || echo 0)
`;
}

/** Start a run (detached) and follow it. `argvB64` is the NUL-joined argument list, base64. */
export function buildRunProgram({ runId, argvB64, displayLine, nonce = "" }) {
  const TX = exitToken(nonce);
  const displayB64 = Buffer.from(displayLine, "utf8").toString("base64");
  return wrap(`
${READ_SECRETS}
${PATH_LINE}
${dirs(runId)}
${HELPERS}
BIN=$(command -v tool-eval-bench) || { echo "[sparkdash] tool-eval-bench is not installed on this Spark. Use Set up on the Tool Eval page to install it."; echo "${TX}127"; exit 0; }
if [ "$PID" != 0 ] && alive; then echo "[sparkdash] this run is already running"; echo "${TX}-1"; exit 0; fi
mapfile -d '' -t ARGS < <(printf %s '${argvB64}' | base64 -d)
${EXPAND_HOME}
cd "$WD" || exit 1
rm -f "$X" "$R"; : > "$L"; : > "$E"
printf '[sparkdash] %s\\n' "$(printf %s '${displayB64}' | base64 -d)" >> "$L"
setsid bash -c 'X="$1"; P="$2"; shift 2; "$@"; echo $? > "$X"; rm -f "$P"' _ "$X" "$P" "$BIN" "\${ARGS[@]}" >> "$L" 2>> "$E" < /dev/null &
PID=$!
echo "$PID" > "$P"
follow "+1"
echo "${TX}$(cat "$X" 2>/dev/null || echo -1)"
`);
}

/** Re-open the output of a run that is running (or finished). */
export function buildAttachProgram({ runId, nonce = "" }) {
  const TX = exitToken(nonce);
  return wrap(`
${dirs(runId)}
${HELPERS}
[ -f "$L" ] || { echo "[sparkdash] no output was recorded for this run on the Spark"; echo "${TX}-1"; exit 0; }
if [ "$PID" != 0 ] && alive; then follow "+1"; else tail -n +1 "$E" "$L" 2>/dev/null; fi
echo "${TX}$(cat "$X" 2>/dev/null || echo -1)"
`);
}

/** Ask a running benchmark to stop: TERM its process group, KILL after a grace period. */
export function buildStopProgram({ runId }) {
  return wrap(`
${dirs(runId)}
${HELPERS}
# A run that was only just started may not have written its pid yet: give it a moment before concluding "not running".
for i in 1 2 3 4 5 6 7 8 9 10; do [ -f "$P" ] || [ -f "$X" ] && break; sleep 0.5; done
PID=$(cat "$P" 2>/dev/null || echo 0)
if [ "$PID" = 0 ] || ! alive; then echo "not running"; exit 0; fi
kill -TERM -- "-$PID" 2>/dev/null || kill -TERM "$PID" 2>/dev/null
for i in 1 2 3 4 5 6 7 8; do alive || break; sleep 1; done
if alive; then kill -KILL -- "-$PID" 2>/dev/null || kill -KILL "$PID" 2>/dev/null; echo "killed"; else echo "stopped"; fi
`);
}

/** One-shot (non-detached) tool call with argv from the same encoding, e.g. --probe / --dry-run / --version. */
export function buildOnceProgram({ argvB64, wantStdin = false, nonce = "" }) {
  const TX = exitToken(nonce);
  return wrap(`
${wantStdin ? READ_SECRETS : ""}
${PATH_LINE}
BIN=$(command -v tool-eval-bench) || { echo "tool-eval-bench is not installed"; echo "${TX}127"; exit 0; }
mapfile -d '' -t ARGS < <(printf %s '${argvB64}' | base64 -d)
${EXPAND_HOME}
mkdir -p "${WORK_DIR}" && cd "${WORK_DIR}" || exit 1
timeout 90 "$BIN" "\${ARGS[@]}" 2>&1 < /dev/null
echo "${TX}$?"
`);
}

/** Is the tool installed, which version, and what could install it? Key=value lines. */
export function buildStatusProgram() {
  return wrap(`
${PATH_LINE}
BIN=$(command -v tool-eval-bench); echo "BIN=\${BIN:-}"
if [ -n "$BIN" ]; then
  echo "VERSION=$(timeout 20 "$BIN" --version 2>&1 | head -n 1)"
  TOOL_PY=""
  REAL_BIN=$(realpath "$BIN" 2>/dev/null || readlink -f "$BIN" 2>/dev/null || printf '%s' "$BIN")
  BIN_DIR=$(dirname "$REAL_BIN")
  for cand in "$BIN_DIR/python3" "$BIN_DIR/python" "$BIN_DIR/python.exe"; do
    if [ -x "$cand" ]; then TOOL_PY="$cand"; break; fi
  done
  if [ -z "$TOOL_PY" ]; then
    SHEBANG=$(head -n 1 "$BIN" 2>/dev/null || true)
    case "$SHEBANG" in '#!'*)
      CAND=\${SHEBANG#\\#!}
      CAND=\${CAND# }
      CAND=\${CAND%% *}
      case "$CAND" in */python*|*python*.exe) [ -x "$CAND" ] && TOOL_PY="$CAND" ;; esac
    ;; esac
  fi
  if [ -n "$TOOL_PY" ]; then
    "$TOOL_PY" - <<'PY' 2>/dev/null || true
import importlib.metadata, json, subprocess, urllib.parse
try:
    d = importlib.metadata.distribution("tool-eval-bench")
    raw = d.read_text("direct_url.json")
    if raw:
        info = json.loads(raw)
        cid = (info.get("vcs_info") or {}).get("commit_id")
        if cid:
            print("COMMIT=" + str(cid))
        elif isinstance(info.get("url"), str) and info["url"].startswith("file://"):
            p = urllib.parse.unquote(urllib.parse.urlparse(info["url"]).path)
            out = subprocess.check_output(["git", "-C", p, "rev-parse", "HEAD"], text=True, stderr=subprocess.DEVNULL).strip()
            if out:
                print("COMMIT=" + out)
except Exception:
    pass
PY
  fi
fi
echo "UV=$(command -v uv || true)"
echo "PYTHON=$(command -v python3 || true)"
if command -v python3 >/dev/null 2>&1; then echo "PYTHON_VERSION=$(python3 --version 2>&1)"; fi
echo "WORKDIR=${WORK_DIR}"
`);
}

/** The pinned v3.2.0 commit on GitHub, read from the Spark (it has the internet access the install needs). */
export function buildUpdateCheckProgram() {
  return wrap(`
if command -v python3 >/dev/null 2>&1; then
python3 - <<'PY'
import json, urllib.request
req = urllib.request.Request(
    "https://api.github.com/repos/SeraphimSerapis/tool-eval-bench/commits/v3.2.0",
    headers={"User-Agent": "sparkdash", "Accept": "application/vnd.github+json"},
)
try:
    with urllib.request.urlopen(req, timeout=15) as r:
        d = json.load(r)
    print("LATEST=" + str(d.get("sha", "")))
    print("LATEST_DATE=" + str(((d.get("commit") or {}).get("committer") or {}).get("date", "")))
except Exception as e:
    print("ERROR=" + str(e)[:200])
PY
else
  echo "ERROR=python3 is not installed on this Spark"
fi
`);
}

/** Pinned release. `uv tool upgrade` would follow git HEAD and leave this panel behind the CLI. */
export const TEB_VERSION = "v3.2.0";
export const INSTALL_SOURCE = `git+https://github.com/SeraphimSerapis/tool-eval-bench.git@${TEB_VERSION}`;
export const ALLOWED_EXTRAS = ["perf", "hf"];
/** The workbench panel needs Starlette. Always installed; perf and hf stay optional. */
const REQUIRED_EXTRAS = ["web"];
/** Loopback port of `tool-eval-bench serve` on the Spark. Not 8765, which a manual serve may already hold. */
export const TEB_UI_PORT = 18765;

/** The install / upgrade command line, shown to the user before they confirm. */
export function installCommandLine({ extras = [], upgrade = false } = {}) {
  const ex = [...REQUIRED_EXTRAS, ...extras.filter((e) => ALLOWED_EXTRAS.includes(e))];
  const target = `tool-eval-bench[${ex.join(",")}] @ ${INSTALL_SOURCE}`;
  // Upgrade is the same pinned reinstall. A floating `uv tool upgrade` would leave v3.2.0.
  void upgrade;
  return `uv tool install --force "${target}"`;
}

export function buildInstallProgram({ extras = [], upgrade = false, nonce = "" } = {}) {
  const TX = exitToken(nonce);
  const cmd = installCommandLine({ extras, upgrade });
  return wrap(`
${PATH_LINE}
command -v uv >/dev/null 2>&1 || { echo "[sparkdash] uv is not installed on this Spark."; echo "[sparkdash] Install it first (https://docs.astral.sh/uv/), then retry."; echo "${TX}127"; exit 0; }
echo "[sparkdash] $ ${cmd.replace(/"/g, '\\"')}"
{ ${cmd}; } 2>&1 < /dev/null
echo "${TX}$?"
`);
}

/** Print the result file (size-guarded) so the server can read it. */
export function buildReadResultProgram({ runId, maxBytes = 30 * 1024 * 1024 }) {
  return wrap(`
R="${RUN_ROOT}/${runId}/result.json"
[ -f "$R" ] || { echo "__NORESULT__"; exit 0; }
SZ=$(wc -c < "$R")
[ "$SZ" -le ${maxBytes} ] || { echo "__TOOBIG__$SZ"; exit 0; }
cat "$R"
`);
}

export function buildDeleteRunProgram({ runId }) {
  return wrap(`rm -rf "${RUN_ROOT}/${runId}"; echo ok`);
}

/** Is a run still alive, and how did it end? Prints ALIVE or EXIT=<code> (or GONE). */
export function buildCheckProgram({ runId }) {
  return wrap(`
${dirs(runId)}
${HELPERS}
[ -d "$RD" ] || { echo GONE; exit 0; }
if [ "$PID" != 0 ] && alive; then echo ALIVE; else echo "EXIT=$(cat "$X" 2>/dev/null || echo -1)"; fi
`);
}

/**
 * Start (or reuse) `tool-eval-bench serve` in the tool's work directory and print PORT and TOKEN.
 * The process title marker `sparkdash-teb-ui` is how a later call tells its own server from a
 * recycled pid. The token file is mode 600 and is never placed on a command line.
 */
export function buildEnsureUiProgram() {
  return wrap(`
${PATH_LINE}
WD="${WORK_DIR}"
PORT=${TEB_UI_PORT}
mkdir -p "$WD" || exit 1
TOKEN="$WD/serve.token"
PIDF="$WD/serve.pid"
LOG="$WD/serve.log"
ours() {
  [ -r "/proc/$1/cmdline" ] || return 1
  tr '\\0' ' ' < "/proc/$1/cmdline" 2>/dev/null | grep -q tool-eval-bench
}
listening() {
  python3 - "$PORT" <<'PY'
import sys, urllib.request
try:
    urllib.request.urlopen("http://127.0.0.1:%s/static/styles.css" % sys.argv[1], timeout=2).read(1)
except Exception:
    sys.exit(1)
PY
}
token_from_log() {
  python3 - "$LOG" <<'PY'
import re, sys
try:
    text = open(sys.argv[1], errors="replace").read()
except OSError:
    sys.exit(0)
text = re.sub(r"\x1b\[[0-9;]*m", "", text)
found = re.findall(r"[?&]token=([A-Za-z0-9_\-]+)", text)
print(found[-1] if found else "")
PY
}
if [ -s "$TOKEN" ] && [ -f "$PIDF" ]; then
  PID=$(cat "$PIDF" 2>/dev/null || echo 0)
  if [ "$PID" != 0 ] && kill -0 "$PID" 2>/dev/null && ours "$PID" && listening; then
    echo "PORT=$PORT"
    echo "TOKEN=$(cat "$TOKEN")"
    exit 0
  fi
fi
BIN=$(command -v tool-eval-bench) || { echo "ERROR=tool-eval-bench is not installed. Use Install the workbench on the Workbench tab."; exit 1; }
rm -f "$TOKEN" "$PIDF"
: > "$LOG"
cd "$WD" || exit 1
# setsid so this short script exiting does not hang up the server.
setsid "$BIN" serve --serve-host 127.0.0.1 --serve-port "$PORT" >> "$LOG" 2>&1 < /dev/null &
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40 41 42 43 44 45 46 47 48 49 50 51 52 53 54 55 56 57 58 59 60; do
  GOT=$(token_from_log)
  if [ -n "$GOT" ] && listening; then
    umask 077
    printf '%s' "$GOT" > "$TOKEN"
    python3 - "$PORT" "$PIDF" <<'PY'
import os, sys
port, pid_path = int(sys.argv[1]), sys.argv[2]
want = f"{port:04X}"
inodes = set()
for line in open("/proc/net/tcp", errors="replace"):
    parts = line.split()
    if len(parts) < 10 or parts[3] != "0A":
        continue
    if parts[1].rsplit(":", 1)[-1].upper() == want:
        inodes.add(parts[9])
for pid in os.listdir("/proc"):
    if not pid.isdigit():
        continue
    fd = f"/proc/{pid}/fd"
    try:
        names = os.listdir(fd)
    except OSError:
        continue
    for name in names:
        try:
            target = os.readlink(f"{fd}/{name}")
        except OSError:
            continue
        if target.startswith("socket:[") and target[8:-1] in inodes:
            cmd = open(f"/proc/{pid}/cmdline", "rb").read()
            if b"tool-eval-bench" in cmd:
                open(pid_path, "w").write(pid)
                sys.exit(0)
PY
    echo "PORT=$PORT"
    echo "TOKEN=$GOT"
    exit 0
  fi
  sleep 0.5
done
echo "ERROR=$(tail -n 8 "$LOG" 2>/dev/null | tr '\\n' ' ' | cut -c1-400)"
exit 1
`);
}

/** PORT and TOKEN lines from buildEnsureUiProgram, or an error. */
export function parseUiReady(output) {
  const kv = {};
  for (const line of String(output || "").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  const port = Number(kv.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !kv.TOKEN) {
    return { ok: false, error: kv.ERROR || "The Tool Eval Bench UI did not start" };
  }
  return { ok: true, port, token: kv.TOKEN };
}
