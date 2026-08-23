// Checks for SuperRun.js: the PATH scan, the ranking, and what Enter runs.
//
// Run with `node test_superrun.js`. No compositor, no shell, no PATH of its
// own — every one of these is a pure function fed a list.
//
// `.pragma library` is a QML directive rather than JavaScript, so it is
// stripped before eval. It has to be in the file: without it each importing
// QML file gets its own copy of the module.

const assert = require("assert")
const fs = require("fs")

eval(fs.readFileSync(__dirname + "/SuperRun.js", "utf8").replace(/^\.pragma .*$/gm, ""))

let passed = 0
function check(name, run) {
  try {
    run()
    passed++
  } catch (error) {
    console.error("FAIL " + name + "\n  " + error.message)
    process.exitCode = 1
  }
}

// ----------------------------------------------------------- the scan

check("the scan asks for executables and nothing else", () => {
  const command = commandListCommand()
  const script = command[2]
  assert.strictEqual(command[0], "sh")
  assert.ok(script.indexOf("-executable") > 0, "a file that cannot run is not a command")
  assert.ok(script.indexOf("find -L") > 0, "a symlinked binary is still a binary")
  assert.ok(script.indexOf("-maxdepth 1") > 0, "PATH is not searched recursively")
  assert.ok(script.indexOf("sort -u") > 0, "the same name twice on PATH is one command")
  assert.ok(script.indexOf("compgen") < 0,
    "builtins and aliases cannot be launched, so they are not offered")
})

check("the scan carries no path of its own", () => {
  // PATH is read from the environment by the shell that runs it, so nothing
  // here interpolates a directory into the script.
  assert.strictEqual(commandListCommand().length, 3)
})

check("blank lines in the answer are not commands", () => {
  assert.deepStrictEqual(parseCommands("code\n\n  ffmpeg  \n\n"), ["code", "ffmpeg"])
  assert.deepStrictEqual(parseCommands(""), [])
  assert.deepStrictEqual(parseCommands(null), [])
})

// ------------------------------------------------------------ ranking

const LIST = ["code", "codium", "ffmpeg", "ffplay", "gtk3-demo", "node", "nodejs", "vim", "nvim"]

check("an exact name wins, then a prefix, then a substring", () => {
  assert.deepStrictEqual(filterCommands(LIST, "node", 3), ["node", "nodejs"])
  assert.strictEqual(filterCommands(LIST, "vim")[0], "vim", "exact beats the longer nvim")
  assert.strictEqual(filterCommands(LIST, "co")[0], "code", "shorter prefix first")
})

check("the letters in order find a name they are not adjacent in", () => {
  assert.deepStrictEqual(filterCommands(LIST, "gtk3d"), ["gtk3-demo"])
  assert.deepStrictEqual(filterCommands(LIST, "zzz"), [], "letters that are not there find nothing")
})

check("a prefix always outranks a subsequence, whatever the lengths", () => {
  const list = ["a-very-long-prefixed-name", "xaxnxaxmxex"]
  assert.strictEqual(filterCommands(list, "a-very")[0], "a-very-long-prefixed-name")
})

check("case is not a filter", () => {
  assert.deepStrictEqual(filterCommands(["Discord", "code"], "disc"), ["Discord"])
  assert.deepStrictEqual(filterCommands(["Discord"], "DISCORD"), ["Discord"])
})

check("an empty query lists everything, alphabetically", () => {
  // Ranking by length with nothing typed puts `w`, `[` and `du` at the top of
  // an untouched list: true, and useless as a first impression.
  const all = filterCommands(LIST, "")
  assert.strictEqual(all.length, LIST.length)
  assert.deepStrictEqual(all.slice(0, 3), ["code", "codium", "ffmpeg"])
})

check("the row cap is a cap on rows, not on matching", () => {
  const many = []
  for (let i = 0; i < 5000; i++) many.push("cmd" + i)
  assert.strictEqual(filterCommands(many, "cmd", 300).length, 300)
  assert.strictEqual(filterCommands(many, "cmd").length, 5000, "no cap asked, none applied")
})

check("arguments do not stop the command from matching", () => {
  // The bug this prevents: matching the whole line means the list empties the
  // moment anyone types a space, which is exactly when they need it most.
  assert.strictEqual(commandWord("ffmpeg -i in.mp4 out.mkv"), "ffmpeg")
  assert.strictEqual(commandWord("   "), "")
  assert.deepStrictEqual(filterCommands(LIST, "ffm -i x"), ["ffmpeg"])
})

// ----------------------------------------------------------- launching

check("Enter runs the highlighted row, keeping the arguments typed after it", () => {
  assert.strictEqual(commandToRun("ffm -i a.mp4", "ffmpeg"), "ffmpeg -i a.mp4")
  assert.strictEqual(commandToRun("ffm", "ffmpeg"), "ffmpeg")
  assert.strictEqual(commandToRun("  ffm   -i  a  ", "ffmpeg"), "ffmpeg -i a")
})

check("Enter with nothing highlighted runs the line as typed", () => {
  // fzf's `--print-query | tail -1`, which is what the keybinding this grew
  // out of relied on: no command is named `code ~/notes`, so the line itself
  // has to be the command or nothing useful happens.
  assert.strictEqual(commandToRun("code ~/notes", ""), "code ~/notes")
  assert.strictEqual(commandToRun("  spaced  ", ""), "spaced")
})

check("the command runs through a shell, in the session's app slice", () => {
  assert.deepStrictEqual(launchCommand("code ~/notes", true),
    ["uwsm-app", "--", "sh", "-c", "code ~/notes"])
  assert.deepStrictEqual(launchCommand("code ~/notes", false),
    ["sh", "-c", "code ~/notes"],
    "a machine without uwsm still launches")
})

check("an empty line launches nothing at all", () => {
  assert.strictEqual(launchCommand("", true), null)
  assert.strictEqual(launchCommand("   ", true), null)
  assert.strictEqual(launchCommand(null, true), null)
})

// ------------------------------------------------------- the terminal prefix

check("a leading ! is a request, not part of the command", () => {
  const parsed = parseQuery("!htop -d 5")
  assert.strictEqual(parsed.terminal, true)
  assert.strictEqual(parsed.body, "htop -d 5")
  assert.strictEqual(parsed.word, "htop")
  assert.strictEqual(parsed.rest, "-d 5")
})

check("! does not hide the command from the list", () => {
  const list = ["htop", "hotplug-topo", "top", "ls"]
  assert.deepStrictEqual(filterCommands(list, "!htop", 9), filterCommands(list, "htop", 9))
  assert.deepStrictEqual(filterCommands(list, "!htop", 9), ["htop", "hotplug-topo"])
  assert.strictEqual(commandWord("!  htop -d 5"), "htop")
})

check("! survives completion, or Tab would turn a terminal run into a silent one", () => {
  assert.strictEqual(commandToRun("!hto", "htop"), "!htop")
  assert.strictEqual(commandToRun("!hto -d 5", "htop"), "!htop -d 5")
  assert.strictEqual(commandToRun("hto", "htop"), "htop")
  assert.strictEqual(commandToRun("!", ""), "")
})

check("! launches through a terminal, and without it nothing changes", () => {
  const plain = launchCommand("htop", false)
  assert.deepStrictEqual(plain, ["sh", "-c", "htop"])

  const script = launchCommand("!htop", false)
  assert.strictEqual(script[0], "sh")
  assert.ok(script[2].indexOf("$TERMINAL") > 0, "the user's terminal is asked for first")
  assert.ok(script[2].indexOf("xdg-terminal-exec") > 0, "then the desktop's own answer")
  assert.ok(script[4].indexOf("htop") === 0, "the command runs first and unwrapped")
})

check("the two terminal argument forms do not get swapped", () => {
  const script = launchCommand("!htop", false)[2]
  // `xdg-terminal-exec -e sh -c …` opens a terminal running a command called
  // `-e`, so the case arm that keeps them apart has to be there.
  assert.ok(/\*xdg-terminal-exec\)\s*exec "\$t" -- sh -c/.test(script),
    "xdg-terminal-exec takes the command after --")
  assert.ok(/\*\)\s*exec "\$t" -e sh -c/.test(script),
    "every other terminal takes it after -e")
})

check("the terminal is held open, because a fast failure is the point", () => {
  const inner = launchCommand("!nosuch", false)[4]
  assert.ok(inner.indexOf("$?") > 0, "the exit code is shown")
  assert.ok(inner.indexOf("read -r _") > 0, "and the window waits before closing")
})

check("uwsm still wraps whichever of the two it is", () => {
  assert.deepStrictEqual(launchCommand("htop", true).slice(0, 2), ["uwsm-app", "--"])
  assert.deepStrictEqual(launchCommand("!htop", true).slice(0, 2), ["uwsm-app", "--"])
})

// ---------------------------------------------------------- the preflight

check("the preflight asks about the command, not the whole line", () => {
  const command = preflightCommand("ffmpeg -i in.mp4 out.mkv")
  assert.strictEqual(command[command.length - 1], "ffmpeg")
  assert.strictEqual(preflightCommand("!htop")[preflightCommand("!htop").length - 1], "htop")
})

check("the preflight declines to guess", () => {
  // Every one of these is a name the shell has to build before it exists, and
  // a wrong answer here refuses a launch that would have worked.
  for (const query of ["", "   ", "$(which ls)", "`ls`", "'my app'", "\"x\"", "foo*", "a|b"])
    assert.strictEqual(preflightCommand(query), null, JSON.stringify(query))
})

check("each preflight code says something a person can act on", () => {
  assert.strictEqual(preflightMessage(PREFLIGHT_MISSING, "nope"), "nope: not on PATH")
  assert.strictEqual(preflightMessage(PREFLIGHT_NO_FILE, "~/a.AppImage"), "~/a.AppImage: no such file")
  assert.ok(preflightMessage(PREFLIGHT_NOT_EXEC, "~/a.AppImage").indexOf("chmod +x") > 0)
  // An unknown code has no opinion, and the caller launches anyway.
  assert.strictEqual(preflightMessage(1, "ls"), null)
  assert.strictEqual(preflightMessage(0, "ls"), null)
})

check("the preflight script expands ~ itself", () => {
  const script = preflightCommand("~/Apps/x.AppImage")[2]
  assert.ok(script.indexOf("$HOME") > 0, "a path the shell never saw needs ~ resolved here")
  assert.ok(script.indexOf("eval") < 0, "and not by running the line a second time")
})

check("nothing privileged is ever built here", () => {
  const text = fs.readFileSync(__dirname + "/SuperRun.js", "utf8")
    + fs.readFileSync(__dirname + "/SuperRun.qml", "utf8")
  assert.ok(text.indexOf("sudo") < 0 && text.indexOf("pkexec") < 0, "no privilege boundary")
})

check("the manifest describes the plugin that is here", () => {
  const manifest = JSON.parse(fs.readFileSync(__dirname + "/manifest.json", "utf8"))
  assert.deepStrictEqual(manifest.kinds, ["overlay"])
  assert.strictEqual(manifest.entryPoints.overlay, "SuperRun.qml")
  assert.ok(fs.existsSync(__dirname + "/" + manifest.entryPoints.overlay))
  assert.strictEqual(manifest.id, "avila.superrun")
})

console.log(passed + " checks passed")
