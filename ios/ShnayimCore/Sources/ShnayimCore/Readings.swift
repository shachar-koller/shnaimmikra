// Ported from src/readings.js. Progress is a set of checked aliyah fields such as "mikra1_3".

public enum Reading: String, CaseIterable, Sendable, Codable {
    case mikra1, mikra2, onkelos, rashi

    public var isCommentary: Bool { self == .onkelos || self == .rashi }
}

/// What a parsha is learned with. Both means reading both; either one still finishes the parsha.
public enum CommentaryChoice: String, CaseIterable, Sendable, Codable {
    case onkelos, rashi, both

    public var commentaries: [Reading] {
        switch self {
        case .onkelos: [.onkelos]
        case .rashi: [.rashi]
        case .both: [.onkelos, .rashi]
        }
    }
}

/// Checked fields only. An unchecked field is absent.
public typealias ParshaProgress = [String: Bool]

public let aliyahCount = 7
public let aliyahNames = ["Rishon", "Sheni", "Shlishi", "Rivi'i", "Chamishi", "Shishi", "Shevi'i"]
public let commentaries: [Reading] = [.onkelos, .rashi]

public func aliyahField(_ reading: Reading, _ index: Int) -> String { "\(reading.rawValue)_\(index + 1)" }

public let aliyahFields: [String] = Reading.allCases.flatMap { reading in
    (0..<aliyahCount).map { aliyahField(reading, $0) }
}
private let aliyahFieldSet = Set(aliyahFields)
public func isAliyahField(_ field: String) -> Bool { aliyahFieldSet.contains(field) }

public func readingChecks(_ progress: ParshaProgress?, _ reading: Reading) -> [Bool] {
    (0..<aliyahCount).map { progress?[aliyahField(reading, $0)] == true }
}
public func readingCount(_ progress: ParshaProgress?, _ reading: Reading) -> Int {
    readingChecks(progress, reading).filter { $0 }.count
}
public func readingComplete(_ progress: ParshaProgress?, _ reading: Reading) -> Bool {
    readingCount(progress, reading) == aliyahCount
}
public func aliyahSteps(_ progress: ParshaProgress?, _ commentary: Reading) -> Int {
    [.mikra1, .mikra2, commentary].reduce(0) { $0 + readingCount(progress, $1) }
}

/// Completed readings out of three. Either commentary completes the third.
public func steps(_ progress: ParshaProgress?) -> Int {
    (readingComplete(progress, .mikra1) ? 1 : 0) + (readingComplete(progress, .mikra2) ? 1 : 0)
        + (readingComplete(progress, .onkelos) || readingComplete(progress, .rashi) ? 1 : 0)
}
public func isComplete(_ progress: ParshaProgress?) -> Bool { steps(progress) == 3 }

/// Someone's own pick for a parsha wins. Without one its checks decide, then the default.
public func commentaryChoice(_ progress: ParshaProgress?, picked: CommentaryChoice?, fallback: CommentaryChoice = .onkelos) -> CommentaryChoice {
    if let picked { return picked }
    let onkelos = readingCount(progress, .onkelos), rashi = readingCount(progress, .rashi)
    return rashi > onkelos ? .rashi : onkelos > rashi ? .onkelos : fallback
}

/// The one commentary that counts toward finishing a parsha: all seven aliyos must be in the same one.
/// A finished one always counts, so changing the choice later never reopens a parsha.
public func countedCommentary(_ progress: ParshaProgress?, _ choice: CommentaryChoice) -> Reading {
    let finished = commentaries.filter { readingComplete(progress, $0) }
    if finished.count == 1 { return finished[0] }
    switch choice {
    case .onkelos: return .onkelos
    case .rashi: return .rashi
    case .both: return readingCount(progress, .rashi) > readingCount(progress, .onkelos) ? .rashi : .onkelos
    }
}

/// The commentaries a parsha's checklist lists: the chosen ones, and the one that finished it.
public func listedCommentaries(_ progress: ParshaProgress?, _ choice: CommentaryChoice) -> [Reading] {
    let counted = countedCommentary(progress, choice)
    return commentaries.filter { choice.commentaries.contains($0) || $0 == counted }
}

public func hasReadingProgress(_ progress: ParshaProgress?) -> Bool {
    Reading.allCases.contains { readingCount(progress, $0) > 0 }
}

public func normalizeProgress(_ progress: [String: Bool]) -> ParshaProgress {
    progress.filter { isAliyahField($0.key) && $0.value }
}
public func readingPatch(_ patch: [String: Bool]) -> [String: Bool] {
    patch.filter { isAliyahField($0.key) }
}
public func wholeReadingPatch(_ reading: Reading, checked: Bool) -> [String: Bool] {
    Dictionary(uniqueKeysWithValues: (0..<aliyahCount).map { (aliyahField(reading, $0), checked) })
}
public func applyReadingPatch(_ progress: ParshaProgress?, _ patch: [String: Bool]) -> ParshaProgress {
    normalizeProgress((progress ?? [:]).merging(readingPatch(patch)) { _, new in new })
}

/// "5787:Bereshit" → (5787, "Bereshit").
public func splitProgressKey(_ key: String) -> (year: Int, id: String)? {
    guard let colon = key.firstIndex(of: ":"), let year = Int(key[..<colon]) else { return nil }
    return (year, String(key[key.index(after: colon)...]))
}
public func progressKey(_ year: Int, _ id: String) -> String { "\(year):\(id)" }
