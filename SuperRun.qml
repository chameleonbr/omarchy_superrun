// A Run box: type a command, press Enter, it runs.
//
// This is the keybinding it grew out of — `SUPER + R` opening a terminal that
// ran `compgen -c | fzf` — with the terminal taken out of the middle. There is
// no window to place, no window rule to write, no shell to spawn before you
// can type, and it wears the theme the rest of the shell is wearing.
//
// It deliberately does not do applications: `SUPER + SPACE` already lists
// those, with their names and icons. This lists what is on PATH, which is the
// half a launcher usually cannot reach.

import Quickshell
import Quickshell.Io
import Quickshell.Wayland
import QtQuick
import qs.Commons
import qs.Ui
import "SuperRun.js" as Run

Item {
  id: root

  property var shell: null
  property var manifest: null

  property bool opened: false
  property string filterText: ""
  property int selectedIndex: 0
  // Whether a row is highlighted at all. The top match is highlighted as soon
  // as there is one, the way fzf does it: typing four letters of a name and
  // pressing Enter has to run the command, not the four letters. Nothing is
  // highlighted only when nothing matches, and then Enter runs the line
  // verbatim — which is how a path or a one-off with no command of its own
  // still works.
  property bool cursorActive: false

  property var commands: []
  property bool uwsm: true

  // What the preflight found wrong with the last Enter. Set means the panel
  // stayed open on purpose: the command did not resolve, and closing on a
  // launch that never happened is the failure this exists to end.
  property string errorText: ""
  property string pendingLine: ""

  // The [menu] tokens, so a theme that styles the menu styles this too.
  property color background: Color.menu.background
  property color foreground: Color.menu.text
  property color border: Color.menu.border
  property var borderSpec: Border.surfaceSpec("menu", "border", border, Math.max(1, Style.space(2)))
  property color scrim: Color.menu.scrim
  property color selectedBackground: Color.menu.selectedBackground
  property color selectedText: Color.menu.selectedText
  property color errorForeground: Color.pick("menu.text-error", Color.urgent)
  readonly property int cornerRadius: Style.cornerRadius
  property string fontFamily: Style.font.menuFamily
  property int contentMargin: Style.spacing.panelPadding
  property int headerHeight: Math.max(Style.space(34), Style.font.title + Style.spacing.controlPaddingY * 2)
  property int contentSpacing: Style.spacing.md
  property int cardWidth: Math.min(Style.space(720), panel.width - Style.gapsOut * 2)
  property int cardHeight: Math.min(Style.space(460), panel.height - Style.gapsOut * 2)
  property int rowHeight: Math.max(Style.space(32), Style.font.body + Style.spacing.rowPaddingX)

  // A cap on rows, not on matches: past a few hundred the list is scrolled
  // past rather than read, and building it costs more than it tells anyone.
  readonly property int rowLimit: 300

  function open(payloadJson) {
    root.opened = true
    root.filterText = ""
    root.selectedIndex = 0
    root.errorText = ""
    root.pendingLine = ""
    root.rebuildDisplay()
    // The list is scanned on open rather than kept: PATH changes when
    // something is installed, and a launcher that has not noticed is worse
    // than one that takes a moment.
    scan.running = true
    Qt.callLater(function() { keyCatcher.forceActiveFocus() })
  }

  function close() {
    root.opened = false
  }

  function dismiss() {
    root.opened = false
    if (root.shell && typeof root.shell.hide === "function")
      root.shell.hide((root.manifest && root.manifest.id) || "avila.superrun")
  }

  function toggle() {
    if (root.opened) root.dismiss()
    else root.open("{}")
  }

  function rebuildDisplay() {
    var out = Run.filterCommands(root.commands, root.filterText, root.rowLimit)

    displayModel.clear()
    for (var i = 0; i < out.length; i++) displayModel.append({ name: out[i] })

    if (displayModel.count === 0) {
      root.selectedIndex = 0
    } else if (root.selectedIndex >= displayModel.count) {
      root.selectedIndex = displayModel.count - 1
    }
    root.cursorActive = displayModel.count > 0

    Qt.callLater(function() {
      if (displayModel.count > 0) resultList.positionViewAtIndex(root.selectedIndex, ListView.Contain)
    })
  }

  function select(delta) {
    if (displayModel.count === 0) return
    if (!root.cursorActive) {
      root.cursorActive = true
      root.selectedIndex = delta < 0 ? displayModel.count - 1 : 0
    } else {
      root.selectedIndex = (root.selectedIndex + delta + displayModel.count) % displayModel.count
    }
    resultList.positionViewAtIndex(root.selectedIndex, ListView.Contain)
  }

  function setFilter(nextFilter) {
    root.filterText = nextFilter
    // The complaint was about a line that no longer exists.
    root.errorText = ""
    // Back to the top match on every keystroke: the list under the cursor has
    // just changed, so keeping the old row number would leave the highlight on
    // something nobody chose.
    root.selectedIndex = 0
    root.rebuildDisplay()
  }

  function activateIndex(index) {
    if (index < 0 || index >= displayModel.count) return
    root.run(Run.commandToRun(root.filterText, displayModel.get(index).name))
  }

  function activateTyped() {
    root.run(Run.commandToRun(root.filterText, ""))
  }

  function run(line) {
    if (!Run.launchCommand(line, root.uwsm)) return
    var check = Run.preflightCommand(line)
    // Nothing worth checking — a quoted or expanded name — so it goes straight
    // out, the way everything did before this check existed.
    if (!check) { root.launch(line); return }
    root.pendingLine = line
    preflight.running = false
    preflight.command = check
    preflight.running = true
  }

  function launch(line) {
    var command = Run.launchCommand(line, root.uwsm)
    if (!command) return
    root.errorText = ""
    root.dismiss()
    Quickshell.execDetached(command)
  }

  ListModel { id: displayModel }

  Process {
    id: scan
    command: Run.commandListCommand()
    stdout: StdioCollector { id: scanned }
    onExited: function(code) {
      if (code !== 0) return
      root.commands = Run.parseCommands(scanned.text)
      if (root.opened) root.rebuildDisplay()
    }
  }

  Process {
    id: preflight
    onExited: function(code) {
      var line = root.pendingLine
      root.pendingLine = ""
      // The panel is already gone, or the query moved on while this ran.
      if (!line || !root.opened) return
      if (code === 0) { root.launch(line); return }
      root.errorText = Run.preflightMessage(code, line) || ""
      // Nothing recognisable came back, so this check has no opinion and must
      // not be the reason a command did not run.
      if (!root.errorText) root.launch(line)
    }
  }

  Process {
    id: uwsmCheck
    command: Run.uwsmCheckCommand()
    running: true
    stdout: SplitParser {
      onRead: function(line) { root.uwsm = line.trim() === "yes" }
    }
  }

  PanelWindow {
    id: panel
    visible: root.opened
    anchors { top: true; bottom: true; left: true; right: true }
    color: "transparent"
    WlrLayershell.namespace: "omarchy-superrun"
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.keyboardFocus: WlrKeyboardFocus.Exclusive
    exclusionMode: ExclusionMode.Ignore

    Rectangle {
      anchors.fill: parent
      color: root.scrim
    }

    MouseArea {
      anchors.fill: parent
      onClicked: root.dismiss()
    }

    BorderSurface {
      id: card
      width: root.cardWidth
      height: root.cardHeight
      radius: root.cornerRadius
      anchors.centerIn: parent
      color: root.background
      borderSpec: root.borderSpec
      padding: root.contentMargin

      MouseArea { anchors.fill: parent; onClicked: {} }

      Item {
        id: keyCatcher
        anchors.fill: parent
        focus: true

        Keys.priority: Keys.BeforeItem
        Keys.onPressed: function(event) {
          if (event.key === Qt.Key_Escape) {
            if (root.filterText) root.setFilter("")
            else root.dismiss()
            event.accepted = true
          } else if (Util.editsFilter(event, root.filterText)) {
            root.setFilter(Util.editedFilter(event, root.filterText))
            event.accepted = true
          } else if (event.key === Qt.Key_Up) {
            root.select(-1)
            event.accepted = true
          } else if (event.key === Qt.Key_Down) {
            root.select(1)
            event.accepted = true
          } else if (event.key === Qt.Key_Tab) {
            // Tab completes to the best match without running it, which is
            // how you check what you are about to launch.
            if (displayModel.count > 0) {
              root.cursorActive = true
              root.selectedIndex = 0
              root.filterText = Run.commandToRun(root.filterText, displayModel.get(0).name)
            }
            event.accepted = true
          } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
            if (root.cursorActive) root.activateIndex(root.selectedIndex)
            else root.activateTyped()
            event.accepted = true
          } else if (event.text && event.text.length === 1
            && event.text.charCodeAt(0) >= 32 && event.text.charCodeAt(0) !== 127) {
            root.setFilter(root.filterText + event.text)
            event.accepted = true
          }
        }
      }

      Column {
        anchors.fill: parent
        anchors.topMargin: card.contentTopInset
        anchors.rightMargin: card.contentRightInset
        anchors.bottomMargin: card.contentBottomInset
        anchors.leftMargin: card.contentLeftInset
        spacing: root.contentSpacing

        Item {
          width: parent.width
          height: root.headerHeight

          Text {
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            // Plain: what is drawn here is what the user typed.
            textFormat: Text.PlainText
            text: root.filterText || "Run…   (! runs it in a terminal)"
            color: root.foreground
            opacity: root.filterText ? 1 : 0.58
            font.family: root.fontFamily
            font.pixelSize: Style.font.heading
            elide: Text.ElideRight
          }
        }

        // Only present when there is something to say. A Column gives no
        // spacing to an invisible child, so the list below gets the room back.
        Text {
          id: errorRow
          width: parent.width
          visible: root.errorText !== ""
          textFormat: Text.PlainText
          text: root.errorText
          color: root.errorForeground
          font.family: root.fontFamily
          font.pixelSize: Style.font.body
          elide: Text.ElideRight
        }

        Item {
          width: parent.width
          height: parent.height - root.headerHeight - root.contentSpacing
            - (errorRow.visible ? errorRow.height + root.contentSpacing : 0)

          ListView {
            id: resultList
            anchors.fill: parent
            model: displayModel
            clip: true
            boundsBehavior: Flickable.StopAtBounds

            delegate: Rectangle {
              required property int index
              required property string name

              readonly property bool hasCursor: root.cursorActive && index === root.selectedIndex

              width: resultList.width
              height: root.rowHeight
              radius: root.cornerRadius
              color: hasCursor ? root.selectedBackground : "transparent"

              Text {
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.leftMargin: Style.spacing.rowPaddingX
                anchors.rightMargin: Style.spacing.rowPaddingX
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: parent.name
                color: parent.hasCursor ? root.selectedText : root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.body
                elide: Text.ElideRight
              }

              MouseArea {
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onContainsMouseChanged: if (containsMouse) {
                  root.cursorActive = true
                  root.selectedIndex = index
                }
                onClicked: {
                  root.cursorActive = true
                  root.selectedIndex = index
                  root.activateIndex(index)
                }
              }
            }
          }

          Text {
            anchors.centerIn: parent
            // Not shown next to a refusal: "Enter runs it as typed" is the
            // opposite of what just happened.
            visible: displayModel.count === 0 && root.filterText !== "" && root.errorText === ""
            textFormat: Text.PlainText
            // Not an error: nothing on PATH is named that, and Enter will run
            // the line anyway. Saying so is the difference between a dead end
            // and a prompt.
            text: "Nothing on PATH matches — Enter runs it as typed"
            color: root.foreground
            opacity: 0.7
            font.family: root.fontFamily
            font.pixelSize: Style.font.body
          }
        }
      }
    }
  }
}
