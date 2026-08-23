.pragma library

// Everything in SuperRun that can be decided without a screen: what counts as
// a command, how a query is scored against one, and what actually gets
// executed. Kept out of the QML so `node test_superrun.js` can run all of it
// with no compositor, no shell and no PATH of its own.

// ------------------------------------------------------------- the list

// A PATH scan rather than bash's `compgen -c`. `compgen` also answers with
// builtins, aliases and functions, none of which can be launched as a
// process — offering them means offering rows that do nothing when chosen.
//
// `find -L` so a symlinked binary counts as one, `-executable` so a broken
// symlink does not, and `sort -u` because the same name in two PATH entries
// is one command with a shadow, not two commands.
function commandListCommand() {
  return ["sh", "-c",
    'IFS=:; for d in $PATH; do ' +
    '[ -d "$d" ] || continue; ' +
    'find -L "$d" -maxdepth 1 -type f -executable -printf "%f\\n" 2>/dev/null; ' +
    'done | sort -u']
}

function parseCommands(text) {
  var out = []
  if (!text) return out
  var lines = String(text).split("\n")
  for (var i = 0; i < lines.length; i++) {
    var name = lines[i].trim()
    if (name) out.push(name)
  }
  return out
}

// ------------------------------------------------------------- matching
//
// Lower is better, and the bands never overlap: an exact match always beats
// every prefix, a prefix always beats every substring, and a substring always
// beats a subsequence. Within a band the shorter name wins, because a short
// name that contains the query is more likely to be the thing meant than a
// long one that merely happens to.

var SCORE_EXACT = 0
var SCORE_PREFIX = 1000
var SCORE_SUBSTRING = 100000
var SCORE_SUBSEQUENCE = 10000000

function score(name, query) {
  // Nothing typed yet: every command ties, and the tie-break sorts them by
  // name. Ranking by length here would fill the top of an untouched list with
  // `w`, `[` and `du` — true, and useless as a first impression.
  if (!query) return SCORE_EXACT
  var haystack = name.toLowerCase()
  var needle = query.toLowerCase()

  if (haystack === needle) return SCORE_EXACT
  if (haystack.indexOf(needle) === 0) return SCORE_PREFIX + name.length

  var at = haystack.indexOf(needle)
  if (at > 0) return SCORE_SUBSTRING + at * 100 + name.length

  // Subsequence: the letters in order but not adjacent, which is what makes
  // `gtk3d` find `gtk3-demo`. The gaps are the cost, so the tightest spread
  // of the same letters ranks first.
  var gaps = 0
  var last = -1
  for (var i = 0; i < needle.length; i++) {
    var found = haystack.indexOf(needle.charAt(i), last + 1)
    if (found < 0) return null
    if (last >= 0) gaps += found - last - 1
    last = found
  }
  return SCORE_SUBSEQUENCE + gaps * 100 + name.length
}

// A typed line taken apart once, because every other function here wants a
// different piece of it: the leading `!`, the command name on its own, and the
// arguments after it.
//
// `!` asks for a terminal. A command that prints, asks or fails is invisible
// when it is launched detached — no tty, no output, no password prompt, no
// exit code — so there has to be a way to say "give this one a window".
var TERMINAL_PREFIX = "!"

function parseQuery(query) {
  var raw = String(query || "").trim()
  var terminal = raw.charAt(0) === TERMINAL_PREFIX
  var body = terminal ? raw.slice(1).replace(/^\s+/, "") : raw
  var parts = body ? body.split(/\s+/) : []
  return {
    terminal: terminal,
    body: body,
    word: parts[0] || "",
    rest: parts.slice(1).join(" ")
  }
}

// The query with its arguments cut off: `ffmpeg -i x` is still looking for
// `ffmpeg`, and matching the whole line against a command name would find
// nothing at all the moment someone types a space. The `!` goes too, so
// `!htop` still finds `htop`.
function commandWord(query) {
  return parseQuery(query).word
}

function filterCommands(commands, query, limit) {
  var word = commandWord(query)
  var scored = []
  for (var i = 0; i < commands.length; i++) {
    var value = score(commands[i], word)
    if (value === null) continue
    scored.push({ name: commands[i], score: value })
  }

  scored.sort(function(a, b) {
    if (a.score !== b.score) return a.score - b.score
    return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0)
  })

  var out = []
  var max = limit || scored.length
  for (var j = 0; j < scored.length && out.length < max; j++) out.push(scored[j].name)
  return out
}

// ------------------------------------------------------------ launching

// What Enter runs. The rule is fzf's `--print-query | tail -1`, which is what
// the keybinding this grew out of used: the highlighted row if there is one,
// and otherwise exactly what was typed. That is what lets `code ~/notes` run
// at all — no command is named that, so nothing is highlighted, so the line
// itself is the command.
function commandToRun(query, selected) {
  var parsed = parseQuery(query)
  var line = parsed.body
  if (selected) line = parsed.rest ? selected + " " + parsed.rest : selected
  if (!line) return ""
  return parsed.terminal ? TERMINAL_PREFIX + line : line
}

// Through `sh -c` so a Run box behaves like one: `~`, quotes, pipes and
// redirections all mean what they look like they mean. Through `uwsm-app`
// where it exists so the process lands in the session's app slice and does
// not die with the shell that spawned it.
function launchCommand(text, uwsmAvailable) {
  var parsed = parseQuery(text)
  if (!parsed.body) return null
  var inner = parsed.terminal ? terminalArgv(parsed.body) : ["sh", "-c", parsed.body]
  return uwsmAvailable ? ["uwsm-app", "--"].concat(inner) : inner
}

// The terminal is chosen when the command runs, not here and not in a config
// file. $TERMINAL first, so setting it is all anyone has to do; then
// `xdg-terminal-exec`, which is what Omarchy points $TERMINAL at and the only
// one of these that asks the desktop which terminal the user actually picked;
// then the ones a machine is likely to have anyway.
//
// The two argument forms are not interchangeable: xdg-terminal-exec takes the
// command after `--`, everything else takes it after `-e`. Sending `-e` to
// xdg-terminal-exec opens a terminal running a command called `-e`.
//
// The window is held open after the command exits. A command that fails in a
// tenth of a second is the whole reason `!` exists, and a terminal that closed
// on exit would hide that failure exactly as thoroughly as no terminal at all.
function terminalArgv(line) {
  var script = line + '\nprintf "\\n[exit %s] press enter " "$?"\nread -r _'
  return ["sh", "-c",
    's="$1"; ' +
    'for t in "$TERMINAL" xdg-terminal-exec alacritty ghostty kitty foot wezterm xterm; do ' +
    '[ -n "$t" ] || continue; ' +
    'command -v "$t" >/dev/null 2>&1 || continue; ' +
    'case "$t" in ' +
    '*xdg-terminal-exec) exec "$t" -- sh -c "$s";; ' +
    '*) exec "$t" -e sh -c "$s";; ' +
    'esac; ' +
    'done; exit 127',
    "omarchy-superrun", script]
}

// ----------------------------------------------------------- the preflight
//
// `execDetached` has no exit code and nowhere to put one, so a command that
// does not exist dies with nobody watching: the panel closes, nothing opens,
// and it reads as a launcher that does not launch. This asks the one question
// that catches that — does the name resolve to something runnable — before the
// panel commits to closing.
//
// It is not a guarantee that the command will succeed. It is the difference
// between a wrong name and a silent one.

var PREFLIGHT_MISSING = 3   // a bare name, not on PATH
var PREFLIGHT_NO_FILE = 4   // a path, nothing there
var PREFLIGHT_NOT_EXEC = 5  // a path, there, not executable

function preflightCommand(text) {
  var word = parseQuery(text).word
  if (!word) return null
  // Anything the shell would have to expand, quote or glob before it knows the
  // name is left alone. Guessing wrong here refuses a launch that would have
  // worked, which is a worse failure than the silent one being fixed.
  if (/[$`'"\\*?\[\]{}()<>|&;]/.test(word)) return null
  return ["sh", "-c",
    'c="$1"; ' +
    'case "$c" in "~/"*) c="$HOME/${c#"~/"}";; esac; ' +
    'case "$c" in */*) ' +
    '[ -e "$c" ] || exit 4; [ -x "$c" ] || exit 5; exit 0;; ' +
    'esac; ' +
    'command -v "$c" >/dev/null 2>&1 || exit 3',
    "omarchy-superrun", word]
}

function preflightMessage(code, text) {
  var word = parseQuery(text).word
  if (!word) return null
  if (code === PREFLIGHT_MISSING) return word + ": not on PATH"
  if (code === PREFLIGHT_NO_FILE) return word + ": no such file"
  if (code === PREFLIGHT_NOT_EXEC) return word + ": not executable — chmod +x it"
  return null
}

function uwsmCheckCommand() {
  return ["sh", "-c", "command -v uwsm-app >/dev/null && echo yes || echo no"]
}
