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

// The query with its arguments cut off: `ffmpeg -i x` is still looking for
// `ffmpeg`, and matching the whole line against a command name would find
// nothing at all the moment someone types a space.
function commandWord(query) {
  return String(query || "").trim().split(/\s+/)[0] || ""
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
  if (selected) {
    var rest = String(query || "").trim().split(/\s+/).slice(1).join(" ")
    return rest ? selected + " " + rest : selected
  }
  return String(query || "").trim()
}

// Through `sh -c` so a Run box behaves like one: `~`, quotes, pipes and
// redirections all mean what they look like they mean. Through `uwsm-app`
// where it exists so the process lands in the session's app slice and does
// not die with the shell that spawned it.
function launchCommand(text, uwsmAvailable) {
  var line = String(text || "").trim()
  if (!line) return null
  var inner = ["sh", "-c", line]
  return uwsmAvailable ? ["uwsm-app", "--"].concat(inner) : inner
}

function uwsmCheckCommand() {
  return ["sh", "-c", "command -v uwsm-app >/dev/null && echo yes || echo no"]
}
