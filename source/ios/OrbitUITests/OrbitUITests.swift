// 0.80: the real iPhone app in the simulator
// on GitHub's Mac (.github/workflows/apple.yml), against an Orbit server on that Mac (scripts/seed-iphone-test.mjs
// makes the account, a server and a voice channel). Taps and types like a person, with a screenshot after every
// step. Each step is tried even when an earlier one failed (continueAfterFailure), so one run shows everything.
import XCTest

final class OrbitUITests: XCTestCase {
    private let app = XCUIApplication()
    private var step = 0

    override func setUp() {
        continueAfterFailure = true
    }

    private var web: XCUIElement { app.webViews.firstMatch }

    /// The element in the page whose label contains `text`: a text or a button first. (Any element would also match
    /// the dialog around it, and a tap lands in the dialog's middle — on 7 Dec that pressed Copy, not the checkbox.)
    private func item(_ text: String) -> XCUIElement {
        let label = NSPredicate(format: "label CONTAINS %@", text)
        for query in [web.staticTexts, web.buttons, web.links, web.switches] {
            let found = query.matching(label).firstMatch
            if found.exists { return found }
        }
        return web.staticTexts.matching(label).firstMatch
    }

    private func shot(_ name: String) {
        step += 1
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = String(format: "%02d-%@", step, name)
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func waitForGone(_ element: XCUIElement, timeout: TimeInterval = 10) -> Bool {
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: element)
        return XCTWaiter.wait(for: [gone], timeout: timeout) == .completed
    }

    private func tapWhenThere(_ element: XCUIElement, _ what: String, timeout: TimeInterval = 20) {
        guard element.waitForExistence(timeout: timeout) else { return XCTFail("Not found: \(what)") }
        // 1.0.2: on a long page (Settings) it can be below the screen; scroll up to it first.
        for _ in 0..<6 where !element.isHittable { web.swipeUp() }
        element.tap()
    }

    func testEverythingOnAniPhone() throws {
        app.launch()

        // 1. The sign-in screen, inside the screen's safe area.
        let username = web.textFields.firstMatch
        XCTAssertTrue(username.waitForExistence(timeout: 40), "The sign-in screen didn't load")
        shot("sign-in")

        // 2. Sign in by typing on the iPhone keyboard.
        username.tap()
        username.typeText("iphonetester")
        // As typed: the iPhone keyboard neither capitalised nor "corrected" it (on 7 Dec a sign-in failed).
        XCTAssertEqual(username.value as? String, "iphonetester", "The username box changed what was typed")
        let password = web.secureTextFields.firstMatch
        password.tap()
        // Return signs in: on newer iOS the keyboard's floating bar (up, down, done) covers the Sign in button.
        password.typeText("iphone-tester-password\n")
        if web.buttons["Sign in"].exists && web.buttons["Sign in"].isHittable { web.buttons["Sign in"].tap() }
        XCTAssertFalse(item("Invalid username or password").waitForExistence(timeout: 5), "Sign-in refused")
        shot("signed-in")

        // 3. The first screens: the welcome tour (Skip all) and the recovery key.
        tapWhenThere(web.buttons["Skip all"], "the welcome tour's Skip all", timeout: 30)
        // The recovery key slides up from the bottom: a tap while it moves lands on what's there at that moment
        // (on 7 Dec, twice, Copy). So wait for it to settle, and tap again if the box didn't tick.
        let saved = item("saved my recovery key")
        let done = web.buttons["Done"]
        if saved.waitForExistence(timeout: 20) {
            sleep(2)
            for _ in 0..<3 where !done.isEnabled {
                saved.tap()
                sleep(2)
            }
            XCTAssertTrue(done.isEnabled, "The recovery key box didn't tick")
        } else {
            XCTFail("Not found: the recovery key checkbox")
        }
        tapWhenThere(done, "Done")
        XCTAssertTrue(waitForGone(saved), "The recovery key stayed open after Done")
        shot("first-screens-done")

        // 4. A server and its #general channel (phone: the list, then what's open).
        if web.buttons["Show servers"].waitForExistence(timeout: 10) { web.buttons["Show servers"].tap() }
        tapWhenThere(item("iPhone server"), "the server")
        // A server's welcome, the first time it opens (0.81).
        if web.buttons["Let’s go"].waitForExistence(timeout: 8) { web.buttons["Let’s go"].tap() }
        tapWhenThere(web.buttons["general"], "#general")
        shot("general")

        // 5. A message, typed and sent.
        // The message box: "Message #channel" (a text view; a text field on some iOS versions).
        let boxLabel = NSPredicate(format: "label BEGINSWITH 'Message #'")
        let composer = web.textViews.matching(boxLabel).firstMatch.waitForExistence(timeout: 15)
            ? web.textViews.matching(boxLabel).firstMatch
            : web.textFields.matching(boxLabel).firstMatch
        tapWhenThere(composer, "the message box")
        composer.typeText("Hello from the iPhone app")
        tapWhenThere(web.buttons["Send message"], "Send message")
        XCTAssertTrue(item("Hello from the iPhone app").waitForExistence(timeout: 20), "The message didn't show")
        shot("message-sent")

        // 6. Leave the app and come back: still there, not a blank page.
        XCUIDevice.shared.press(.home)
        sleep(3)
        app.activate()
        XCTAssertTrue(item("Hello from the iPhone app").waitForExistence(timeout: 20), "Blank after coming back")
        shot("back-from-home-screen")

        // 7. Turn the phone sideways and back.
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(2)
        shot("landscape")
        XCUIDevice.shared.orientation = .portrait
        sleep(2)

        // 8. A link in a message opens Safari (not inside Orbit).
        tapWhenThere(composer, "the message box")
        composer.typeText("https://example.com")
        tapWhenThere(web.buttons["Send message"], "Send message")
        let link = web.links.matching(NSPredicate(format: "label CONTAINS 'example.com'")).firstMatch
        tapWhenThere(link, "the link")
        sleep(1)
        shot("link-check")
        if web.buttons["Open link"].waitForExistence(timeout: 5) { web.buttons["Open link"].tap() }
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 20), "Safari didn't open the link")
        shot("safari")
        app.activate()
        XCTAssertTrue(web.buttons["Send message"].waitForExistence(timeout: 20), "Orbit didn't come back")

        // 9. A voice channel: join, mute, deafen, leave (the simulator's microphone is the Mac's — none on GitHub's
        // Mac, so this shows what a person sees then; iOS asks for the microphone first).
        addUIInterruptionMonitor(withDescription: "Microphone") { alert in
            for label in ["Allow", "OK"] where alert.buttons[label].exists {
                alert.buttons[label].tap()
                return true
            }
            return false
        }
        if web.buttons["Back"].exists { web.buttons["Back"].tap() }
        tapWhenThere(web.buttons["lounge"], "the voice channel")
        app.tap() // lets the interruption monitor answer the microphone question
        sleep(5)
        shot("voice-joined")
        // The call controls and the call panel both have these buttons: the first of each.
        let mute = web.buttons["Mute"].firstMatch
        let unmute = web.buttons["Unmute"].firstMatch
        // Without a microphone (GitHub's Mac may have none) Orbit joins muted, to listen: then it shows Unmute.
        if mute.waitForExistence(timeout: 15) {
            mute.tap()
            XCTAssertTrue(unmute.waitForExistence(timeout: 10), "Mute didn't change")
            shot("muted")
            unmute.tap()
        } else if unmute.exists {
            XCTAssertTrue(item("joined muted").exists, "Joined muted without saying why")
            shot("joined-muted-no-microphone")
        } else {
            XCTFail("No Mute button in the voice channel")
        }
        if web.buttons["Deafen"].firstMatch.waitForExistence(timeout: 5) {
            web.buttons["Deafen"].firstMatch.tap()
            XCTAssertTrue(web.buttons["Undeafen"].firstMatch.waitForExistence(timeout: 10), "Deafen didn't change")
            shot("deafened")
            web.buttons["Undeafen"].firstMatch.tap()
        } else {
            XCTFail("No Deafen button in the voice channel")
        }
        XCTAssertFalse(web.buttons["Share screen"].exists, "An iPhone can't share its screen; the button shouldn't show")
        if web.buttons["Leave"].firstMatch.waitForExistence(timeout: 5) { web.buttons["Leave"].firstMatch.tap() }
        shot("voice-left")

        // 10. 0.82.1: Switch account, as in the PC and Android apps (the app keeps each account signed in).
        if web.buttons["Back"].exists { web.buttons["Back"].tap() }
        if web.buttons["Show servers"].waitForExistence(timeout: 5) { web.buttons["Show servers"].tap() }
        tapWhenThere(web.buttons["Settings"], "Settings")
        tapWhenThere(web.buttons["Switch account"], "Switch account")
        // A menu item (not a button or text, which item() looks for).
        let addAccount = web.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "Add another account here")).firstMatch
        XCTAssertTrue(addAccount.waitForExistence(timeout: 10), "The account list didn't open")
        shot("switch-account")
    }
}
