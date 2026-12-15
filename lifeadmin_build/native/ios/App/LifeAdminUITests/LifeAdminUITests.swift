import XCTest
import UIKit

final class LifeAdminUITests: XCTestCase {
    private let app = XCUIApplication()
    private var recoveredPhotoPickerLoading = false

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        // Tests may deliberately terminate the app; retain evidence without
        // requesting an app-region screenshot from a missing process.
        let screenshot = app.state == .runningForeground
            ? app.screenshot() : XCUIScreen.main.screenshot()
        let screen = XCTAttachment(screenshot: screenshot)
        screen.name = "Final customer screen"
        screen.lifetime = .keepAlways
        add(screen)
        if let run = testRun, run.hasSucceeded == false {
            let description = app.state == .notRunning
                ? "App was not running at teardown." : app.debugDescription
            print(description)
            let tree = XCTAttachment(string: description)
            tree.name = "Accessibility tree on failure"
            tree.lifetime = .keepAlways
            add(tree)
        }
        app.terminate()
    }

    private func assertWorkspaceReady(file: StaticString = #filePath, line: UInt = #line) {
        // Simulator WebKit processes took 21.6s to launch after a restart in
        // CI #390. Use the same bounded startup allowance as first launch.
        let started = Date()
        var ready = app.buttons["Search"].waitForExistence(timeout: 60)
        if !ready && app.webViews.firstMatch.exists {
            // WebKit sometimes leaves an empty accessibility tree on cold launch.
            // Relaunch once, then retain the same Search assertion if still blank.
            print("WebView started without page controls; retrying one clean launch.")
            app.terminate()
            app.launch()
            ready = app.buttons["Search"].waitForExistence(timeout: 60)
        }
        print("Workspace ready: \(ready); elapsed after launch: \(Date().timeIntervalSince(started))s")
        XCTAssertTrue(ready, "Workspace did not open after bounded startup retry", file: file, line: line)
    }

    // HomeAdmin shows one screen at a time behind a bottom tab bar. Hidden
    // screens leave the accessibility tree, so look for a control by opening
    // each screen in turn rather than by scrolling one long page.
    private let screens = ["Home", "Bills", "Plans", "Diary", "More"]

    private func tabButton(_ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@", name)).firstMatch
    }

    private func showScreen(_ name: String) {
        // The pinned pre-tab app used by the upgrade check is one long page
        // with no tab bar; every control is already present, so do nothing.
        let tab = tabButton(name)
        guard tab.waitForExistence(timeout: 5) else { return }
        tab.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }

    @discardableResult
    private func showScreen(containing element: XCUIElement, timeout: TimeInterval = 2) -> Bool {
        if element.exists { return true }
        for name in screens where tabButton(name).exists {
            showScreen(name)
            if element.waitForExistence(timeout: timeout) { return true }
        }
        return false
    }

    /// For absence checks: true only if no screen shows the element.
    private func existsOnAnyScreen(_ element: XCUIElement) -> Bool {
        showScreen(containing: element, timeout: 1)
    }

    private func reveal(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        if !element.exists { showScreen(containing: element) }
        // Drag through the page gutter. Starting on text or a card can select
        // content and open the edit menu instead of scrolling the WebView.
        for _ in 0..<14 {
            // WebKit can call a clipped button hittable when its tap centre is
            // outside the safe-area viewport. Larger text views can be partly
            // visible and usable, so check the tap centre rather than all edges.
            var viewport = app.webViews.firstMatch.frame
            let keyboard = app.keyboards.firstMatch
            if keyboard.exists && keyboard.frame.intersects(viewport) &&
                keyboard.frame.minY > viewport.minY {
                // WKWebView keeps its full frame while the software keyboard
                // covers its lower portion. Never tap or scroll through that
                // covered area when moving between text fields.
                viewport.size.height = min(viewport.height, keyboard.frame.minY - viewport.minY)
            }
            let tabBar = tabButton("Home")
            if tabBar.exists && tabBar.frame.minY > viewport.minY && tabBar.frame.minY < viewport.maxY {
                // The fixed tab bar covers the bottom of the page: treat it as
                // outside the usable viewport, like the software keyboard.
                viewport.size.height = min(viewport.height, tabBar.frame.minY - 8 - viewport.minY)
            }
            if element.exists {
                let frame = element.frame
                let centre = CGPoint(x: frame.midX, y: frame.midY)
                // A small text label must be fully visible before hit testing;
                // a clipped glyph can have an invalid activation point even
                // when its frame centre falls inside the viewport.
                let inView = element.elementType == .staticText
                    ? viewport.contains(frame) : viewport.contains(centre)
                if !frame.isEmpty && inView && element.isHittable { return }
                // Opening the editor can shorten the plan and move its fields
                // above the viewport. Scroll toward the observed target.
                if frame.minY < viewport.minY {
                    // A full swipe can overshoot a heading near the top after
                    // rotation. Keep the native gesture proportional and bounded.
                    let distance = min(viewport.height * 0.6,
                                       max(60, viewport.minY - frame.minY + 24))
                    let start = app.coordinate(withNormalizedOffset: .zero)
                        .withOffset(CGVector(dx: viewport.minX + 8,
                                             dy: viewport.minY + viewport.height * 0.2))
                    start.press(forDuration: 0.01,
                                thenDragTo: start.withOffset(CGVector(dx: 0, dy: distance)))
                    continue
                }
            }
            let start = app.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: viewport.minX + 8,
                                     dy: viewport.minY + viewport.height * 0.8))
            start.press(forDuration: 0.01,
                        thenDragTo: start.withOffset(CGVector(dx: 0, dy: -viewport.height * 0.55)))
        }
        print(app.debugDescription)
        XCTFail("Control is not reachable: \(element)", file: file, line: line)
    }

    private func tapSettledControl(_ element: XCUIElement) {
        reveal(element)
        // WebKit can report hittable before scrolling/keyboard dismissal has
        // finished. Require a stable visible frame, then use its observed centre.
        var previous = CGRect.null
        var stableSince = Date()
        let settled = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let frame = element.frame
            if frame != previous {
                previous = frame
                stableSince = Date()
            }
            let centre = CGPoint(x: frame.midX, y: frame.midY)
            return element.exists && element.isEnabled && element.isHittable &&
                !frame.isEmpty && self.app.webViews.firstMatch.frame.contains(centre) &&
                Date().timeIntervalSince(stableSince) >= 1
        }, object: element)
        guard XCTWaiter.wait(for: [settled], timeout: 10) == .completed else {
            XCTFail("Control did not settle before tapping: \(element)")
            return
        }
        element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }

    private func openBackupControls() {
        let restore = app.buttons["Restore backup"]
        let export = app.buttons["Export backup"]
        if restore.waitForExistence(timeout: 1) && export.exists { return }
        showScreen(containing: app.buttons["Manage backups"])

        // A WebView tap can occasionally be swallowed while a long page is
        // settling after relaunch. Confirm the disclosure opened before
        // targeting its controls, and retry only while it is still collapsed.
        for _ in 0..<2 {
            let manage = app.buttons["Manage backups"]
            guard manage.waitForExistence(timeout: 5) else { break }
            reveal(manage)
            manage.tap()
            if restore.waitForExistence(timeout: 5) && export.exists { return }
        }
        XCTAssertTrue(restore.exists && export.exists,
                      "Backup controls should appear after opening Manage backups")
    }

    private func revealBillAction(_ label: String) {
        let action = app.buttons[label]
        showScreen(containing: action)
        if !action.exists {
            let manage = app.buttons["Manage bill"].firstMatch
            reveal(manage)
            manage.tap()
            XCTAssertTrue(action.waitForExistence(timeout: 5),
                          "Bill management should reveal \(label)")
        }
        reveal(action)
    }

    private func prepareKeyboard(for field: XCUIElement, retapOnPad: Bool = true) {
        let keyboard = app.keyboards.firstMatch
        if !keyboard.waitForExistence(timeout: 5) {
            // iPad can focus a field with only its compact input toolbar shown.
            // Use the observed system control to reveal the software keyboard.
            let switcher = app.buttons["Keyboard"]
            if UIDevice.current.userInterfaceIdiom == .pad && switcher.exists {
                XCTAssertTrue(switcher.isHittable)
                switcher.tap()
                let show = app.buttons["Show Keyboard"]
                let showReady = XCTNSPredicateExpectation(
                    predicate: NSPredicate(format: "exists == true AND hittable == true"),
                    object: show)
                if XCTWaiter.wait(for: [showReady], timeout: 5) == .completed {
                    show.tap()
                } else {
                    // The iPad system menu can close during its appearance
                    // animation. Refocus the target rather than failing on a
                    // transient menu item.
                    field.tap()
                }
            } else {
                // Retry the tap before typing, never replay partially entered text.
                field.tap()
            }
        }
        guard keyboard.waitForExistence(timeout: 5) else {
            XCTFail("Keyboard did not appear for text entry")
            return
        }
        dismissKeyboardTutorial()
        // iPad layout changes can drop focus, so reveal and retap there.
        // On iPhone, this scroll can move the focused field under the keyboard;
        // preserve the focus established by the caller instead.
        if retapOnPad && UIDevice.current.userInterfaceIdiom == .pad {
            reveal(field)
            field.tap()
        }
    }

    private func enterText(_ value: String, into field: XCUIElement) {
        let started = Date()
        print("Keyboard entry started at \(started.timeIntervalSince1970)")
        prepareKeyboard(for: field)
        // Use one native typing operation; verify the complete controlled value.
        field.typeText(value)
        // Read the live accessibility value on every poll. The KVC predicate
        // timed out with the complete expected text visible in CI screenshots.
        let complete = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in (field.value as? String) == value }, object: field)
        let result = XCTWaiter.wait(for: [complete], timeout: 10)
        XCTAssertEqual(field.value as? String, value, "Native typing must preserve the complete input")
        XCTAssertEqual(result, .completed)
        print("Keyboard entry completed in \(Date().timeIntervalSince(started))s")
    }

    private func confirm(timeout: TimeInterval = 5) {
        let alert = app.alerts.firstMatch
        XCTAssertTrue(alert.waitForExistence(timeout: timeout))
        let accept = alert.buttons.matching(NSPredicate(format: "label ==[c] %@", "OK")).firstMatch
        XCTAssertTrue(accept.waitForExistence(timeout: timeout))
        accept.tap()
    }

    private func dismissKeyboardTutorial() {
        // Fresh simulators display Apple's slide-to-type introduction above
        // the keyboard. Only dismiss this identified system tutorial.
        let tutorial = app.otherElements["UIContinuousPathIntroductionView"]
        if tutorial.waitForExistence(timeout: 3) {
            let proceed = tutorial.buttons["Continue"]
            XCTAssertTrue(proceed.isHittable)
            proceed.tap()
            let gone = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "exists == false"), object: tutorial)
            XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 5), .completed)
        }
    }

    private func closeKeyboard() {
        dismissKeyboardTutorial()
        // Prefer the form's input-accessory completion action. CI observed
        // iPad animation synchronization stall immediately after Hide keyboard.
        let done = app.toolbars.buttons["Done"].firstMatch
        if done.exists && done.isHittable {
            print("HOMEADMIN_KEYBOARD_DISMISS: toolbar Done")
            done.tap()
        } else {
            let hide = app.keyboards.buttons["Hide keyboard"]
            XCTAssertTrue(hide.waitForExistence(timeout: 5))
            XCTAssertTrue(hide.isHittable)
            print("HOMEADMIN_KEYBOARD_DISMISS: system Hide keyboard fallback")
            hide.tap()
        }
        let closed = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == false"), object: app.keyboards.firstMatch)
        // Large iPad simulator snapshots can outlast the keyboard animation.
        // Keep the check bounded while allowing its accessibility tree to settle.
        XCTAssertEqual(XCTWaiter.wait(for: [closed], timeout: 30), .completed)
    }

    private func pickerControl(
        _ label: String, type: XCUIElement.ElementType = .button
    ) -> XCUIElement {
        // A labelled wrapper may appear before the actionable remote button.
        let control = app.descendants(matching: type).matching(
            NSPredicate(format: "label == %@", label)).firstMatch
        XCTAssertTrue(control.waitForExistence(timeout: 45))
        // The document sheet can expose its controls while still sliding in
        // from below the screen. Wait for the control to arrive on screen.
        let appFrame = app.frame
        let onScreen = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            control.exists && control.frame.intersects(appFrame)
        }, object: control)
        XCTAssertEqual(XCTWaiter.wait(for: [onScreen], timeout: 15), .completed,
                       "\(label) stayed outside the screen: \(control.frame)")
        if type == .button {
            let ready = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "hittable == true"), object: control)
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 30), .completed)
        }
        return control
    }

    private func pasteWithNativeMenu(into field: XCUIElement) {
        // The iOS edit menu sometimes needs a second gesture after WKWebView relaunch.
        let menu = app.menuItems["Paste"]
        let button = app.buttons["Paste"]
        for _ in 0..<2 {
            field.tap()
            field.press(forDuration: 1)
            if menu.waitForExistence(timeout: 3) { menu.tap(); return }
            if button.waitForExistence(timeout: 3) { button.tap(); return }
        }
        XCTFail("Native Paste action did not appear after two edit-menu gestures")
    }

    private func cancelFilePicker(exporting: Bool = false) {
        if exporting {
            _ = pickerControl("Save")
            if app.buttons["Cancel"].exists {
                // The iPad export picker exposes Cancel in its sidebar.
                pickerControl("Cancel").tap()
            } else {
                // The iPhone sheet has no Cancel button and supports dismissal.
                let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1))
                let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
                start.press(forDuration: 0.1, thenDragTo: end)
            }
        } else {
            pickerControl("Cancel").tap()
        }
        XCTAssertTrue(app.staticTexts[
            "Backup action cancelled. Existing records are unchanged."
        ].waitForExistence(timeout: 30))
    }

    private func addSubscription(
        named name: String, referenceText: String = "REF-7319", noteText: String = "Note7319",
        checkCurrentLayout: Bool = true
    ) {
        showScreen("Home")
        let search = app.textFields.firstMatch
        reveal(search)
        search.tap()
        dismissKeyboardTutorial()
        enterText("Cancel Netflix", into: search)
        XCTAssertEqual(search.value as? String, "Cancel Netflix")
        closeKeyboard()
        app.buttons["Search"].tap()
        XCTAssertTrue(app.buttons["Use suggestion"].waitForExistence(timeout: 5))
        app.buttons["Use suggestion"].tap()

        let billName = app.textFields.matching(NSPredicate(format:
            "label == %@ OR placeholderValue == %@", "Bill name", "Optional name")).firstMatch
        reveal(billName)
        billName.tap()
        dismissKeyboardTutorial()
        enterText(name, into: billName)
        XCTAssertEqual(billName.value as? String, name)
        closeKeyboard()
        let moreDetails = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@", "More bill details (optional)")).firstMatch
        // The pinned upgrade baseline predates the optional-details disclosure.
        // Current layouts must expose the new section; baseline fields stay open.
        if checkCurrentLayout {
            XCTAssertTrue(moreDetails.exists, "Current bill entry needs its optional-details section")
        }
        if moreDetails.exists {
            reveal(moreDetails)
            moreDetails.tap()
        }
        if checkCurrentLayout {
            let columnWidth = app.textFields["Provider or organisation"].frame.width
            XCTAssertGreaterThan(columnWidth, 0)
            for label in ["Relevant date", "Next payment date", "Minimum term ends"] {
                let date = app.otherElements[label].firstMatch
                XCTAssertTrue(date.exists)
                XCTAssertGreaterThan(date.frame.width, 0)
                XCTAssertLessThanOrEqual(date.frame.width, columnWidth + 1,
                                         "Date field extends beyond its form column: " + label)
            }
        }
        if !referenceText.isEmpty {
            let reference = app.textFields["Account or customer reference"]
            reveal(reference)
            reference.tap()
            enterText(referenceText, into: reference)
            closeKeyboard()
        }
        if !noteText.isEmpty {
            let notes = app.textViews["Additional notes"]
            reveal(notes)
            notes.tap()
            enterText(noteText, into: notes)
            closeKeyboard()
        }
        let saveLabel = checkCurrentLayout ? "Save bill and continue to AI help" : "Save bill"
        let savedMessage = checkCurrentLayout ? "Bill saved on this device. Your AI help is ready below." : "Bill saved on this device."
        let save = app.buttons[saveLabel]
        reveal(save)
        save.tap()
        XCTAssertTrue(app.staticTexts[savedMessage].waitForExistence(timeout: 10))
    }

    private func selectExportedBackup(named prefix: String = "homeadmin-backup") {
        openBackupControls()
        let restore = app.buttons["Restore backup"]
        tapSettledControl(restore)
        // Older builds exported the LifeAdmin filename; both names import unchanged.
        let legacyPrefix = prefix == "homeadmin-backup" ? "lifeadmin-backup" : prefix
        let document = app.cells.matching(
            NSPredicate(format: "label BEGINSWITH[c] %@ OR label BEGINSWITH[c] %@", prefix, legacyPrefix)).firstMatch
        // On iPhone, enter Browse before looking for local files.
        // On iPad, Browse is sometimes already visible in the sidebar.
        if UIDevice.current.userInterfaceIdiom == .phone {
            pickerControl("Browse").tap()
        } else {
            let browse = app.buttons["Browse"].firstMatch
            if browse.exists && browse.isHittable { browse.tap() }
        }
        if !document.waitForExistence(timeout: 5) {
            let local = app.descendants(matching: .any).matching(
                NSPredicate(format: "label IN %@", ["On My iPhone", "On My iPad"])).firstMatch
            XCTAssertTrue(local.waitForExistence(timeout: 45))
            XCTAssertTrue(local.frame.intersects(app.frame))
            local.coordinate(
                withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        guard document.waitForExistence(timeout: 45) else {
            print("Restore document controls:\n" + app.debugDescription)
            XCTFail("Exported HomeAdmin document was not available for restore")
            return
        }
        XCTAssertTrue(document.frame.intersects(app.frame))
        // In icon mode the cell centre falls in the filename area. Target the
        // document image observed inside this cell, above the filename.
        let icon = document.images.firstMatch
        XCTAssertTrue(icon.waitForExistence(timeout: 10))
        XCTAssertTrue(icon.frame.intersects(app.frame))
        XCTAssertGreaterThan(icon.frame.width, 0)
        XCTAssertGreaterThan(icon.frame.height, 0)
        icon.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }

    func testPrepareRecordsForAppUpgrade() throws {
        // Run against the pinned older app, using this test harness only.
        // Historical layouts are not subject to current-app regression checks.
        app.launch()
        XCTAssertTrue(app.buttons["Search"].waitForExistence(timeout: 60))
        addSubscription(named: "CI sample subscription", checkCurrentLayout: false)
        // The pinned baseline predates the clearer offline-template label.
        let create = app.buttons["Create plan"]
        reveal(create)
        create.tap()
        confirm()
        XCTAssertTrue(app.staticTexts["Plan saved on this device."].waitForExistence(timeout: 10))
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        let open = app.buttons["Open plan"]
        reveal(open)
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        reveal(open)
        open.tap()
        XCTAssertTrue(app.buttons["Copy plan"].waitForExistence(timeout: 5))
        openBackupControls()
        let export = app.buttons["Export backup"]
        reveal(export)
        export.tap()
        confirm()
        pickerControl("Save").tap()
        XCTAssertTrue(app.staticTexts[
            "Backup export completed. Check the chosen file before relying on this copy."
        ].waitForExistence(timeout: 15))
    }

    func testUpgradedAppReopensAndSavesOriginalRecords() throws {
        try verifyNativeSavesAndOriginalPlan()
        let prepare = app.buttons["Prepare AI prompt"]
        reveal(prepare)
        XCTAssertTrue(prepare.isHittable, "The newer app's AI review feature must be present")
    }

    func testKeyboardEntryAfterRepeatedRelaunch() throws {
        // Isolate the post-relaunch keyboard path without file pickers or restore.
        // Keep native idle synchronization and exact text/keyboard assertions.
        for cycle in 1...4 {
            print("Keyboard relaunch cycle \(cycle) started at \(Date().timeIntervalSince1970)")
            app.launch()
            assertWorkspaceReady()
            let search = app.textFields.firstMatch
            reveal(search)
            search.tap()
            enterText("Cancel Netflix", into: search)
            closeKeyboard()
            app.terminate()
            XCTAssertTrue(app.wait(for: .notRunning, timeout: 10))
            print("Keyboard relaunch cycle \(cycle) completed at \(Date().timeIntervalSince1970)")
        }
    }

    func testNativeBackupExportAndCancellationPreserveRecords() throws {
        // Cold simulator startup may wait on OS navigation services before
        // loading the bundled page. Log the initial customer-visible wait.
        let initialLaunchStarted = Date()
        app.launch()
        let initialUIReady = app.buttons["Search"].waitForExistence(timeout: 60)
        print("Initial customer UI ready: \(initialUIReady); elapsed: \(Date().timeIntervalSince(initialLaunchStarted))s")
        XCTAssertTrue(initialUIReady, "Initial customer UI did not load within 60 seconds")
        addSubscription(named: "CI sample subscription")

        let create = app.buttons["Create offline template"]
        reveal(create)
        create.tap()
        confirm()
        XCTAssertTrue(app.staticTexts["Plan saved on this device."].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Open plan"].exists)
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        let open = app.buttons["Open plan"]
        reveal(open)
        XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))

        // Exercise native file-picker cancellation with acknowledged records.
        // No document is selected and no cloud account is needed.
        openBackupControls()
        let restore = app.buttons["Restore backup"]
        reveal(restore)
        restore.tap()
        cancelFilePicker()
        let export = app.buttons["Export backup"]
        reveal(export)
        export.tap()
        confirm()
        cancelFilePicker(exporting: true)

        // Cancellation must preserve both records through a process restart.
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        reveal(open)
        XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        reveal(open)
        open.tap()
        XCTAssertTrue(app.buttons["Copy plan"].waitForExistence(timeout: 5))

        // Save a real JSON document through Apple's picker before deletion.
        openBackupControls()
        reveal(export)
        export.tap()
        confirm()
        pickerControl("Save").tap()
        XCTAssertTrue(app.staticTexts[
            "Backup export completed. Check the chosen file before relying on this copy."
        ].waitForExistence(timeout: 15))
    }

    func testNativeBackupRestorePreservesRecords() throws {
        app.launch()
        assertWorkspaceReady()
        let open = app.buttons["Open plan"]
        reveal(open)
        XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        let delete = app.buttons["Delete bill"]
        revealBillAction("Delete bill")
        delete.tap()
        confirm()
        XCTAssertTrue(app.staticTexts["Bill and associated plans deleted."].waitForExistence(timeout: 10))
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        let empty = app.otherElements["Your bills (0)"]
        reveal(empty)
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (0)"]))
        XCTAssertFalse(existsOnAnyScreen(app.buttons["Open plan"]))

        // Restore the exported document through the system picker.
        selectExportedBackup()
        confirm(timeout: 30)
        XCTAssertTrue(app.staticTexts["Backup restored on this device."].waitForExistence(timeout: 10))
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        reveal(open)
        XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        reveal(open)
        open.tap()
        XCTAssertTrue(app.buttons["Copy plan"].waitForExistence(timeout: 5))
    }

    func testNativeBackupReplacementPreservesLaterRecords() throws {
        app.launch()
        assertWorkspaceReady()
        let open = app.buttons["Open plan"]
        reveal(open)
        XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        // Records created after export must survive a declined replacement.
        addSubscription(named: "After backup")
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        selectExportedBackup()
        let replacement = app.alerts.firstMatch
        XCTAssertTrue(replacement.waitForExistence(timeout: 30))
        let decline = replacement.buttons.matching(
            NSPredicate(format: "label ==[c] %@", "Cancel")).firstMatch
        XCTAssertTrue(decline.waitForExistence(timeout: 5))
        decline.tap()
        let ready = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "enabled == true"),
            object: app.buttons["Restore backup"])
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed)
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        reveal(open)
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (2)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
        XCTAssertTrue(showScreen(containing: app.staticTexts["After backup"]))

        // Accepting the same backup must replace the later record.
        selectExportedBackup()
        confirm(timeout: 30)
        XCTAssertTrue(app.staticTexts["Backup restored on this device."].waitForExistence(timeout: 10))
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        reveal(open)
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
        XCTAssertFalse(existsOnAnyScreen(app.staticTexts["After backup"]))
        reveal(open)
        open.tap()
        XCTAssertTrue(app.buttons["Copy plan"].waitForExistence(timeout: 5))
    }
    func testNativeBackupRejectsInvalidFiles() throws {
        // The host creates these synthetic files beside the real export only
        // after the round-trip test and its complete-record check pass.
        // Native file selection validates before offering record replacement.
        // Invalid files must show an error without a destructive confirmation.
        let cases: [(String, String)] = [
            ("ci-malformed.json", "Backup is not valid JSON."),
            ("ci-future.json", "Unsupported HomeAdmin backup."),
            ("ci-invalid-plan.json", "Invalid saved plan missing details."),
            ("ci-duplicate-tasks.json", "Backup contains duplicate records."),
            ("ci-duplicate-plans.json", "Backup contains duplicate records."),
            ("ci-orphan-plan.json", "A saved plan has no matching bill."),
            ("ci-oversized.json", "Backup exceeds 5 MB.")
        ]
        for (filename, message) in cases {
            app.terminate()
            app.launch()
            assertWorkspaceReady()
            selectExportedBackup(named: filename)
            XCTAssertTrue(app.staticTexts[message].waitForExistence(timeout: 30), filename)
            XCTAssertFalse(app.alerts.firstMatch.exists, filename)
            app.terminate()
            app.launch()
            assertWorkspaceReady()
            let open = app.buttons["Open plan"]
            reveal(open)
            XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]), filename)
            XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]), filename)
            XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]), filename)
        }
    }

    func testInterruptedBackupPickersPreserveRecords() throws {
        // Run after the round-trip test has created acknowledged synthetic data.
        for exporting in [false, true] {
            app.launch()
            assertWorkspaceReady()
            openBackupControls()
            let action = app.buttons[exporting ? "Export backup" : "Restore backup"]
            reveal(action)
            action.tap()
            if exporting { confirm() }
            _ = pickerControl(exporting ? "Save" : "Cancel")
            // Simulate process termination while the native picker is open.
            app.terminate()
            app.launch()
            assertWorkspaceReady()
            let open = app.buttons["Open plan"]
            reveal(open)
            XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
            XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
            XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
            reveal(open)
            open.tap()
            XCTAssertTrue(app.buttons["Copy plan"].waitForExistence(timeout: 5))
            app.terminate()
        }

        // A fresh request must work after termination clears the pending picker.
        app.launch()
        assertWorkspaceReady()
        openBackupControls()
        let restore = app.buttons["Restore backup"]
        reveal(restore)
        restore.tap()
        cancelFilePicker()
    }

    func testRejectedNativeWritePreservesRecords() throws {
        // The host installs a test-only SQLite trigger while the app is stopped.
        app.launch()
        assertWorkspaceReady()
        let markDone = app.buttons["Mark done"]
        revealBillAction("Mark done")
        markDone.tap()
        XCTAssertTrue(app.staticTexts[
            "The save failed. Existing records were preserved."
        ].waitForExistence(timeout: 20))
        XCTAssertFalse(app.staticTexts["Bill status saved."].exists)
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        revealBillAction("Mark done")
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
        XCTAssertFalse(app.buttons["Reopen"].exists)
        let open = app.buttons["Open plan"]
        reveal(open)
        reveal(open)
        open.tap()
        XCTAssertTrue(app.buttons["Copy plan"].waitForExistence(timeout: 5))
    }

    func testNativeWriteRecoversAfterRejection() throws {
        // The host removed the injected failure before starting this test.
        try verifyNativeSavesAndOriginalPlan()
    }

    func testInterruptedSnapshotRecoveryPreservesRecords() throws {
        // Host writer was SIGKILLed with a hot rollback journal. The app must
        // recover the original snapshot before saving new acknowledged changes.
        try verifyNativeSavesAndOriginalPlan()
    }

    private func verifyNativeSavesAndOriginalPlan() throws {
        app.launch()
        assertWorkspaceReady()
        let markDone = app.buttons["Mark done"]
        revealBillAction("Mark done")
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
        // The record checks above switch screens; return to the bill first.
        reveal(markDone)
        XCTAssertFalse(app.buttons["Reopen"].exists)
        markDone.tap()
        XCTAssertTrue(app.staticTexts["Bill status saved."].waitForExistence(timeout: 20))
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        // Completed bills are intentionally hidden by the default Active
        // filter. Switch to Completed before reopening the persisted record.
        let showBills = app.otherElements["Show bills"]
        reveal(showBills)
        showBills.tap()
        let completedFilter = app.buttons["Completed"]
        XCTAssertTrue(completedFilter.waitForExistence(timeout: 5), "The bill filter should offer Completed")
        completedFilter.tap()
        let reopen = app.buttons["Reopen"]
        revealBillAction("Reopen")
        reopen.tap()
        XCTAssertTrue(app.staticTexts["Bill status saved."].waitForExistence(timeout: 20))
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        revealBillAction("Mark done")
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        let open = app.buttons["Open plan"]
        reveal(open)
        reveal(open)
        open.tap()
        XCTAssertTrue(app.buttons["Copy plan"].waitForExistence(timeout: 5))
    }

    func testUnsupportedNativeStorageVersionBlocksWorkspace() throws {
        // The host sets user_version=2 on the populated disposable database.
        app.launch()
        XCTAssertTrue(app.staticTexts["Device records could not be opened."].waitForExistence(timeout: 20))
        let retry = app.buttons["Retry storage"]
        XCTAssertTrue(retry.exists)
        XCTAssertFalse(app.buttons["Search"].exists)
        for label in ["Save bill and continue to AI help", "Save bill changes", "Save and return to AI help"] {
            XCTAssertFalse(app.buttons[label].exists, "Unexpected save control while storage is unavailable: \(label)")
        }
        XCTAssertFalse(app.buttons["Manage backups"].exists)
        XCTAssertFalse(app.otherElements["Your bills (0)"].exists)
        app.terminate()
        app.launch()
        XCTAssertTrue(app.staticTexts["Device records could not be opened."].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["Retry storage"].exists)
        XCTAssertFalse(app.buttons["Search"].exists)
    }

    func testNativeStorageVersionRecoveryPreservesRecords() throws {
        // The host restores the supported version without touching record data.
        app.launch()
        assertWorkspaceReady()
        XCTAssertFalse(app.buttons["Retry storage"].exists)
        let open = app.buttons["Open plan"]
        reveal(open)
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
        reveal(open)
        open.tap()
        XCTAssertTrue(app.buttons["Copy plan"].waitForExistence(timeout: 5))
    }

    func testRotationPreservesSavedRecordsAndPlan() throws {
        defer { XCUIDevice.shared.orientation = .portrait }
        app.launch()
        assertWorkspaceReady()
        let open = app.buttons["Open plan"]
        reveal(open)
        reveal(open)
        open.tap()
        XCTAssertTrue(app.buttons["Copy plan"].waitForExistence(timeout: 5))

        XCUIDevice.shared.orientation = .landscapeLeft
        let landscape = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in self.app.frame.width > self.app.frame.height },
            object: app)
        XCTAssertEqual(XCTWaiter.wait(for: [landscape], timeout: 10), .completed)
        let webLayout = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in
                let frame = self.app.webViews.firstMatch.frame
                return frame.width > frame.height
            }, object: app)
        XCTAssertEqual(XCTWaiter.wait(for: [webLayout], timeout: 10), .completed)
        let nextSteps = app.staticTexts["Next Steps"]
        reveal(nextSteps)
        XCTAssertTrue(app.buttons["Copy plan"].exists)
        // App-region capture used a portrait crop after rotation in CI #364.
        // Capture the full display and reject a non-landscape image.
        let fullScreen = XCUIScreen.main.screenshot()
        print("Landscape geometry: app=\(app.frame), web=\(app.webViews.firstMatch.frame), image=\(fullScreen.image.size)")
        XCTAssertGreaterThan(fullScreen.image.size.width, fullScreen.image.size.height)
        let landscapeScreen = XCTAttachment(screenshot: fullScreen)
        landscapeScreen.name = "Saved plan in landscape"
        landscapeScreen.lifetime = .keepAlways
        add(landscapeScreen)

        XCUIDevice.shared.orientation = .portrait
        let portrait = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in self.app.frame.height > self.app.frame.width },
            object: app)
        XCTAssertEqual(XCTWaiter.wait(for: [portrait], timeout: 10), .completed)
        XCTAssertTrue(app.buttons["Copy plan"].exists)
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        reveal(open)
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
        reveal(open)
        open.tap()
        XCTAssertTrue(app.buttons["Copy plan"].waitForExistence(timeout: 5))
    }

    func testNativePlanClipboardPastePreservesRecords() throws {
        app.launch()
        assertWorkspaceReady()
        let open = app.buttons["Open plan"]
        reveal(open)
        reveal(open)
        open.tap()
        let copy = app.buttons["Copy plan"]
        reveal(copy)
        copy.tap()
        XCTAssertTrue(app.staticTexts[
            "Plan copied. Review before sharing."
        ].waitForExistence(timeout: 10))

        // A fresh process provides an empty, unsaved field. Use the customer's
        // Paste action rather than reading the clipboard from the test runner.
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        let field = app.textFields["Bill or provider"]
        XCTAssertTrue(field.exists)
        pasteWithNativeMenu(into: field)
        let pasted = XCTNSPredicateExpectation(
            predicate: NSPredicate(
                format: "value CONTAINS %@ AND value CONTAINS %@ AND value CONTAINS %@ AND value CONTAINS %@",
                "# CI sample subscription", "REF-7319",
                "Nothing is sent automatically.", "## next steps"),
            object: field)
        XCTAssertEqual(XCTWaiter.wait(for: [pasted], timeout: 10), .completed)

        // Do not submit the pasted text or save a new bill.
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        reveal(open)
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        XCTAssertTrue(showScreen(containing: app.staticTexts["CI sample subscription"]))
        reveal(open)
        open.tap()
        XCTAssertTrue(app.buttons["Copy plan"].waitForExistence(timeout: 5))
    }

    func testMessageEditingCancelSaveAndRestart() throws {
        print("HOMEADMIN_MESSAGE_EDIT_STAGE: initial launch")
        app.launch()
        assertWorkspaceReady()
        let open = app.buttons["Open plan"]
        reveal(open)
        reveal(open)
        open.tap()
        let edit = app.buttons["Edit message"]
        reveal(edit)
        edit.tap()
        let subject = app.textFields["Message subject"]
        let body = app.textViews["Message body"]
        reveal(subject)
        print("HOMEADMIN_MESSAGE_EDIT_STAGE: initial edit form")
        let originalSubject = try XCTUnwrap(subject.value as? String)
        let originalBody = try XCTUnwrap(body.value as? String)
        XCTAssertFalse(originalSubject.isEmpty)
        XCTAssertFalse(originalBody.isEmpty)
        XCTAssertFalse(app.buttons["Copy message"].isEnabled)
        subject.tap()
        prepareKeyboard(for: subject, retapOnPad: false)
        subject.typeText(" CI cancelled")
        XCTAssertTrue((subject.value as? String)?.contains("CI cancelled") == true)
        closeKeyboard()
        let cancel = app.buttons["Cancel message edit"]
        reveal(cancel)
        cancel.tap()
        print("HOMEADMIN_MESSAGE_EDIT_STAGE: cancel original edit")
        reveal(edit)
        edit.tap()
        XCTAssertEqual(subject.value as? String, originalSubject)
        XCTAssertEqual(body.value as? String, originalBody)
        reveal(subject)
        subject.tap()
        prepareKeyboard(for: subject, retapOnPad: false)
        subject.typeText(" CI reviewed 7319")
        // Move directly to the body with the keyboard open. reveal accounts
        // for the keyboard frame when locating the next input.
        reveal(body)
        body.tap()
        prepareKeyboard(for: body, retapOnPad: false)
        body.typeText(" CI reviewed body 7319")
        closeKeyboard()
        print("HOMEADMIN_MESSAGE_EDIT_STAGE: edited subject and body")
        let savedSubject = try XCTUnwrap(subject.value as? String)
        let savedBody = try XCTUnwrap(body.value as? String)
        XCTAssertTrue(savedSubject.contains("CI reviewed 7319"))
        XCTAssertTrue(savedBody.contains("CI reviewed body 7319"))
        let save = app.buttons["Save message"]
        tapSettledControl(save)
        print("HOMEADMIN_MESSAGE_EDIT_STAGE: saved message")
        XCTAssertTrue(app.staticTexts["Message saved on this device. Nothing was sent."].waitForExistence(timeout: 20))
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        reveal(open)
        reveal(open)
        open.tap()
        reveal(edit)
        edit.tap()
        XCTAssertEqual(subject.value as? String, savedSubject)
        XCTAssertEqual(body.value as? String, savedBody)
        reveal(cancel)
        cancel.tap()

        print("HOMEADMIN_MESSAGE_EDIT_STAGE: verified edits after restart")
        // Restore the earlier synthetic backup, then compare all original
        // fields on the host. Unit tests separately check edit isolation.
        print("HOMEADMIN_MESSAGE_EDIT_STAGE: start backup restore")
        selectExportedBackup()
        confirm(timeout: 30)
        XCTAssertTrue(app.staticTexts["Backup restored on this device."].waitForExistence(timeout: 20))
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        reveal(open)
        reveal(open)
        open.tap()
        reveal(edit)
        edit.tap()
        XCTAssertEqual(subject.value as? String, originalSubject)
        XCTAssertEqual(body.value as? String, originalBody)
        print("HOMEADMIN_MESSAGE_EDIT_STAGE: backup restored values verified")
        reveal(cancel)
        cancel.tap()
    }

    private func chooseBillCategory(_ label: String) {
        // Bill categories are a grid of radio tiles rather than a select.
        // WebKit on iOS exposes role="radio" tiles as Other elements with a 0/1 value.
        let tile = app.webViews.firstMatch.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@ AND (elementType == %d OR elementType == %d OR elementType == %d)", label,
                        XCUIElement.ElementType.radioButton.rawValue, XCUIElement.ElementType.button.rawValue,
                        XCUIElement.ElementType.other.rawValue)).firstMatch
        XCTAssertTrue(tile.waitForExistence(timeout: 10), "Bill category tile \(label) must exist")
        reveal(tile)
        tile.tap()
    }

    private func chooseBillSelectValue(label: String, value: String) {
        let web = app.webViews.firstMatch
        let named = web.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", label))
        let matches = named.allElementsBoundByIndex
        // Prefer the native select role if WebKit exposes one. Some iPadOS
        // versions expose the labelled HTML select as an Other element.
        let control = matches.first(where: { $0.elementType == .popUpButton })
            ?? matches.first(where: { $0.elementType == .button })
            ?? matches.first(where: { $0.elementType == .textField })
            ?? matches.first(where: { $0.elementType == .other })
        guard let control else {
            let roleSummary = matches.map {
                "role=\($0.elementType.rawValue) label=\($0.label) enabled=\($0.isEnabled) hittable=\($0.isHittable) frame=\($0.frame)"
            }.joined(separator: "; ")
            print("HOMEADMIN_CLASSIFICATION_CONTROL: label=\(label) matches=\(roleSummary)")
            XCTFail("WebKit must expose the labelled bill classification control")
            return
        }

        let roleSummary = matches.map {
            "role=\($0.elementType.rawValue) identifier=\($0.identifier) label=\($0.label) enabled=\($0.isEnabled) hittable=\($0.isHittable) frame=\($0.frame)"
        }.joined(separator: "; ")
        print("HOMEADMIN_CLASSIFICATION_CONTROL: label=\(label) selected=\(value) targetRole=\(control.elementType.rawValue) matches=\(roleSummary)")
        reveal(control)
        XCTAssertTrue(control.isEnabled, "Bill classification control must be enabled")

        if control.elementType == .other {
            // The exact accessible label maps to the visible HTML <select>.
            // Use only its observed hittable center after reveal confirms its
            // frame sits inside the WebView viewport.
            let centre = CGPoint(x: control.frame.midX, y: control.frame.midY)
            XCTAssertTrue(control.isHittable, "The labelled classification select must be hittable")
            XCTAssertTrue(web.frame.contains(centre), "The labelled classification select must be inside the visible WebView")
            control.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        } else {
            tapSettledControl(control)
        }

        let option = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", value)).firstMatch
        if option.waitForExistence(timeout: 3) {
            option.tap()
        } else {
            let wheel = app.pickerWheels.firstMatch
            XCTAssertTrue(wheel.waitForExistence(timeout: 5), "Native select should expose its option list or picker wheel")
            wheel.adjust(toPickerWheelValue: value)
            let done = app.toolbars.buttons["Done"].firstMatch
            if done.waitForExistence(timeout: 3) { done.tap() }
        }

        let selected = web.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", label))
            .allElementsBoundByIndex
            .first(where: { [.popUpButton, .button, .textField, .other].contains($0.elementType) })
        XCTAssertEqual(selected?.value as? String, value,
                       "The exact \(label) control must report the chosen value after selection")
    }

    private func billDateControl(_ name: String = "Contract end date (optional)") -> XCUIElement {
        // WebKit exposes a separate static caption with the same accessible name.
        let web = app.webViews.firstMatch
        for type in [XCUIElement.ElementType.textField, .button, .datePicker, .other] {
            let control = web.descendants(matching: type).matching(NSPredicate(format: "label == %@", name)).firstMatch
            if control.exists { return control }
        }
        XCTFail("Missing editable contract date control")
        return web.descendants(matching: .datePicker).matching(identifier: name).firstMatch
    }

    private func normalizedReviewDate(_ element: XCUIElement) -> String? {
        guard let raw = element.value as? String else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        for format in ["yyyy-MM-dd", "yyyy-MM-dd'T'HH:mm:ssXXXXX"] {
            formatter.dateFormat = format
            if let date = formatter.date(from: trimmed) {
                formatter.dateFormat = "yyyy-MM-dd"
                return formatter.string(from: date)
            }
        }
        formatter.locale = Locale.current
        for style in [DateFormatter.Style.short, .medium, .long, .full] {
            formatter.dateStyle = style
            formatter.timeStyle = .none
            if let date = formatter.date(from: trimmed) {
                let calendar = Calendar(identifier: .gregorian)
                let parts = calendar.dateComponents(in: TimeZone(secondsFromGMT: 0)!, from: date)
                if let year = parts.year, let month = parts.month, let day = parts.day {
                    return String(format: "%04d-%02d-%02d", year, month, day)
                }
            }
        }
        return nil
    }

    private func replaceReviewAmount(_ field: XCUIElement, with value: String) {
        reveal(field)
        field.tap()
        prepareKeyboard(for: field)

        // iPadOS exposes Select All in the native edit menu; iPhone often
        // accepts Command-A directly. Use the observed menu when present.
        field.press(forDuration: 1)
        let selectAll = app.menuItems.matching(
            NSPredicate(format: "label ==[c] %@", "Select All")
        ).firstMatch
        let usedNativeMenu = selectAll.waitForExistence(timeout: 3)
        if usedNativeMenu {
            selectAll.tap()
        } else {
            field.typeKey("a", modifierFlags: .command)
        }
        field.typeText(value)

        let changed = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in (field.value as? String) == value }, object: field)
        XCTAssertEqual(XCTWaiter.wait(for: [changed], timeout: 10), .completed,
                       "The observed native edit action must replace the whole synthetic amount")
        print("HOMEADMIN_SYNTHETIC_AMOUNT_EDIT: value=\(String(describing: field.value)) keyboard=\(app.keyboards.firstMatch.exists) nativeSelectAll=\(usedNativeMenu)")
        closeKeyboard()
        XCTAssertEqual(field.value as? String, value)
    }

    private func logSyntheticDateControl() -> XCUIElement {
        let active = billDateControl()
        let matching = active.exists && active.label.localizedCaseInsensitiveContains("Contract end date")
        print("HOMEADMIN_SYNTHETIC_DATE_CONTROL: matching=\(matching) role=\(active.elementType) label=\(active.label) value=\(String(describing: active.value))")
        return active
    }

    private func syntheticBillPhoto(at index: Int = 0) -> XCUIElement {
        // Photos exposes the capture date in each thumbnail's accessibility label.
        let year = index == 0 ? "1991" : "1992"
        // Scope the lookup to the Photos gallery observed in picker diagnostics,
        // rather than evaluating an app-wide image snapshot.
        let gallery = app.otherElements.matching(identifier: "PXZoomablePhotosLayout-Group").firstMatch
        let matches = gallery.descendants(matching: .image)
            .matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "PXGGridLayout-Info", year))
        let photo = matches.firstMatch
        // A newly migrated simulator can show only PHPicker's Loading view.
        // Require a ready grid before cancellation or selecting the fixture.
        var ready = photo.waitForExistence(timeout: 60)
        if !ready && !recoveredPhotoPickerLoading {
            // Recover only the observed remote Photos-service Loading screen.
            // No retry for a loaded empty grid, recognition or review failures.
            let unavailable = app.navigationBars["PUPickerUnavailableView"]
            let loading = app.staticTexts["Loading..."]
            if unavailable.exists && loading.exists {
                recoveredPhotoPickerLoading = true
                let stalled = XCTAttachment(string: app.debugDescription)
                stalled.name = "Photo picker loading stall before bounded reopen"
                stalled.lifetime = .keepAlways
                add(stalled)
                app.buttons["Cancel"].firstMatch.tap()
                XCTAssertTrue(app.staticTexts["Photo selection cancelled. Your bill details are unchanged."].waitForExistence(timeout: 10))
                tapSettledControl(app.buttons[index == 0 ? "Choose bill photo" : "Choose another page"])
                ready = photo.waitForExistence(timeout: 60)
            }
        }
        XCTAssertTrue(ready,
                      "System photo picker should contain the synthetic bill thumbnail")
        XCTAssertEqual(matches.count, 1, "Each bill fixture must identify exactly one thumbnail in the Photos grid")
        XCTAssertTrue(photo.label.contains(year),
                      "Selected thumbnail must match the unique synthetic fixture year")
        XCTAssertTrue(app.frame.contains(photo.frame),
                      "Synthetic bill thumbnail must be visible in the picker")
        print("HOMEADMIN_SYNTHETIC_PICKER_FIXTURE: index=\(index) fixtureYear=\(year) role=\(photo.elementType.rawValue)")
        return photo
    }

    private func selectSyntheticBillPhoto(at index: Int = 0) {
        let photo = syntheticBillPhoto(at: index)
        // PHPicker exposes the thumbnail as an image but marks it non-hittable
        // inside its private-access gallery wrapper on iPadOS. Tap its observed
        // visible center and retain the downstream OCR/review assertions.
        photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }

    private func exerciseBillPhotoReviewAndCancellation() {
        // The scan card leads the Bills screen whether or not the typed form is open.
        let choose = app.buttons["Choose bill photo"]
        reveal(choose)
        reveal(choose)
        choose.tap()
        selectSyntheticBillPhoto(at: 0)
        let review = app.staticTexts["Check the bill details"]
        XCTAssertTrue(review.waitForExistence(timeout: 60), "Vision must return to bill review")
        let provider = app.textFields["Provider"]
        let amount = app.textFields["Monthly amount (GBP)"]
        let oneOffFee = app.textFields["Separate one-off fee (GBP, optional)"]
        XCTAssertEqual(provider.value as? String, "Sky")
        XCTAssertEqual(amount.value as? String, "89.00")
        let dateBeforeSecondPage = billDateControl()
        let emptyDate = dateBeforeSecondPage.value as? String
        XCTAssertTrue(emptyDate == nil || emptyDate == "" || emptyDate == "Contract end date (optional)", "Page one must leave the optional contract date blank")
        XCTAssertEqual(oneOffFee.value as? String, "")

        // Verify a real native edit replaces £89 with £85 regardless of caret position.
        replaceReviewAmount(amount, with: "85.00")
        let nextPage = app.buttons["Choose another page"]
        reveal(nextPage)
        nextPage.tap()
        let pickerCancels = app.buttons.matching(NSPredicate(format: "label ==[c] %@", "Cancel"))
        let cancelPicker = pickerCancels.firstMatch
        XCTAssertTrue(cancelPicker.waitForExistence(timeout: 15))
        _ = syntheticBillPhoto(at: 1)
        cancelPicker.tap()
        XCTAssertTrue(app.staticTexts["Photo selection cancelled. Your bill details are unchanged."].waitForExistence(timeout: 10), "Cancelling the second-page picker must preserve the current review")
        let gallery = app.otherElements.matching(identifier: "PXZoomablePhotosLayout-Group").firstMatch
        XCTAssertFalse(gallery.exists, "The cancellation message must appear only after the system photo gallery closes")
        XCTAssertTrue(nextPage.isEnabled, "The next-page control must be available after dismissal")
        XCTAssertEqual(amount.value as? String, "85.00", "Cancelling the second picker must preserve the corrected amount")
        XCTAssertEqual(billDateControl().value as? String, emptyDate, "Cancelling the second picker must preserve the original empty date")
        XCTAssertEqual(oneOffFee.value as? String, "")

        reveal(nextPage)
        nextPage.tap()
        let firstReadStarted = Date()
        selectSyntheticBillPhoto(at: 1)
        let firstPageReadStatus = app.staticTexts["Page read. Check the details below. Existing values were kept."]
        let firstPageReadReady = firstPageReadStatus.waitForExistence(timeout: 75)
        print("HOMEADMIN_SYNTHETIC_PAGE_2_STAGE: elapsed=\(Int(Date().timeIntervalSince(firstReadStarted)))s ready=\(firstPageReadReady)")
        XCTAssertTrue(firstPageReadReady, "Second distinct synthetic page should return to review")
        XCTAssertEqual(provider.value as? String, "Sky")
        XCTAssertEqual(amount.value as? String, "85.00", "Second-page OCR must not overwrite a corrected monthly amount")
        XCTAssertEqual(normalizedReviewDate(logSyntheticDateControl()), "2027-03-31", "Second distinct page must add the missing contract date regardless of display locale")
        XCTAssertEqual(oneOffFee.value as? String, "15.00", "Second distinct page must add the missing one-off fee")

        let apply = app.buttons["Apply reviewed details to bill form"]
        XCTAssertFalse(apply.isEnabled, "Review requires explicit confirmation")
        let cancelReview = app.buttons["Cancel and enter manually"]
        reveal(cancelReview)
        cancelReview.tap()
        XCTAssertTrue(app.staticTexts["Review cancelled. Your bill form is unchanged."].waitForExistence(timeout: 10))

        // Keep the completed-review cancellation path, then repeat the two
        // synthetic pages and explicitly apply the merged values to the
        // unsaved form. The second read must reset consent again.
        reveal(choose)
        choose.tap()
        selectSyntheticBillPhoto(at: 0)
        XCTAssertTrue(review.waitForExistence(timeout: 60))
        let retryProvider = app.textFields["Provider"]
        let retryAmount = app.textFields["Monthly amount (GBP)"]
        let retryFee = app.textFields["Separate one-off fee (GBP, optional)"]
        XCTAssertEqual(retryProvider.value as? String, "Sky")
        XCTAssertEqual(retryAmount.value as? String, "89.00")
        let retryDateBeforeMerge = billDateControl().value as? String
        XCTAssertTrue(retryDateBeforeMerge == nil || retryDateBeforeMerge == "" || retryDateBeforeMerge == "Contract end date (optional)")
        XCTAssertEqual(retryFee.value as? String, "")
        XCTAssertFalse(apply.isEnabled, "Reopened review still requires explicit confirmation")
        replaceReviewAmount(retryAmount, with: "85.00")

        let retryNextPage = app.buttons["Choose another page"]
        reveal(retryNextPage)
        retryNextPage.tap()
        let applyReadStarted = Date()
        selectSyntheticBillPhoto(at: 1)
        let applyPageReadReady = firstPageReadStatus.waitForExistence(timeout: 75)
        print("HOMEADMIN_SYNTHETIC_PAGE_2_APPLY_STAGE: elapsed=\(Int(Date().timeIntervalSince(applyReadStarted)))s ready=\(applyPageReadReady)")
        XCTAssertTrue(applyPageReadReady, "The second synthetic page must finish before merged review can apply")
        XCTAssertEqual(retryProvider.value as? String, "Sky")
        XCTAssertEqual(retryAmount.value as? String, "85.00", "The corrected monthly amount must survive the final merge")
        XCTAssertEqual(normalizedReviewDate(logSyntheticDateControl()), "2027-03-31", "The final merged review must contain the exact contract date")
        XCTAssertEqual(retryFee.value as? String, "15.00", "The final merged review must contain the second-page fee")
        XCTAssertFalse(apply.isEnabled, "Adding a second page must reset review consent")

        let confirmationLabel = "I checked these values against my bill. This is a monthly bill in GBP."
        let confirmed = app.staticTexts[confirmationLabel]
        if !confirmed.waitForExistence(timeout: 10) {
            let matches = app.descendants(matching: .any)
                .matching(NSPredicate(format: "label == %@", confirmationLabel))
            print("Bill review consent accessibility matches: \(matches.debugDescription)")
        }
        reveal(confirmed)
        confirmed.tap()
        reveal(apply)
        XCTAssertTrue(apply.isEnabled, "Explicit consent must enable applying the merged review")
        apply.tap()
        XCTAssertTrue(app.staticTexts["Reviewed values applied to your unsaved bill. Choose the bill type, check the form and save when ready."].waitForExistence(timeout: 10))

        // The reviewed draft starts untyped. Classify Sky as broadband only
        // after applying, then verify the first classification kept approved fields.
        chooseBillCategory("Phone, internet and TV")
        chooseBillSelectValue(label: "Which bill is it?", value: "Broadband / internet")
        chooseBillSelectValue(label: "What would you like help with?", value: "Get a better deal / reduce cost")

        let formProvider = app.textFields.matching(
            NSPredicate(format: "label CONTAINS[c] %@", "Provider or organisation")
        ).firstMatch
        let formAmount = app.textFields.matching(NSPredicate(format: "label == %@", "Bill amount")).firstMatch
        XCTAssertTrue(formProvider.waitForExistence(timeout: 10), "Provider must survive initial bill classification")
        XCTAssertTrue(formAmount.waitForExistence(timeout: 10), "Monthly amount must survive initial bill classification")
        XCTAssertEqual(formProvider.value as? String, "Sky")
        XCTAssertEqual(formAmount.value as? String, "85.00")

        let web = app.webViews.firstMatch
        let fees = web.textFields.matching(NSPredicate(format: "identifier == %@ OR label BEGINSWITH[c] %@", "one_off_fee", "Separate one-off fee"))
        let formFee = fees.firstMatch
        XCTAssertTrue(formFee.waitForExistence(timeout: 10), "Second-page fee must reach the unsaved bill form")
        XCTAssertEqual(fees.count, 1)
        XCTAssertEqual(formFee.value as? String, "15.00")

        let dateSection = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS[c] %@", "Contract dates and diary")).firstMatch
        XCTAssertTrue(dateSection.waitForExistence(timeout: 10), "The unsaved form must expose the contract date section")
        reveal(dateSection)
        dateSection.tap()
        let formDate = billDateControl("Contract expiry")
        XCTAssertTrue(formDate.waitForExistence(timeout: 10), "Merged date must survive initial bill classification")
        XCTAssertEqual(normalizedReviewDate(formDate), "2027-03-31")

        print("HOMEADMIN_DISTINCT_SYNTHETIC_BILL_PAGES_APPLIED_TO_UNSAVED_DRAFT_PASS")
        // Do not save the synthetic photo form. Host-side checks compare the existing database.
    }

    func testManualAiPromptReviewAndCopyPreserveRecords() throws {
        app.launch()
        assertWorkspaceReady()
        let open = app.buttons["Open plan"]
        reveal(open)
        reveal(open)
        open.tap()
        let prepare = app.buttons["Prepare AI prompt"]
        reveal(prepare)
        prepare.tap()
        let prompt = app.textViews["AI prompt"]
        XCTAssertTrue(prompt.waitForExistence(timeout: 10))
        reveal(prompt)
        XCTAssertFalse((prompt.value as? String ?? "").contains("REF-7319"))
        XCTAssertTrue((prompt.value as? String ?? "").contains("Selected bill details"))
        prompt.tap()
        prepareKeyboard(for: prompt)
        prompt.typeText(" CI reviewed prompt 7319")
        closeKeyboard()
        let reviewed = try XCTUnwrap(prompt.value as? String)
        XCTAssertTrue(reviewed.contains("CI reviewed prompt 7319"))
        let copy = app.buttons["Copy AI prompt"]
        reveal(copy)
        XCTAssertTrue(app.links["Open Copilot (Microsoft, free option)"].exists)
        XCTAssertFalse(app.links["Open Claude"].exists)
        copy.tap()
        XCTAssertTrue(app.staticTexts[
            "AI prompt copied. Paste into your chosen service after reviewing the details."
        ].waitForExistence(timeout: 10))
        XCTAssertEqual(app.state, .runningForeground)

        // Paste into an unsaved local note, never into an external service.
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        // The bill-entry form is collapsed after relaunch when a saved bill
        // exists. Open a fresh, unsaved editor before testing clipboard paste.
        let addBill = app.buttons["Add a bill"]
        reveal(addBill)
        addBill.tap()
        let note = app.textViews["Additional notes"]
        XCTAssertTrue(note.waitForExistence(timeout: 10))
        reveal(note)
        pasteWithNativeMenu(into: note)
        let pasted = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", reviewed), object: note)
        XCTAssertEqual(XCTWaiter.wait(for: [pasted], timeout: 10), .completed)
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        reveal(open)
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"]))
        XCTAssertTrue(showScreen(containing: app.otherElements["Saved plans (1)"]))
        reveal(open)
        open.tap()
        reveal(prepare)
        XCTAssertFalse(app.textViews["AI prompt"].exists)
    }

    func testStoreScreenshots() throws {
        // Separate capture job only. Never run against a customer's installation.
        XCUIDevice.shared.orientation = .portrait
        func capture(_ scene: String, showing control: XCUIElement? = nil) {
            if let control {
                reveal(control)
                // Hittable only guarantees a usable tap centre. Frame the
                // section near the top for a readable store screenshot.
                let viewport = app.webViews.firstMatch.frame
                for _ in 0..<6 {
                    let offset = control.frame.minY - (viewport.minY + 20)
                    if abs(offset) < 24 { break }
                    let distance = min(max(offset, -viewport.height * 0.4), viewport.height * 0.4)
                    let start = app.coordinate(withNormalizedOffset: .zero)
                        .withOffset(CGVector(dx: viewport.minX + 8, dy: viewport.midY))
                    let end = app.coordinate(withNormalizedOffset: .zero)
                        .withOffset(CGVector(dx: viewport.minX + 8, dy: viewport.midY - distance))
                    let previous = control.frame.minY
                    // Stop the drag before lifting so inertial scrolling does
                    // not repeatedly carry the heading past the target.
                    start.press(forDuration: 0.05, thenDragTo: end,
                                withVelocity: .slow, thenHoldForDuration: 0.5)
                    if abs(control.frame.minY - previous) < 2 { break }
                }
                print("Store framing \(scene): heading=\(control.frame), viewport=\(viewport)")
                XCTAssertTrue(viewport.contains(control.frame),
                              "Store screenshot section heading must be fully visible")
            }
            let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            image.name = "Store " + scene
            image.lifetime = .keepAlways
            add(image)
        }
        app.launch()
        assertWorkspaceReady()
        // Store previews do not show the optional private reference or notes.
        // Leaving both blank removes two iPad software-keyboard interactions,
        // keeping screenshot capture within the bounded XCTest allowance.
        addSubscription(named: "Streaming subscription", referenceText: "", noteText: "")
        app.terminate()
        app.launch()
        assertWorkspaceReady()
        // Search can be exposed before the first loaded frame reaches the
        // display. Require the acknowledged bill and frame the loaded overview.
        let overview = app.staticTexts["See what needs attention"]
        XCTAssertTrue(overview.waitForExistence(timeout: 60))
        XCTAssertTrue(showScreen(containing: app.otherElements["Your bills (1)"], timeout: 10))
        let opening = app.staticTexts["Opening your device records…"]
        let loaded = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in !opening.exists }, object: app)
        XCTAssertEqual(XCTWaiter.wait(for: [loaded], timeout: 10), .completed)
        capture("01 home", showing: overview)

        let create = app.buttons["Create offline template"]
        reveal(create)
        create.tap()
        confirm()
        XCTAssertTrue(app.staticTexts["Plan saved on this device."].waitForExistence(timeout: 10))
        // The bill, saved-plan row and open plan share a title. WebKit's
        // level-2 heading identifies the open plan; query order is not stable.
        let planHeading = app.otherElements.matching(
            NSPredicate(format: "label == %@ AND value == %@", "Streaming subscription", "2")).firstMatch
        XCTAssertTrue(planHeading.waitForExistence(timeout: 5))
        let titles = app.staticTexts.matching(NSPredicate(format: "label == %@", "Streaming subscription")).allElementsBoundByIndex
        XCTAssertGreaterThanOrEqual(titles.count, 2)
        for title in titles {
            XCTAssertGreaterThan(title.frame.width, 0)
            // Narrow iPhone cards legitimately wrap the same heading to two
            // lines. Check readable height and on-screen geometry instead of
            // requiring all titles to fit on one line.
            XCTAssertLessThanOrEqual(title.frame.height, planHeading.frame.height * 2 + 2,
                "A saved bill or plan title exceeds two readable lines")
            XCTAssertLessThanOrEqual(title.frame.maxX, app.frame.maxX + 1,
                "A saved bill or plan title is clipped at the screen edge")
        }
        capture("02 plan", showing: planHeading)

        let edit = app.buttons["Edit message"]
        reveal(edit)
        edit.tap()
        capture("03 message", showing: app.staticTexts["Provider-message draft"])
        let cancel = app.buttons["Cancel message edit"]
        reveal(cancel)
        cancel.tap()

        let prepare = app.buttons["Prepare AI prompt"]
        reveal(prepare)
        prepare.tap()
        capture("04 ai-review", showing: app.staticTexts["Review your AI prompt"])
        let close = app.buttons["Close AI prompt"]
        reveal(close)
        close.tap()

        openBackupControls()
        capture("05 backups", showing: app.staticTexts["Your data and backups"])
    }

    @MainActor
    func testAppleAccessibilityAuditOnBillsAndPlan() throws {
        guard #available(iOS 17.0, *) else {
            XCTFail("Apple accessibility auditing requires an iOS 17+ test runtime.")
            return
        }
        // This audit now owns the cold simulator launch.
        app.launch()
        assertWorkspaceReady()
        XCTAssertTrue(app.images["HomeAdmin logo"].exists,
                      "The logo contains text and needs an accessible name")
        var findings: [[String: String]] = []
        func recordFindings(_ stage: String) {
            let data = (try? JSONSerialization.data(withJSONObject: findings, options: [.prettyPrinted, .sortedKeys])) ?? Data()
            let report = String(data: data, encoding: .utf8) ?? "Audit report encoding failed"
            print("Apple accessibility findings: " + report)
            let attachment = XCTAttachment(string: report)
            attachment.name = "Apple accessibility findings: " + stage
            attachment.lifetime = .keepAlways
            add(attachment)
        }
        func audit(_ stage: String) throws {
            print("Apple accessibility audit: " + stage)
            let web = app.webViews.firstMatch.frame
            print("Portrait safe-area geometry: app=\(app.frame), web=\(web)")
            XCTAssertGreaterThan(web.minY, app.frame.minY,
                                 "Scrolling web content must stay below the status bar")
            XCTAssertLessThanOrEqual(web.maxY, app.frame.maxY,
                                     "Web content must remain inside the app window")
            try app.performAccessibilityAudit { issue in
                let element = issue.element
                findings.append([
                    "stage": stage,
                    "audit_type": String(describing: issue.auditType),
                    "summary": issue.compactDescription,
                    "details": issue.detailedDescription,
                    "element_type": element.map { String(describing: $0.elementType) } ?? "Unavailable",
                    "element_label": element?.label ?? "Unavailable",
                    "element_frame": element.map { String(describing: $0.frame) } ?? "Unavailable"
                ])
                if let data = try? JSONSerialization.data(withJSONObject: findings.last ?? [:], options: [.sortedKeys]),
                   let report = String(data: data, encoding: .utf8) {
                    print("Apple accessibility finding: " + report)
                }
                // Collect every issue and view before failing the aggregate.
                // No finding is accepted or excluded from the final assertion.
                return true
            }
            recordFindings(stage)
            let screen = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            screen.name = "Accessibility audit: " + stage
            screen.lifetime = .keepAlways
            add(screen)
        }
        try audit("initial bill-entry screen")

        let open = app.buttons["Open plan"]
        let webView = app.webViews.firstMatch
        showScreen(containing: open)
        for _ in 0..<8 {
            let frame = open.frame
            let centre = CGPoint(x: frame.midX, y: frame.midY)
            if webView.frame.contains(centre) && open.isHittable { break }
            webView.swipeUp()
        }
        XCTAssertTrue(open.isHittable, "The saved plan control should be reachable after scrolling the WebView")
        try audit("saved bill and plan controls")
        reveal(open)
        open.tap()
        let nextSteps = app.staticTexts["Next Steps"]
        reveal(nextSteps)
        try audit("saved-plan content")

        let edit = app.buttons["Edit message"]
        reveal(edit)
        edit.tap()
        let subject = app.textFields["Message subject"]
        reveal(subject)
        try audit("message editor")
        let cancel = app.buttons["Cancel message edit"]
        reveal(cancel)
        cancel.tap()

        let prepare = app.buttons["Prepare AI prompt"]
        reveal(prepare)
        prepare.tap()
        let copyPrompt = app.buttons["Copy AI prompt"]
        reveal(copyPrompt)
        try audit("AI prompt review and copy controls")
        app.buttons["Close AI prompt"].tap()

        // Reveal the entire footer rather than relying on off-screen tree
        // presence. Do not activate email or open external pages during QA.
        let email = app.links["Email TenaciousPL support"]
        let privacy = app.links["App privacy policy"]
        reveal(privacy)
        for link in [email, privacy] {
            XCTAssertTrue(link.exists)
            XCTAssertTrue(link.isHittable)
            XCTAssertTrue(app.frame.contains(link.frame), "Footer link is partly outside the display")
            print("Footer link geometry: label=\(link.label), frame=\(link.frame)")
        }
        try audit("support and privacy footer")
        XCTAssertTrue(findings.isEmpty, "Apple accessibility audit found \(findings.count) issue(s); see the complete findings attachment.")
    }

    @MainActor
    func testDistinctSyntheticBillPagesApplyToUnsavedDraft() throws {
        app.launch()
        assertWorkspaceReady()
        exerciseBillPhotoReviewAndCancellation()
    }

}











