import Foundation
import Observation
import ShnayimCore
import UIKit

/// The session (guest or account, sync) and what the tracker shows. Ported from
/// src/session.js and the state at the top of src/ui.js.
@MainActor
@Observable
final class AppModel {
    enum Tab: String, CaseIterable, Identifiable {
        case tracker, chumash, settings, account
        var id: String { rawValue }
        var label: String { rawValue.capitalized }
    }

    let auth = AuthService()
    private let repository = Repository(storage: FileRecordStorage())
    private let defaults = UserDefaults.standard
    /// Reading places, shared by the reader and sync.
    @ObservationIgnored let places = ReaderStore(store: DefaultsSettingsStore())
    @ObservationIgnored private var engine: SyncEngine?
    @ObservationIgnored private var queue: Task<Void, Never>?
    @ObservationIgnored private var initialized = false
    @ObservationIgnored private var listening = false
    let calendar = ParshaCalendar.shared
    @ObservationIgnored private(set) var reader: ReaderController!

    private(set) var user: AccountUser?
    private(set) var data: AppData = .empty()
    private(set) var status: SyncStatus = .local
    private(set) var storageOK = true
    /// Syncs failed in a row. One is usually the phone waking up, and fixes itself.
    private var failures = 0
    var syncProblem: Bool { !storageOK || failures > 1 }
    private(set) var ready: Bool
    var guestChosen: Bool {
        didSet { defaults.set(guestChosen ? true : nil, forKey: "shnaim-mikra-guest-choice") }
    }

    var tab: Tab = .tracker {
        didSet {
            if oldValue == .chumash && tab != .chumash { reader.left() }
            if oldValue != tab { statusMessage = ""; undo = nil }
        }
    }
    var year: Int
    /// The selected parsha, or nil for this week's.
    var chosen: String?
    /// The sefer the list shows, or nil to follow the selected parsha.
    var activeSefer: Int?
    var expanded: [String: Set<Reading>] = [:]
    /// Set when a parsha was just finished, for its "Yasher koach" line.
    var completedFeedback: String?
    /// Counts celebrations, so each one plays its confetti once.
    var celebration = 0
    var today = LocalDay.today()
    var systemDark = false
    /// The last message about an action on the Settings or Account tab.
    var statusMessage = ""
    var busy = false
    /// Several checks changed at once, which can be taken back for a moment.
    private(set) var undo: Undo?
    @ObservationIgnored private var undoTimer: Task<Void, Never>?
    /// Counts finished rounds of scheduling, so Settings can check permission again.
    private(set) var remindersApplied = 0
    @ObservationIgnored private var reminderTask: Task<Void, Never>?
    /// Kept until a round runs, so a newer one replacing it still asks for permission.
    @ObservationIgnored private var askForReminders = false
    @ObservationIgnored private var sleepToken = UIBackgroundTaskIdentifier.invalid
    /// Commentary picks live with the reading places, which views can't observe. This stands in for them.
    private var picksVersion = 0

    var cloudEnabled: Bool { auth != nil }

    init() {
        ready = AuthService.configured == false
        guestChosen = UserDefaults.standard.bool(forKey: "shnaim-mikra-guest-choice")
        year = ParshaCalendar.shared.cycleYear()
        load()
        year = calendar.cycleYear(today, israel: data.israel)
        reader = ReaderController(app: self)
        #if DEBUG
        applyScreenshotArguments()
        #endif
    }

    #if DEBUG
    /// Launch arguments for CI screenshots, such as
    /// `-debugSample YES -debugTheme midnight -debugTab chumash`. Guest data only.
    private func applyScreenshotArguments() {
        let arguments = UserDefaults.standard
        if let theme = arguments.string(forKey: "debugTheme") {
            mutate { try repository.settings($0, patch: ["theme": .string(theme)]) }
        }
        if arguments.bool(forKey: "debugSample") {
            let week = weekly
            var patch = wholeReadingPatch(.mikra1, checked: true)
            for index in 0..<3 { patch[aliyahField(.mikra2, index)] = true }
            setProgress(week.id, patch)
            expanded[viewKey(week.id)] = [.mikra2]
            for (index, row) in rows.prefix(while: { $0.day < week.day }).suffix(3).enumerated() {
                // The middle one is left to catch up on.
                let readings: [Reading] = index == 1 ? [.mikra1] : [.mikra1, .mikra2, .onkelos]
                setProgress(row.id, readings.reduce(into: [:]) { $0.merge(wholeReadingPatch($1, checked: true)) { $1 } })
            }
        }
        if let raw = arguments.string(forKey: "debugCommentary"), let choice = CommentaryChoice(rawValue: raw) {
            mutate { try repository.settings($0, patch: ["commentary": .string(choice.rawValue)]) }
        }
        if let raw = arguments.string(forKey: "debugTab"), let tab = Tab(rawValue: raw) { self.tab = tab }
    }
    #endif

    // MARK: Session

    private func load() {
        do {
            data = try repository.read(user?.id).data
            storageOK = true
        } catch {
            data = .empty()
            storageOK = false
        }
    }

    func start() {
        guard !listening else { return }
        listening = true
        guard let auth else { ready = true; return }
        Task { [weak self] in
            for await next in auth.users() {
                await self?.enqueue(next)
            }
        }
    }

    private func enqueue(_ next: AccountUser?) async {
        let previous = queue
        let task = Task { await previous?.value; await self.activate(next) }
        queue = task
        await task.value
    }

    private func activate(_ next: AccountUser?) async {
        if initialized && next?.id == user?.id {
            ready = true
            return
        }
        initialized = true
        await engine?.stop()
        engine = nil
        let previousUser = user
        user = next
        failures = 0
        undo = nil
        ready = true
        load()
        status = next == nil ? .local : .pending
        if next != nil || previousUser != nil { guestChosen = false }
        completedFeedback = nil
        reader.reset()
        year = calendar.cycleYear(today, israel: data.israel)
        chosen = nil
        activeSefer = nil
        tab = .tracker
        statusMessage = ""
        planReminders()
        guard let next, let auth else { return }
        let owner = next.id
        let engine = SyncEngine(repository: repository, cloud: SupabaseCloud(client: auth.client), userId: owner, places: places,
            onState: { [weak self] value in
                guard let self, self.user?.id == owner else { return }
                if value == .ok { self.failures = 0 } else if value == .error { self.failures += 1 }
                self.status = value
            },
            onData: { [weak self] value in
                guard let self, self.user?.id == owner else { return }
                self.receive(value)
            },
            onPlaces: { [weak self] moved in
                guard let self, self.user?.id == owner else { return }
                self.picksVersion += 1
                self.reader.placesMoved(moved)
                self.planReminders()
            })
        self.engine = engine
        try? await engine.sync()
    }

    private func receive(_ value: AppData) {
        let previous = data
        data = value
        storageOK = true
        if previous.israel != value.israel {
            year = calendar.cycleYear(today, israel: value.israel)
            chosen = nil
            activeSefer = nil
        }
        if previous != value { planReminders() }
    }

    /// The reader saved a new place. It waits its turn rather than syncing at once.
    func placeSaved() { engine?.placeChanged() }

    /// Leaving the app is the last chance to send changes before picking up another device.
    func finishBeforeSleep() {
        planReminders()
        endSleepWork()
        sleepToken = UIApplication.shared.beginBackgroundTask { [weak self] in
            MainActor.assumeIsolated { self?.endSleepWork() }
        }
        let token = sleepToken
        let engine = engine
        Task {
            await remindersPlanned()
            try? await engine?.flush()
            // What that brought in may have changed them.
            await remindersPlanned()
            if token == sleepToken { endSleepWork() }
        }
    }

    /// Waits for the newest round of reminders, including one that replaces it meanwhile.
    private func remindersPlanned() async {
        var waited: Task<Void, Never>?
        while let latest = reminderTask, latest != waited {
            await latest.value
            waited = latest
        }
    }

    private func endSleepWork() {
        guard sleepToken != .invalid else { return }
        UIApplication.shared.endBackgroundTask(sleepToken)
        sleepToken = .invalid
    }

    /// Rewrites the scheduled reminders from what is known now, one round at a time.
    func planReminders(ask: Bool = false) {
        if ask { askForReminders = true }
        let previous = reminderTask
        previous?.cancel()
        reminderTask = Task {
            await previous?.value
            // A run of quick checks needs only one round.
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            let ask = askForReminders
            askForReminders = false
            let time = data.preferences.reminderHourMinute
            let now = Calendar.current.dateComponents([.hour, .minute], from: Date())
            let planned = ShnayimCore.planReminders(data: data, calendar: calendar, today: .today(),
                                                    minutesNow: (now.hour ?? 0) * 60 + (now.minute ?? 0)) { commentaryOf($1, year: $0) }
            await Reminders.apply(planned, hour: time.hour, minute: time.minute, ask: ask)
            remindersApplied += 1
        }
    }

    @discardableResult
    private func mutate(_ work: (String?) throws -> StoredRecord) -> Bool {
        do {
            let record = try work(user?.id)
            data = record.data
            storageOK = true
            if record.hasPending { engine?.changed() }
            planReminders()
            return true
        } catch {
            storageOK = false
            return false
        }
    }

    func retry() {
        Task { try? await engine?.sync() }
    }

    func refresh() async throws {
        await queue?.value
        if let engine { try await engine.sync() }
    }

    func clearAll() async throws {
        await queue?.value
        if let engine { try await engine.clear() }
        else if !mutate({ try repository.clear($0) }) { throw DataError("Storage failed") }
        load()
        places.clearCommentaries(owner: owner)
        picksVersion += 1
        engine?.changed()
        completedFeedback = nil
    }

    func logout() async throws {
        await queue?.value
        // Pending changes are already saved and belong only to this account.
        // A network failure must not discard them or prevent a local sign-out.
        try? await engine?.flush()
        try await auth?.signOut()
        await enqueue(nil)
    }

    func signIn() async throws {
        guard let auth else { throw DataError("Sign-in is unavailable.") }
        try await auth.signInWithGoogle()
    }

    func guestData() throws -> AppData { try repository.read(nil).data }

    func importData(_ imported: AppData, owner: String?, settings: Bool) throws {
        guard user?.id == owner else { throw DataError("The account changed. Open the preview again.") }
        guard mutate({ try repository.importData($0, imported, settings: settings) }) else {
            throw DataError("Could not import progress. Check storage and your account, then try again.")
        }
    }

    /// Refreshes an open app after midnight, or on returning to it in a new cycle.
    func refreshCalendar() {
        let now = LocalDay.today()
        guard now != today else { return }
        let oldCycle = calendar.cycleYear(today, israel: data.israel)
        today = now
        if year == oldCycle { year = calendar.cycleYear(now, israel: data.israel) }
    }

    // MARK: Reading the data

    var owner: String? { user?.id }
    var prefs: Preferences { data.preferences }
    var naming: Naming { prefs.naming }
    var rows: [ParshaRow] { calendar.schedule(year: year, israel: data.israel) }
    var thisCycle: Int { calendar.cycleYear(today, israel: data.israel) }
    var weekly: ParshaRow { currentParsha(rows, today: today) }
    var item: ParshaRow { rows.first { $0.id == chosen } ?? weekly }
    var themeId: String { data.resolvedTheme(systemDark: systemDark) }

    func state(_ id: String) -> ParshaProgress { data.progress(year: year, id: id) }
    func viewKey(_ id: String) -> String { viewKey(id, year: year) }
    private func viewKey(_ id: String, year: Int) -> String { "\(owner ?? "guest"):\(year):\(id)" }
    /// Past parshiyos still to finish, in the cycle happening now.
    var catchUp: [ParshaRow] { year == thisCycle ? catchUpRows(rows, week: weekly) { state($0) } : [] }
    func readingLabel(_ reading: Reading) -> String { data.readingLabel(reading) }
    func titleName(_ names: [String]) -> String { ShnayimCore.titleName(names, naming) }
    func heroName(_ names: [String]) -> String { ShnayimCore.heroName(names, naming) }

    func pickedCommentary(_ id: String, year: Int) -> CommentaryChoice? {
        _ = picksVersion
        return places.commentary(owner: owner, year: year, id: id)
    }
    func pickCommentary(_ id: String, _ choice: CommentaryChoice) {
        places.saveCommentary(owner: owner, year: year, id: id, choice)
        picksVersion += 1
        // A deliberate choice, so it goes up as promptly as a check.
        engine?.changed()
        planReminders()
    }
    /// What this parsha is learned with: Targum, the peirush, or both.
    func choiceOf(_ id: String, year: Int? = nil) -> CommentaryChoice {
        let year = year ?? self.year
        return commentaryChoice(data.progress(year: year, id: id), picked: pickedCommentary(id, year: year), fallback: data.commentary)
    }
    /// The one commentary that counts toward finishing it.
    func commentaryOf(_ id: String, year: Int? = nil) -> Reading {
        countedCommentary(data.progress(year: year ?? self.year, id: id), choiceOf(id, year: year))
    }

    /// The reading in progress, as "Mikra II: 3 of 7 aliyos".
    func readingDetail(_ id: String) -> String {
        let progress = state(id)
        guard let reading = [Reading.mikra1, .mikra2, commentaryOf(id)].first(where: {
            let count = readingCount(progress, $0)
            return count > 0 && count < 7
        }) else { return "" }
        return "\(readingLabel(reading)): \(readingCount(progress, reading)) of 7 aliyos"
    }

    // MARK: Changing progress

    @discardableResult
    func setProgress(_ id: String, _ patch: [String: Bool]) -> Bool {
        undo = nil
        // With both by default, checking off one would look like a choice of that one alone.
        let both = choiceOf(id) == .both && pickedCommentary(id, year: year) == nil
            && patch.keys.contains { field in commentaries.contains { field.hasPrefix($0.rawValue) } }
        let saved = mutate { try repository.reading($0, key: progressKey(year, id), patch: patch) }
        if saved && both { pickCommentary(id, .both) }
        return saved
    }

    struct Undo {
        let id = UUID()
        let key: String
        let restore: [String: Bool]
        let message: String
    }

    /// Offers to take `patch` back, restoring exactly the checks it changed.
    func offerUndo(_ id: String, before: ParshaProgress, patch: [String: Bool], message: String) {
        let restore = patch.filter { $0.value != (before[$0.key] == true) }.mapValues { !$0 }
        undoTimer?.cancel()
        guard !restore.isEmpty else { undo = nil; return }
        undo = Undo(key: progressKey(year, id), restore: restore, message: message)
        UIAccessibility.post(notification: .announcement, argument: "\(message). Undo is available.")
        undoTimer = Task { [weak self] in
            // VoiceOver needs longer to get there.
            try? await Task.sleep(for: .seconds(UIAccessibility.isVoiceOverRunning ? 30 : 8))
            guard !Task.isCancelled else { return }
            self?.undo = nil
        }
    }

    func applyUndo() {
        guard let undo else { return }
        self.undo = nil
        completedFeedback = nil
        mutate { try repository.reading($0, key: undo.key, patch: undo.restore) }
    }

    /// Saves a progress change from the tracker, with its feedback.
    func updateReading(_ id: String, _ reading: Reading, _ patch: [String: Bool], bulk: Bool = false) {
        let previous = state(id)
        let before = readingCount(state(id), reading)
        let wasComplete = isComplete(state(id))
        guard setProgress(id, patch) else { return }
        if bulk {
            offerUndo(id, before: previous, patch: patch, message: "\(readingLabel(reading)) \(readingComplete(state(id), reading) ? "marked" : "cleared")")
        }
        let finished = !wasComplete && isComplete(state(id))
        completedFeedback = finished ? viewKey(id) : nil
        if finished { celebrate() }
        else if readingCount(state(id), reading) > before { Haptics.tap(prefs.vibration) }
    }

    func celebrate() {
        if prefs.confetti && !UIAccessibility.isReduceMotionEnabled { celebration += 1 }
        Haptics.success(prefs.vibration)
    }

    func toggleReading(_ id: String, _ reading: Reading) {
        updateReading(id, reading, wholeReadingPatch(reading, checked: !readingComplete(state(id), reading)), bulk: true)
    }

    func toggleAliyah(_ id: String, _ reading: Reading, _ index: Int) {
        updateReading(id, reading, [aliyahField(reading, index): !readingChecks(state(id), reading)[index]])
    }

    /// Only what is listed changes. The checks stay with the commentary they were made for.
    func chooseCommentary(_ id: String, _ choice: CommentaryChoice, from reading: Reading) {
        guard choice != choiceOf(id) else { return }
        pickCommentary(id, choice)
        var open = expanded[viewKey(id)] ?? []
        open.remove(reading)
        open.insert(listedCommentaries(state(id), choice).contains(reading) ? reading : choice.commentaries[0])
        expanded[viewKey(id)] = open
    }

    func toggleExpanded(_ id: String, _ reading: Reading) {
        var open = expanded[viewKey(id)] ?? []
        if open.contains(reading) { open.remove(reading) } else { open.insert(reading) }
        expanded[viewKey(id)] = open
    }

    func select(_ id: String?) {
        chosen = id
        activeSefer = id.map(seferOf)
        completedFeedback = nil
    }

    // MARK: Settings

    /// Saves settings. `.null` removes an optional one, such as a custom peirush.
    func saveSettings(_ patch: [String: JSONValue]) {
        let before = prefs
        let saved = mutate { try repository.settings($0, patch: patch) }
        statusMessage = saved ? "" : "Changed, but this device could not save it."
        let after = prefs
        if before.reminderDays != after.reminderDays || before.reminderTime != after.reminderTime {
            planReminders(ask: true)
        }
    }

    func setIsrael(_ israel: Bool) {
        saveSettings(["israel": .bool(israel)])
        year = calendar.cycleYear(today, israel: israel)
        chosen = nil
        activeSefer = nil
    }

    func setCycle(_ cycle: Int) {
        year = cycle
        chosen = nil
        activeSefer = nil
    }
}

extension AuthService {
    static var configured: Bool { AppConfig.supabaseURL != nil && AppConfig.supabaseKey != nil }
}
