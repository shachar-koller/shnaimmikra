import Foundation
import XCTest
@testable import ShnayimCore

// Ports of the web app's storage, sync and reader tests (tests/aliyah.test.js, preferences.test.js, reader.test.js).

private let key = "5787:Bereshit"
private func checked(_ reading: Reading) -> [String: Bool] { wholeReadingPatch(reading, checked: true) }
private func repository(_ values: [String: String] = [:]) -> Repository {
    let storage = MemoryStorage()
    storage.values = values
    return Repository(storage: storage)
}

final class FakeCloud: CloudAdapter {
    var progress: [String: [String: Bool]] = [:]
    var profile: [String: JSONValue]?
    var offline = false
    var writes: [[String: Bool]] = []
    var profileWrites: [[String: JSONValue]] = []

    var places: [SavedPlace] = []
    var revisions = Revisions()
    var pulls: [Revisions] = []
    /// Runs once, in the middle of a sync.
    var duringPull: (@MainActor () -> Void)?

    func pull(userId: String, known: Revisions) async throws -> RemoteState {
        if offline { throw DataError("offline") }
        pulls.append(known)
        if let work = duringPull {
            duringPull = nil
            await work()
            // Lets anything it started get as far as it can before this sync goes on.
            await MainActor.run {}
        }
        let same = revisions.progress != nil && revisions.progress == known.progress
        return RemoteState(progress: same ? nil : progress, profile: profile, places: places, revisions: revisions)
    }
    func writePlaces(userId: String, _ sent: [SavedPlace]) async throws {
        if offline { throw DataError("offline") }
        for place in sent {
            if let current = places.first(where: { $0.year == place.year && $0.id == place.id }), current.at >= place.at { continue }
            places.removeAll { $0.year == place.year && $0.id == place.id }
            places.append(place)
        }
    }
    func writeProgress(userId: String, key: String, patch: [String: Bool]) async throws {
        if offline { throw DataError("offline") }
        if let revision = revisions.progress { revisions.progress = revision + 1 }
        writes.append(patch)
        progress[key] = (progress[key] ?? [:]).merging(patch) { _, new in new }
    }
    func writeProfile(userId: String, patch: [String: JSONValue]) async throws {
        if offline { throw DataError("offline") }
        profileWrites.append(patch)
        profile = (profile ?? [:]).merging(patch) { _, new in new }
    }
    func clear(userId: String) async throws {
        if offline { throw DataError("offline") }
        progress = [:]
    }
}

final class RepositoryTests: XCTestCase {
    func testPendingEditsOverlayRefreshedRecordsAndAcknowledgeIndependently() throws {
        let start = JSON.string(.object(["progress": .object([key: .object(checked(.mikra1).mapValues(JSONValue.bool))])]))
        let repo = repository([storageKey("alice"): start])
        try repo.reading("alice", key: key, patch: ["mikra1_4": false])
        let sent = try repo.read("alice").pending
        XCTAssertEqual(pendingValues(sent.progress[key]!), ["mikra1_4": .bool(false)])
        try repo.acceptRemote("alice", RemoteState(progress: [key: checked(.mikra1).merging(["mikra2_6": true]) { $1 }], profile: nil))
        XCTAssertEqual(readingCount(try repo.read("alice").data.progress[key], .mikra1), 6)
        XCTAssertEqual(readingCount(try repo.read("alice").data.progress[key], .mikra2), 1)
        try repo.reading("alice", key: key, patch: ["mikra1_4": true])
        try repo.acknowledge("alice", sent: SentChanges(progress: sent.progress, profile: sent.profile))
        XCTAssertEqual(pendingValues(try repo.read("alice").pending.progress[key]!), ["mikra1_4": .bool(true)])
        XCTAssertNil(try repo.read(nil).data.progress[key])
    }

    func testResetKeepsOnlyLaterEditsAndGuestImportStaysSeparate() throws {
        let repo = repository()
        try repo.reading("alice", key: key, patch: ["mikra1_1": true])
        try repo.requestReset("alice")
        let reset = try repo.read("alice").pending.reset!
        try repo.reading("alice", key: key, patch: ["mikra2_4": true])
        try repo.acknowledgeReset("alice", resetId: reset)
        let progress = try repo.read("alice").data.progress[key]
        XCTAssertEqual(readingCount(progress, .mikra1), 0)
        XCTAssertEqual(readingCount(progress, .mikra2), 1)
        XCTAssertEqual(try repo.read("bob").data.progress, [:])
        try repo.reading(nil, key: key, patch: ["onkelos_3": true])
        try repo.importData("alice", try repo.read(nil).data, settings: false)
        XCTAssertEqual(readingCount(try repo.read("alice").data.progress[key], .onkelos), 1)
        XCTAssertEqual(readingCount(try repo.read(nil).data.progress[key], .mikra2), 0)
    }

    func testDeviceChoicesFillSettingsTheAccountNeverSaved() throws {
        let repo = repository()
        try repo.settings("account", patch: ["theme": .string("midnight"), "glass": JSONValue(35), "confetti": .bool(true), "peirushName": .string("Ramban")])
        let pending = try repo.read("account").pending
        try repo.acknowledge("account", sent: SentChanges(profile: pending.profile))
        try repo.acceptRemote("account", RemoteState(progress: [:], profile: [
            "israel": .bool(false), "commentary": .string("onkelos"), "theme": .null, "glass": JSONValue(70), "confetti": .null, "peirushName": .null,
        ]))
        XCTAssertEqual(pendingValues(try repo.read("account").pending.profile), ["theme": .string("midnight"), "peirushName": .string("Ramban")])
        XCTAssertEqual(try repo.read("account").data.preferences.glass, 70)
        let fresh = repository()
        try fresh.acceptRemote("account", RemoteState(progress: [:], profile: ["israel": .bool(false), "commentary": .string("onkelos"), "theme": .null, "glass": .null]))
        XCTAssertFalse(try fresh.read("account").hasPending)
    }

    func testClearingTheCustomPeirushSendsTheDefault() throws {
        let repo = repository()
        try repo.settings("alice", patch: ["peirushName": .string("Ramban")])
        try repo.acknowledge("alice", sent: SentChanges(profile: try repo.read("alice").pending.profile))
        try repo.settings("alice", patch: ["peirushName": .null])
        XCTAssertNil(try repo.read("alice").data.settings["peirushName"])
        XCTAssertEqual(pendingValues(try repo.read("alice").pending.profile), ["peirushName": .string("Rashi")])
    }

    func testGuestsHaveNoPendingAndIdenticalWritesAreSkipped() throws {
        let storage = MemoryStorage()
        let repo = Repository(storage: storage)
        try repo.reading(nil, key: key, patch: ["mikra1_1": true])
        XCTAssertFalse(try repo.read(nil).hasPending)
        storage.failWrites = true
        // Nothing changes, so nothing is written and nothing fails.
        XCTAssertNoThrow(try repo.reading(nil, key: key, patch: ["mikra1_1": true]))
        XCTAssertThrowsError(try repo.reading(nil, key: key, patch: ["mikra1_2": true]))
    }

    func testUnsupportedStorageVersionIsRefused() {
        let repo = repository([storageKey("alice"): #"{"storageVersion":3,"progress":{}}"#])
        XCTAssertThrowsError(try repo.read("alice"))
    }
}

@MainActor
final class SyncTests: XCTestCase {
    func testOfflineDevicesMergeDifferentAliyosAndUntouchedCachesNeverUpload() async throws {
        let cloud = FakeCloud()
        cloud.progress = [key: checked(.mikra1)]
        cloud.offline = true
        let a = repository(), b = repository()
        try a.reading("alice", key: key, patch: ["mikra1_2": false])
        try b.reading("alice", key: key, patch: ["mikra1_3": false, "mikra2_7": true])
        let engineA = SyncEngine(repository: a, cloud: cloud, userId: "alice")
        let engineB = SyncEngine(repository: b, cloud: cloud, userId: "alice")
        do {
            try await engineA.sync()
            XCTFail("Expected offline")
        } catch {}
        XCTAssertTrue(try a.read("alice").hasPending)
        cloud.offline = false
        try await engineB.sync()
        try await engineA.sync()
        try await engineB.sync()
        for repo in [a, b] {
            let progress = try repo.read("alice").data.progress[key]
            XCTAssertEqual(readingCount(progress, .mikra1), 5)
            XCTAssertEqual(progress?["mikra2_7"], true)
            XCTAssertFalse(try repo.read("alice").hasPending)
        }
        XCTAssertEqual(cloud.writes, [["mikra1_3": false, "mikra2_7": true], ["mikra1_2": false]])
        try await engineA.sync()
        XCTAssertEqual(cloud.writes.count, 2)
        await engineA.stop()
        await engineB.stop()
    }

    func testTwoDevicesShareSettings() async throws {
        let cloud = FakeCloud()
        cloud.profile = ["israel": .bool(false), "commentary": .string("onkelos")]
        let a = repository(), b = repository()
        let engineA = SyncEngine(repository: a, cloud: cloud, userId: "alice")
        let engineB = SyncEngine(repository: b, cloud: cloud, userId: "alice")
        try a.settings("alice", patch: ["theme": .string("midnight"), "glass": JSONValue(35), "defaultReaderMode": .string("classic")])
        try await engineA.sync()
        try await engineB.sync()
        XCTAssertEqual(try b.read("alice").data.theme, "midnight")
        XCTAssertEqual(try b.read("alice").data.preferences.glass, 35)
        XCTAssertEqual(try b.read("alice").data.preferences.defaultReaderMode, .classic)
        try b.settings("alice", patch: ["theme": .string("forest")])
        try await engineB.sync()
        try await engineA.sync()
        XCTAssertEqual(try a.read("alice").data.theme, "forest")
        XCTAssertEqual(try a.read("alice").data.preferences.glass, 35)
        XCTAssertFalse(try a.read("alice").hasPending || b.read("alice").hasPending)
        await engineA.stop()
        await engineB.stop()
    }

    func testAnUnchangedAccountIsNotDownloadedAgain() async throws {
        let cloud = FakeCloud()
        cloud.revisions = Revisions(progress: 1, places: 0)
        cloud.progress = [key: ["mikra1_1": true]]
        let repo = repository()
        let engine = SyncEngine(repository: repo, cloud: cloud, userId: "alice")
        try await engine.sync()
        try await engine.sync()
        XCTAssertEqual(cloud.pulls, [Revisions(), Revisions(progress: 1, places: 0)])
        XCTAssertEqual(try repo.read("alice").data.progress, [key: ["mikra1_1": true]])
        try repo.reading("alice", key: key, patch: ["mikra2_1": true])
        try await engine.sync()
        XCTAssertEqual(try repo.read("alice").data.progress, [key: ["mikra1_1": true, "mikra2_1": true]])
        await engine.stop()
    }

    func testTheLatestReadingPlaceWinsOnEveryDevice() async throws {
        let cloud = FakeCloud()
        let phone = ReaderStore(store: MemorySettingsStore()), tablet = ReaderStore(store: MemorySettingsStore())
        var moved: [SavedPlace] = []
        let a = SyncEngine(repository: repository(), cloud: cloud, userId: "alice", places: phone)
        let b = SyncEngine(repository: repository(), cloud: cloud, userId: "alice", places: tablet, onPlaces: { moved += $0 })
        let early = ReaderPosition(aliyah: 1, ref: "7:1"), late = ReaderPosition(aliyah: 4, ref: "9:8", part: .second, end: true)
        tablet.savePosition(owner: "alice", year: 5787, id: "Noach", early, now: 100)
        phone.savePosition(owner: "alice", year: 5787, id: "Noach", late, now: 200)
        phone.savePosition(owner: nil, year: 5787, id: "Bereshit", early, now: 200)
        try await a.sync()
        try await b.sync()
        XCTAssertEqual(cloud.places, [SavedPlace(year: 5787, id: "Noach", at: 200, position: late)])
        XCTAssertEqual(moved, cloud.places)
        XCTAssertEqual(tablet.position(owner: "alice", year: 5787, id: "Noach"), late)
        XCTAssertTrue(phone.unsentPlaces(owner: "alice").isEmpty && tablet.unsentPlaces(owner: "alice").isEmpty)
        // The account decides what was latest, so a phone whose clock ran ahead still follows it.
        cloud.places = [SavedPlace(year: 5787, id: "Noach", at: 150, position: early)]
        try await a.sync()
        XCTAssertEqual(phone.position(owner: "alice", year: 5787, id: "Noach"), early)
        // One still to be sent is kept.
        tablet.savePosition(owner: "alice", year: 5787, id: "Noach", late, now: 160)
        XCTAssertTrue(tablet.acceptPlaces(owner: "alice", cloud.places).isEmpty)
        await a.stop()
        await b.stop()
    }

    func testLeavingSendsAPlaceSavedDuringARunningSync() async throws {
        let cloud = FakeCloud(), places = ReaderStore(store: MemorySettingsStore())
        let place = ReaderPosition(aliyah: 3, ref: "8:1")
        cloud.revisions = Revisions(progress: 0, places: 0)
        let engine = SyncEngine(repository: repository(), cloud: cloud, userId: "alice", places: places)
        var leaving: Task<Void, Error>?
        cloud.duringPull = {
            places.savePosition(owner: "alice", year: 5787, id: "Noach", place)
            leaving = Task { try await engine.flush() }
        }
        try await engine.sync()
        try await leaving?.value
        XCTAssertEqual(cloud.places.map(\.position), [place])
        XCTAssertTrue(places.unsentPlaces(owner: "alice").isEmpty)
        let pulls = cloud.pulls
        XCTAssertEqual(pulls, [Revisions(), Revisions(progress: 0)])
        try await engine.flush()
        XCTAssertEqual(cloud.pulls, pulls)
        await engine.stop()
    }

    func testClearPersistsTheResetBeforeContactingTheServer() async throws {
        let cloud = FakeCloud()
        cloud.progress = [key: checked(.mikra1)]
        let repo = repository()
        let engine = SyncEngine(repository: repo, cloud: cloud, userId: "alice")
        try await engine.sync()
        XCTAssertEqual(readingCount(try repo.read("alice").data.progress[key], .mikra1), 7)
        cloud.offline = true
        do { try await engine.clear(); XCTFail("Expected offline") } catch {}
        XCTAssertNotNil(try repo.read("alice").pending.reset)
        cloud.offline = false
        try await engine.sync()
        XCTAssertEqual(try repo.read("alice").data.progress, [:])
        XCTAssertEqual(cloud.progress, [:])
        XCTAssertFalse(try repo.read("alice").hasPending)
        await engine.stop()
    }

    func testConcurrentSyncsShareOneRun() async throws {
        let cloud = FakeCloud()
        let repo = repository()
        try repo.reading("alice", key: key, patch: ["mikra1_1": true])
        var states: [SyncStatus] = []
        let engine = SyncEngine(repository: repo, cloud: cloud, userId: "alice", onState: { states.append($0) })
        var second: Task<Void, Error>?
        cloud.duringPull = { second = Task { try await engine.sync() } }
        try await engine.sync()
        try await second?.value
        XCTAssertEqual(cloud.writes.count, 1)
        XCTAssertEqual(states.filter { $0 == .syncing }.count, 1)
        XCTAssertEqual(states.last, .ok)
        await engine.stop()
    }
}

final class CatchUpAndReminderTests: XCTestCase {
    private let calendar = ParshaCalendar.shared
    private let finished = checked(.mikra1).merging(checked(.mikra2)) { $1 }.merging(checked(.rashi)) { $1 }

    func testTodayIsGregorianAndFollowsTheTimeZoneAcrossClockChanges() {
        let newYork = TimeZone(identifier: "America/New_York")!
        let lateSaturday = Date(timeIntervalSince1970: 1_793_505_600) // 2026-11-01 04:00 UTC, midnight there.
        XCTAssertEqual(LocalDay.today(lateSaturday, timeZone: newYork), LocalDay(year: 2026, month: 11, day: 1))
        XCTAssertEqual(LocalDay.today(lateSaturday.addingTimeInterval(-1), timeZone: newYork), LocalDay(year: 2026, month: 10, day: 31))
        // The clocks go back that night, so the day lasts 25 hours.
        XCTAssertEqual(LocalDay(year: 2026, month: 11, day: 1).date(timeZone: newYork), lateSaturday)
        XCTAssertEqual(LocalDay.today(lateSaturday.addingTimeInterval(25 * 3600 - 1), timeZone: newYork), LocalDay(year: 2026, month: 11, day: 1))
        XCTAssertEqual(LocalDay(year: 2026, month: 11, day: 2).date(timeZone: newYork), lateSaturday.addingTimeInterval(25 * 3600))
    }

    func testCatchingUpStartsAtTheFirstParshaWithChecks() {
        let rows = calendar.schedule(year: 5787)
        let week = currentParsha(rows, today: LocalDay(year: 2026, month: 11, day: 8))
        XCTAssertEqual(week.id, "Toldot")
        func ids(_ progress: [String: ParshaProgress]) -> [String] { catchUpRows(rows, week: week) { progress[$0] ?? [:] }.map(\.id) }
        XCTAssertEqual(ids([:]), [])
        XCTAssertEqual(ids(["Toldot": ["mikra1_1": true]]), [])
        XCTAssertEqual(ids(["Noach": ["rashi_4": true], "Vayera": finished]), ["Noach", "Lech-Lecha", "Chayei Sara"])
    }

    func testTheNextReadingFollowsEitherWayOfLearning() {
        let byAliyah = aliyahCompletionPatch(0, .onkelos).merging(aliyahCompletionPatch(1, .onkelos)) { $1 }
        XCTAssertEqual(nextReading(byAliyah, commentary: .onkelos)?.reading, .mikra1)
        XCTAssertEqual(nextReading(byAliyah, commentary: .onkelos)?.aliyah, 2)
        let byReading = checked(.mikra1).merging(["mikra2_1": true]) { $1 }
        XCTAssertEqual(nextReading(byReading, commentary: .onkelos)?.reading, .mikra2)
        XCTAssertEqual(nextReading(byReading, commentary: .onkelos)?.aliyah, 1)
        XCTAssertNil(nextReading(finished, commentary: .onkelos))
    }

    private func plan(_ data: AppData, minutes: Int = 0, limit: Int = 60) -> [PlannedReminder] {
        // Sunday of the week of Noach.
        planReminders(data: data, calendar: calendar, today: LocalDay(year: 2026, month: 10, day: 11), minutesNow: minutes, limit: limit) { _, _ in .onkelos }
    }

    func testRemindersSayWhatIsNextAndSkipFinishedWeeks() {
        var data = AppData.empty()
        XCTAssertEqual(plan(data), [])
        data.settings["reminderDays"] = .array([JSONValue(0), JSONValue(2)])
        data.settings["reminderTime"] = .string("19:00")
        data.progress["5787:Noach"] = checked(.mikra1)
        let first = plan(data)
        XCTAssertEqual(first.count, 60)
        XCTAssertEqual(first[0], PlannedReminder(day: LocalDay(year: 2026, month: 10, day: 11), title: "Shnayim Mikra: Noach", body: "Next: Mikra II, Rishon. 1 of 3 done."))
        XCTAssertEqual(first[1].day, LocalDay(year: 2026, month: 10, day: 13))
        XCTAssertEqual(first[2].title, "Shnayim Mikra: Lech Lecha")
        XCTAssertEqual(first[2].body, "Next: Mikra I, Rishon.")
        XCTAssertTrue(first[59].body.hasSuffix("Open the app to keep reminders coming."))
        XCTAssertEqual(plan(data, minutes: 19 * 60)[0].day, LocalDay(year: 2026, month: 10, day: 13), "today's time has passed")
        data.progress["5787:Noach"] = finished
        XCTAssertEqual(plan(data)[0].title, "Shnayim Mikra: Lech Lecha")
    }

    func testOneDayAWeekStillFillsThePlanAcrossCycles() {
        var data = AppData.empty()
        data.settings["reminderDays"] = .array([JSONValue(4)])
        let planned = plan(data)
        XCTAssertEqual(planned.count, 60)
        XCTAssertEqual(planned.last!.day.number - planned[0].day.number, 59 * 7)
    }
}

final class ReadingTests: XCTestCase {
    func testAPickDecidesThenTheChecksThenTheDefault() {
        XCTAssertEqual(commentaryChoice([:], picked: nil, fallback: .both), .both)
        XCTAssertEqual(commentaryChoice(["rashi_1": true], picked: nil), .rashi)
        XCTAssertEqual(commentaryChoice(["rashi_1": true, "onkelos_2": true], picked: nil, fallback: .rashi), .rashi)
        XCTAssertEqual(commentaryChoice(["rashi_1": true], picked: .onkelos), .onkelos)
    }

    func testOneCommentaryCountsAndAFinishedOneAlwaysDoes() {
        let mixed: ParshaProgress = ["onkelos_1": true, "onkelos_2": true, "rashi_3": true, "rashi_4": true, "rashi_5": true]
        XCTAssertEqual(countedCommentary(mixed, .onkelos), .onkelos)
        XCTAssertEqual(countedCommentary(mixed, .rashi), .rashi)
        XCTAssertEqual(countedCommentary(mixed, .both), .rashi)
        XCTAssertEqual(countedCommentary([:], .both), .onkelos)
        XCTAssertEqual(countedCommentary(checked(.onkelos), .rashi), .onkelos)
        XCTAssertEqual(listedCommentaries([:], .rashi), [.rashi])
        XCTAssertEqual(listedCommentaries([:], .both), [.onkelos, .rashi])
        XCTAssertEqual(listedCommentaries(checked(.onkelos), .rashi), [.onkelos, .rashi])
    }

    func testOnlyRashisNameGetsRashisWords() {
        for name in ["Rashi", "rashi", "רש״י", "רש\"י", "רשי"] { XCTAssertTrue(isRashi(name), name) }
        for name in ["Ramban", "Rashi and Ramban", "Rashbam"] { XCTAssertFalse(isRashi(name), name) }
    }

    func testMixedCommentaryNeverCompletesTheThirdReading() {
        var progress = checked(.mikra1).merging(checked(.mikra2)) { $1 }
        for index in 0..<4 { progress[aliyahField(.onkelos, index)] = true }
        for index in 4..<7 { progress[aliyahField(.rashi, index)] = true }
        XCTAssertEqual(steps(progress), 2)
        XCTAssertFalse(isComplete(progress))
        XCTAssertEqual(aliyahSteps(progress, .onkelos), 18)
    }

    func testPreferencesValidation() {
        XCTAssertTrue(validPreferences(["reminderDays": .array([JSONValue(0), JSONValue(6)]), "reminderTime": .string("23:59")]))
        XCTAssertFalse(validPreferences(["reminderDays": .array([JSONValue(1), JSONValue(1)])]))
        XCTAssertFalse(validPreferences(["reminderTime": .string("24:00")]))
        XCTAssertFalse(validPreferences(["glass": .number(50.5)]))
        XCTAssertFalse(validPreferences(["lightTheme": .string("midnight")]))
        XCTAssertEqual(Preferences([:]).defaultReaderMode, nil)
        XCTAssertEqual(Preferences(["defaultReaderMode": .string("cards")]).defaultReaderMode, .cards)
    }
}

final class ReaderTests: XCTestCase {
    static let textDirectory = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("public/chumash/v2")
    let library = TextLibrary(directory: ReaderTests.textDirectory)

    func testEveryParshaLoadsWithSevenAliyosAndAllVerses() throws {
        var total = 0
        for id in ParshaCalendar.shared.ids {
            let parsha = try library.load(id)
            XCTAssertEqual(parsha.aliyot.count, 7, id)
            for aliyah in parsha.aliyot {
                XCTAssertFalse(aliyah.verses.isEmpty, id)
                for verse in aliyah.verses {
                    XCTAssertNotNil(verse.torah, "\(id) \(verse.ref)")
                    XCTAssertNotNil(verse.onkelos, "\(id) \(verse.ref)")
                }
            }
            total += parsha.aliyot.reduce(0) { $0 + $1.verses.count }
        }
        XCTAssertEqual(total, 5846)
    }

    func testFormatsAndBreaksSurvive() throws {
        let bereshit = try library.load("Bereshit")
        let first = bereshit.aliyot[0].verses[0]
        XCTAssertEqual(first.ref, "1:1")
        XCTAssertEqual(first.torah?.first, .formatted(.big, "בְּ"))
        let parts = ParshaCalendar.shared.ids.flatMap { id in
            (try? library.load(id))?.aliyot.flatMap { $0.verses.flatMap { ($0.torah ?? []) + ($0.onkelos ?? []) } } ?? []
        }
        XCTAssertEqual(parts.filter { $0 == .petuchah }.count, 291)
        XCTAssertEqual(parts.filter { $0 == .setumah }.count, 379)
    }

    func testStepsWalkAnAliyahStopAtItsEndAndGoBackAcrossBoundaries() throws {
        let parsha = try library.load("Bereshit")
        var position = resolvePosition(parsha, .start(0))
        XCTAssertEqual(position.ref, "1:1")
        XCTAssertEqual(stepPasuk(parsha, position, -1), position)
        let count = parsha.aliyot[0].verses.count
        for _ in 0..<(count - 1) { position = stepPasuk(parsha, position, 1) }
        XCTAssertEqual(position.ref, "2:3")
        position = stepPasuk(parsha, position, 1)
        XCTAssertTrue(position.end)
        XCTAssertEqual(stepPasuk(parsha, position, 1), position)
        XCTAssertEqual(stepPasuk(parsha, position, -1), ReaderPosition(aliyah: 0, ref: "2:3"))
        XCTAssertEqual(stepPasuk(parsha, resolvePosition(parsha, .start(1)), -1), ReaderPosition(aliyah: 0, ref: "2:3"))
        XCTAssertEqual(pasukLocation(parsha, ReaderPosition(aliyah: 0, ref: "2:3")).number, count)
    }

    func testReadingProgressCountsEachReading() throws {
        let parsha = try library.load("Bereshit")
        let total = parsha.aliyot.reduce(0) { $0 + $1.verses.count }
        XCTAssertEqual(parshaReadingProgress(parsha, resolvePosition(parsha, .start(0)), mode: .flow, choice: .onkelos).value, 1)
        XCTAssertEqual(parshaReadingProgress(parsha, resolvePosition(parsha, .start(0)), mode: .flow, choice: .onkelos).total, total * 3)
        var position = resolvePosition(parsha, .start(0))
        position.part = .second
        XCTAssertEqual(parshaReadingProgress(parsha, position, mode: .cards, choice: .onkelos).value, 3)
        XCTAssertEqual(parshaReadingProgress(parsha, position, mode: .classic, choice: .onkelos).value, 1)
        let end = ReaderPosition(aliyah: 6, ref: parsha.aliyot[6].verses.last!.ref, end: true)
        XCTAssertEqual(parshaReadingProgress(parsha, end, mode: .flow, choice: .onkelos).value, total * 3)
    }

    func testPositionsFromStorageAreCleaned() throws {
        let parsha = try library.load("Noach")
        XCTAssertEqual(ReaderPosition.clean(try JSON.parse(#"{"aliyah":9}"#)), .start())
        XCTAssertEqual(ReaderPosition.clean(try JSON.parse(#"{"aliyah":2,"ref":"7:1","part":"weird","end":1}"#)),
                       ReaderPosition(aliyah: 2, ref: "7:1"))
        XCTAssertEqual(resolvePosition(parsha, ReaderPosition(aliyah: 0, ref: "50:1", part: .second)).ref, parsha.aliyot[0].verses[0].ref)
    }

    func testRashiIsWholeAndKeepsItsCommentsApart() throws {
        let verses = try ParshaCalendar.shared.ids.flatMap { try library.load($0).aliyot.flatMap(\.verses) }
        XCTAssertEqual(verses.filter { $0.rashi != nil }.count, 3902)
        XCTAssertEqual(verses.reduce(0) { $0 + ($1.rashi?.count ?? 0) }, 7850)
        let first = try library.load("Bereshit").aliyot[0].verses
        guard case .formatted(.bold, let opening)? = first[0].rashi?.first?.first else { return XCTFail("No opening words") }
        XCTAssertTrue(opening.hasPrefix("בראשית"))
        XCTAssertNil(first[2].rashi)
    }

    func testPartsFollowTheChoice() throws {
        XCTAssertEqual(listed(["Mikra I", "Mikra II", "Rashi"]), "Mikra I, Mikra II and Rashi")
        XCTAssertEqual(pasukParts(.rashi), [.first, .rashi, .second])
        XCTAssertEqual(pasukParts(.both), [.first, .targum, .rashi, .second])
        XCTAssertEqual(shownPart(.rashi, .onkelos), .targum)
        XCTAssertEqual(shownPart(.targum, .rashi), .rashi)
        XCTAssertEqual(shownPart(.second, .rashi), .second)
        let parsha = try library.load("Bereshit")
        let place = ReaderPosition(aliyah: 0, ref: "1:1", part: .rashi)
        XCTAssertEqual(parshaReadingProgress(parsha, place, mode: .flow, choice: .both).value, 3)
        XCTAssertEqual(parshaReadingProgress(parsha, place, mode: .flow, choice: .onkelos).value, 2)
    }

    func testAPickKeepsItsPlaceAndIsSentOnce() {
        let store = ReaderStore(store: MemorySettingsStore()), place = ReaderPosition(aliyah: 2, ref: "7:17")
        store.savePosition(owner: "alice", year: 5787, id: "Noach", place, now: 100)
        store.saveCommentary(owner: "alice", year: 5787, id: "Noach", .both, now: 200)
        XCTAssertEqual(store.position(owner: "alice", year: 5787, id: "Noach"), place)
        store.savePosition(owner: "alice", year: 5787, id: "Noach", place, now: 300)
        let sent = store.unsentPlaces(owner: "alice")
        XCTAssertEqual(sent, [SavedPlace(year: 5787, id: "Noach", at: 300, position: place, commentary: .both, picked: true)])
        store.acknowledgePlaces(owner: "alice", sent)
        store.savePosition(owner: "alice", year: 5787, id: "Noach", place, now: 400)
        XCTAssertEqual(store.unsentPlaces(owner: "alice").first?.picked, false)
        store.acknowledgePlaces(owner: "alice", store.unsentPlaces(owner: "alice"))
        XCTAssertEqual(store.acceptPlaces(owner: "alice", [SavedPlace(year: 5787, id: "Noach", at: 1, position: place, commentary: .rashi)]).count, 1)
        XCTAssertEqual(store.commentary(owner: "alice", year: 5787, id: "Noach"), .rashi)
        store.clearCommentaries(owner: "alice")
        XCTAssertNil(store.commentary(owner: "alice", year: 5787, id: "Noach"))
        XCTAssertEqual(store.unsentPlaces(owner: "alice").first?.picked, true)
    }

    func testBookmarksAreScopedToOwnerCycleAndParsha() {
        let store = ReaderStore(store: MemorySettingsStore())
        store.savePosition(owner: nil, year: 5787, id: "Noach", ReaderPosition(aliyah: 3, ref: "8:1", part: .targum))
        XCTAssertEqual(store.position(owner: nil, year: 5787, id: "Noach"), ReaderPosition(aliyah: 3, ref: "8:1", part: .targum))
        XCTAssertEqual(store.position(owner: "alice", year: 5787, id: "Noach"), .start())
        XCTAssertEqual(store.position(owner: nil, year: 5788, id: "Noach"), .start())
        XCTAssertEqual(store.mode(owner: "alice"), .flow)
        store.saveMode(owner: "alice", .cards)
        XCTAssertEqual(store.mode(owner: "alice"), .cards)
        XCTAssertEqual(store.mode(owner: nil), .flow)
    }

    func testCompletionPatchesAndMarkCounts() {
        XCTAssertEqual(aliyahCompletionPatch(2, .onkelos), ["mikra1_3": true, "mikra2_3": true, "onkelos_3": true])
        XCTAssertEqual(aliyahCompletionPatch(2, .rashi), ["mikra1_3": true, "mikra2_3": true, "rashi_3": true])
        XCTAssertEqual(aliyahCompletionPatch(2, .both), ["mikra1_3": true, "mikra2_3": true, "onkelos_3": true, "rashi_3": true])
        XCTAssertEqual(mikraPatch(.mikra2, 0), ["mikra2_1": true])
        XCTAssertEqual(aliyahMarkCount(["mikra1_1": true, "rashi_1": true, "onkelos_2": true], 0, .rashi), 2)
        XCTAssertEqual(aliyahMarkCount(["mikra1_1": true, "rashi_1": true, "onkelos_2": true], 0, .onkelos), 1)
        XCTAssertTrue(isMarked(["mikra1_1": true, "mikra2_1": true], mikraPatch(.mikra1, 0)))
    }

    func testSlugs() {
        XCTAssertEqual(textSlug("Beha'alotcha"), "beha-alotcha")
        XCTAssertEqual(textSlug("Achrei Mot"), "achrei-mot")
        XCTAssertEqual(textSlug("Lech-Lecha"), "lech-lecha")
        XCTAssertEqual(Set(ParshaCalendar.shared.ids.map(textSlug)).count, ParshaCalendar.shared.ids.count)
    }
}
