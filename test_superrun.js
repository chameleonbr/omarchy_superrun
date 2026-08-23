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
