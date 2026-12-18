// Portfolio Tracker, as an application: the program inside Portfolio Tracker.app.
// It starts the server quietly, opens the app in the browser, and stays open (its Dock icon lit)
// for as long as the server runs. The server stops by itself a few seconds after the last
// Portfolio Tracker tab is closed (AUTO_STOP in server.mjs), and this then quits with it.
//   Clicking the Dock icon while it is open: another tab.
//   Quitting it from the Dock: stops the server.
// The code and the data stay in ROOT: this only launches them. Build with tools/build-app.sh.
import Cocoa

let ROOT = "__ROOT__" // the project folder: tools/build-app.sh writes it in when it builds
let PORT = 7979
let HOME = URL(string: "http://127.0.0.1:\(PORT)/start")!
let PING = URL(string: "http://127.0.0.1:\(PORT)/api/settings")!

final class AppDelegate: NSObject, NSApplicationDelegate {
    var server: Process?      // the server, when this app started it
    var watch: Timer?         // or a look every two seconds, when it was already running

    // Does the server answer? Waits at most a second.
    func answers() -> Bool {
        var request = URLRequest(url: PING)
        request.timeoutInterval = 1
        let done = DispatchSemaphore(value: 0)
        var ok = false
        URLSession.shared.dataTask(with: request) { _, response, _ in
            ok = (response as? HTTPURLResponse)?.statusCode == 200
            done.signal()
        }.resume()
        done.wait()
        return ok
    }

    func fail(_ message: String) -> Never {
        let alert = NSAlert()
        alert.messageText = "Portfolio Tracker could not start"
        alert.informativeText = message
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
        exit(1)
    }

    func applicationDidFinishLaunching(_ note: Notification) {
        // a menu, so Quit and its shortcut work
        let menu = NSMenu(), item = NSMenuItem(), sub = NSMenu()
        sub.addItem(withTitle: "Open Portfolio Tracker in the Browser", action: #selector(openTab), keyEquivalent: "o")
        sub.addItem(.separator())
        sub.addItem(withTitle: "Quit Portfolio Tracker", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        item.submenu = sub
        menu.addItem(item)
        NSApp.mainMenu = menu

        if answers() {
            // started some other way (Portfolio Tracker.command, by hand): stay open for as long as it is there
            watch = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
                guard let self = self else { return }
                DispatchQueue.global().async { if !self.answers() { DispatchQueue.main.async { NSApp.terminate(nil) } } }
            }
            openTab()
            return
        }

        let files = FileManager.default
        guard files.fileExists(atPath: ROOT + "/server.mjs") else {
            fail("The Portfolio Tracker folder was not found at \(ROOT). If it was moved, run tools/build-app.sh in its new place.")
        }
        guard let node = ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"].first(where: { files.isExecutableFile(atPath: $0) }) else {
            fail("Node.js was not found. Install it from nodejs.org and open Portfolio Tracker again.")
        }
        try? files.createDirectory(atPath: ROOT + "/data", withIntermediateDirectories: true)
        let logPath = ROOT + "/data/server.log"
        files.createFile(atPath: logPath, contents: nil)
        let log = FileHandle(forWritingAtPath: logPath)

        let process = Process()
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = ["server.mjs"]
        process.currentDirectoryURL = URL(fileURLWithPath: ROOT)
        var env = ProcessInfo.processInfo.environment
        env["AUTO_STOP"] = "1"
        process.environment = env
        if let log = log { process.standardOutput = log; process.standardError = log }
        process.terminationHandler = { _ in DispatchQueue.main.async { NSApp.terminate(nil) } }  // the server stopped: so does this
        do { try process.run() } catch { fail("The server could not be started: \(error.localizedDescription)") }
        server = process

        // open the browser once it answers
        DispatchQueue.global().async {
            for _ in 0..<40 { if self.answers() { break }; usleep(250_000) }
            DispatchQueue.main.async {
                if process.isRunning { self.openTab() }
            }
        }
    }

    @objc func openTab() { NSWorkspace.shared.open(HOME) }

    // the Dock icon clicked while open: another tab
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openTab()
        return false
    }

    // quit from the Dock or the menu: the server goes too
    func applicationWillTerminate(_ note: Notification) {
        watch?.invalidate()
        if let server = server, server.isRunning { server.terminate() }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
