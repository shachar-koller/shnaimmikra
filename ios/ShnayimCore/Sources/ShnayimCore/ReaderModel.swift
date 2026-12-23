import Foundation

// Ported from src/reader-model.js: positions, navigation, bookmarks and completion patches.

public enum PasukPart: String, Sendable, Codable {
    case first, targum, rashi, second
}

/// The readings of each pasuk, in order, and what they are marked as.
public func pasukParts(_ choice: CommentaryChoice) -> [PasukPart] {
    [.first] + choice.commentaries.map { $0 == .rashi ? .rashi : .targum } + [.second]
}
public func readings(_ choice: CommentaryChoice) -> [Reading] { [.mikra1, .mikra2] + choice.commentaries }

/// "Mikra I, Mikra II and Targum".
public func listed(_ names: [String]) -> String {
    names.count < 2 ? names.joined() : "\(names.dropLast().joined(separator: ", ")) and \(names[names.count - 1])"
}

/// A place in a commentary that isn't showing is the same pasuk's other one.
public func shownPart(_ part: PasukPart, _ choice: CommentaryChoice) -> PasukPart {
    let parts = pasukParts(choice)
    return parts.contains(part) ? part : parts[1]
}

/// A place in a parsha: an aliyah, a pasuk in it and which reading of that pasuk,
/// or the end of the aliyah.
public struct ReaderPosition: Equatable, Hashable, Sendable, Codable {
    public var aliyah: Int
    public var ref: String?
    public var part: PasukPart
    public var end: Bool

    public init(aliyah: Int = 0, ref: String? = nil, part: PasukPart = .first, end: Bool = false) {
        self.aliyah = aliyah
        self.ref = ref
        self.part = part
        self.end = end
    }

    public static func start(_ aliyah: Int = 0) -> ReaderPosition { ReaderPosition(aliyah: aliyah) }

    /// Accepts anything from storage; returns a well-formed position or a fresh start.
    public static func clean(_ raw: JSONValue?) -> ReaderPosition {
        guard let aliyah = raw?["aliyah"]?.integer, (0..<aliyahCount).contains(aliyah) else { return .start() }
        return ReaderPosition(aliyah: aliyah, ref: raw?["ref"]?.string,
                              part: PasukPart(rawValue: raw?["part"]?.string ?? "") ?? .first,
                              end: raw?["end"] == .bool(true))
    }

    var json: JSONValue {
        .object(["aliyah": JSONValue(aliyah), "ref": ref.map(JSONValue.string) ?? .null, "part": .string(part.rawValue), "end": .bool(end)])
    }
}

/// Fits a position to the loaded text. A verse outside the aliyah starts the aliyah over.
public func resolvePosition(_ parsha: ParshaText, _ position: ReaderPosition) -> ReaderPosition {
    let aliyah = (0..<aliyahCount).contains(position.aliyah) ? position.aliyah : 0
    let verses = parsha.aliyot[aliyah].verses
    if verses.contains(where: { $0.ref == position.ref }) {
        return ReaderPosition(aliyah: aliyah, ref: position.ref, part: position.part, end: position.end)
    }
    return ReaderPosition(aliyah: aliyah, ref: verses[0].ref)
}

/// One pasuk forward or back. Returns the same position when there is nowhere to go.
public func stepPasuk(_ parsha: ParshaText, _ position: ReaderPosition, _ direction: Int) -> ReaderPosition {
    let aliyah = position.aliyah
    let verses = parsha.aliyot[aliyah].verses
    let index = verses.firstIndex { $0.ref == position.ref } ?? -1
    if direction > 0 {
        if position.end { return position }
        if index == verses.count - 1 { return ReaderPosition(aliyah: aliyah, ref: position.ref, end: true) }
        return ReaderPosition(aliyah: aliyah, ref: verses[index + 1].ref)
    }
    if position.end { return ReaderPosition(aliyah: aliyah, ref: verses[verses.count - 1].ref) }
    if index > 0 { return ReaderPosition(aliyah: aliyah, ref: verses[index - 1].ref) }
    if aliyah > 0 { return ReaderPosition(aliyah: aliyah - 1, ref: parsha.aliyot[aliyah - 1].verses.last?.ref) }
    return position
}

public func pasukLocation(_ parsha: ParshaText, _ position: ReaderPosition) -> (number: Int, total: Int) {
    let verses = parsha.aliyot[position.aliyah].verses
    return ((verses.firstIndex { $0.ref == position.ref } ?? -1) + 1, verses.count)
}

/// Position across the entire parsha, counting each reading of a pasuk separately.
public func parshaReadingProgress(_ parsha: ParshaText, _ position: ReaderPosition, mode: ReaderMode,
                                  choice: CommentaryChoice) -> (value: Int, total: Int) {
    let parts = pasukParts(choice)
    let counts = parsha.aliyot.map(\.verses.count)
    let preceding = counts.prefix(position.aliyah).reduce(0, +)
    let readings = mode == .classic ? 1 : parts.count
    let total = counts.reduce(0, +) * readings
    if position.end { return ((preceding + counts[position.aliyah]) * readings, total) }
    let number = pasukLocation(parsha, position).number
    let part = mode == .classic ? 0 : parts.firstIndex(of: shownPart(position.part, choice))!
    return ((preceding + number - 1) * readings + part + 1, total)
}

/// Marks what this choice showed, and nothing else.
public func aliyahCompletionPatch(_ aliyah: Int, _ choice: CommentaryChoice) -> [String: Bool] {
    Dictionary(uniqueKeysWithValues: readings(choice).map { (aliyahField($0, aliyah), true) })
}
public func mikraPatch(_ reading: Reading, _ aliyah: Int) -> [String: Bool] {
    precondition(reading == .mikra1 || reading == .mikra2, "\(reading) is not a mikra reading")
    return [aliyahField(reading, aliyah): true]
}
/// Readings marked for one aliyah, out of three, counting the same commentary the tracker does.
public func aliyahMarkCount(_ progress: ParshaProgress?, _ aliyah: Int, _ commentary: Reading) -> Int {
    [.mikra1, .mikra2, commentary].filter { progress?[aliyahField($0, aliyah)] == true }.count
}
public func isMarked(_ progress: ParshaProgress?, _ patch: [String: Bool]) -> Bool {
    patch.keys.allSatisfy { progress?[$0] == true }
}

/// Simple string settings the reader keeps on this device, such as UserDefaults.
public protocol SettingsStore: AnyObject {
    func keys(withPrefix prefix: String) -> [String]
    func string(forKey key: String) -> String?
    func set(_ value: String?, forKey key: String)
}

/// Where they were in a parsha, and when, in epoch milliseconds by the clock of whoever saved it.
/// It also carries the commentary picked for the parsha, and whether that pick is new to the account.
public struct SavedPlace: Equatable, Sendable {
    public let year: Int
    public let id: String
    public let at: Int
    public let position: ReaderPosition
    public let commentary: CommentaryChoice?
    public let picked: Bool
    public init(year: Int, id: String, at: Int, position: ReaderPosition, commentary: CommentaryChoice? = nil, picked: Bool = false) {
        self.year = year
        self.id = id
        self.at = at
        self.position = position
        self.commentary = commentary
        self.picked = picked
    }
}

/// Bookmarks live apart from progress, scoped to guest or account, then cycle and parsha.
/// An account's are marked unsent until it has them. The latest reading wins.
public final class ReaderStore {
    private let store: SettingsStore
    public init(store: SettingsStore) { self.store = store }

    private func owner(_ owner: String?) -> String { owner ?? "guest" }
    private func positionKey(_ owner: String?, _ year: Int, _ id: String) -> String {
        "\(placePrefix(owner))\(year):\(id)"
    }
    private func placePrefix(_ owner: String?) -> String { "shnaim-mikra-reader-position:\(self.owner(owner)):" }

    private struct Place {
        var position = ReaderPosition.start()
        var at = 0
        var unsent = false
        var commentary: CommentaryChoice?
        var picked = false
    }

    private func place(_ key: String) -> Place? {
        guard let saved = store.string(forKey: key), let json = try? JSON.parse(saved), json.object != nil else { return nil }
        return Place(position: .clean(json), at: json["at"]?.integer ?? 0, unsent: json["unsent"] == .bool(true),
                     commentary: json["commentary"]?.string.flatMap(CommentaryChoice.init(rawValue:)), picked: json["picked"] == .bool(true))
    }
    private func write(_ key: String, _ place: Place) {
        var object = place.position.json.object ?? [:]
        object["at"] = JSONValue(place.at)
        if place.unsent { object["unsent"] = .bool(true) }
        if let commentary = place.commentary { object["commentary"] = .string(commentary.rawValue) }
        if place.picked { object["picked"] = .bool(true) }
        store.set(JSON.string(.object(object)), forKey: key)
    }
    private func update(_ key: String, owner: String?, now: Int, _ change: (inout Place) -> Void) {
        var saved = place(key) ?? Place()
        saved.at = now
        saved.unsent = owner != nil
        change(&saved)
        write(key, saved)
    }
    public static var now: Int { Int(Date().timeIntervalSince1970 * 1000) }

    public func position(owner: String?, year: Int, id: String) -> ReaderPosition {
        place(positionKey(owner, year, id))?.position ?? .start()
    }

    public func savePosition(owner: String?, year: Int, id: String, _ position: ReaderPosition, now: Int = ReaderStore.now) {
        update(positionKey(owner, year, id), owner: owner, now: now) { $0.position = position }
    }

    /// What they picked for this parsha, or nil to go by its checks and the default.
    public func commentary(owner: String?, year: Int, id: String) -> CommentaryChoice? {
        place(positionKey(owner, year, id))?.commentary
    }

    public func saveCommentary(owner: String?, year: Int, id: String, _ commentary: CommentaryChoice, now: Int = ReaderStore.now) {
        update(positionKey(owner, year, id), owner: owner, now: now) {
            $0.commentary = commentary
            $0.picked = owner != nil
        }
    }

    public func clearCommentaries(owner: String?, now: Int = ReaderStore.now) {
        for key in store.keys(withPrefix: placePrefix(owner)) where place(key)?.commentary != nil {
            update(key, owner: owner, now: now) {
                $0.commentary = nil
                $0.picked = owner != nil
            }
        }
    }

    /// Places in this account that it hasn't received yet.
    public func unsentPlaces(owner: String) -> [SavedPlace] {
        let prefix = placePrefix(owner)
        return store.keys(withPrefix: prefix).sorted().compactMap { key in
            guard let (year, id) = splitProgressKey(String(key.dropFirst(prefix.count))),
                  let saved = place(key), saved.unsent else { return nil }
            return SavedPlace(year: year, id: id, at: saved.at, position: saved.position, commentary: saved.commentary, picked: saved.picked)
        }
    }

    public func acknowledgePlaces(owner: String, _ sent: [SavedPlace]) {
        for item in sent {
            let key = positionKey(owner, item.year, item.id)
            // They may have read on while it was sending.
            guard var saved = place(key), saved.unsent, saved.at == item.at, saved.position == item.position,
                  saved.commentary == item.commentary else { continue }
            saved.unsent = false
            saved.picked = false
            write(key, saved)
        }
    }

    /// Takes the account's places, except where this device has one still to send. The account
    /// decides which reading was latest, so no two devices' clocks are ever compared. Returns the ones that moved.
    public func acceptPlaces(owner: String, _ places: [SavedPlace]) -> [SavedPlace] {
        places.filter { item in
            let key = positionKey(owner, item.year, item.id)
            if let saved = place(key), saved.unsent || (saved.position == item.position && saved.commentary == item.commentary) { return false }
            write(key, Place(position: item.position, at: item.at, commentary: item.commentary))
            return true
        }
    }

    public func mode(owner: String?) -> ReaderMode {
        ReaderMode(rawValue: store.string(forKey: "shnaim-mikra-reader-mode:\(self.owner(owner))") ?? "") ?? defaultReaderMode
    }

    public func saveMode(owner: String?, _ mode: ReaderMode) {
        store.set(mode.rawValue, forKey: "shnaim-mikra-reader-mode:\(self.owner(owner))")
    }
}

public final class MemorySettingsStore: SettingsStore {
    public var values: [String: String] = [:]
    public init() {}
    public func keys(withPrefix prefix: String) -> [String] { values.keys.filter { $0.hasPrefix(prefix) } }
    public func string(forKey key: String) -> String? { values[key] }
    public func set(_ value: String?, forKey key: String) { values[key] = value }
}
