import Foundation

/// One notification: when, and what it says.
public struct PlannedReminder: Equatable, Sendable {
    public let day: LocalDay
    public let title: String
    public let body: String
}

/// The next reading to do in a parsha: the first unfinished one, at its first unchecked aliyah.
/// That suits both going aliyah by aliyah and finishing one reading before the next.
public func nextReading(_ progress: ParshaProgress?, commentary: Reading) -> (reading: Reading, aliyah: Int)? {
    if isComplete(progress) { return nil }
    for reading in [Reading.mikra1, .mikra2, commentary] {
        if let aliyah = readingChecks(progress, reading).firstIndex(of: false) { return (reading, aliyah) }
    }
    return nil
}

/// iOS shows only what was scheduled ahead, so each reminder is written from what is known now
/// and rewritten whenever progress changes. Days whose parsha is already finished are left out.
/// iOS keeps at most 64 per app; the last one planned asks them back, because after it there are none.
public func planReminders(data: AppData, calendar: ParshaCalendar, today: LocalDay, minutesNow: Int, limit: Int = 60,
                          commentary: (Int, String) -> Reading) -> [PlannedReminder] {
    let prefs = data.preferences, days = Set(prefs.reminderDays)
    guard !days.isEmpty, limit > 0 else { return [] }
    let time = prefs.reminderHourMinute
    let start = minutesNow < time.hour * 60 + time.minute ? 0 : 1
    // The year's rows, read once per cycle rather than once per day.
    var schedules: [Int: [ParshaRow]] = [:]
    var planned: [PlannedReminder] = []
    // At least one chosen day a week, plus room for finished weeks.
    for offset in start..<(limit * 7 + 14) where planned.count < limit {
        let day = today.adding(days: offset)
        // 1970-01-01, day 0, was a Thursday. Day 0 of the week is Sunday.
        guard days.contains(((day.number + 4) % 7 + 7) % 7) else { continue }
        let year = calendar.cycleYear(day, israel: data.israel)
        let rows = schedules[year] ?? calendar.schedule(year: year, israel: data.israel)
        schedules[year] = rows
        let week = currentParsha(rows, today: day)
        let unfinished = rows.first { $0.day == week.day && !isComplete(data.progress(year: year, id: $0.id)) }
        guard let row = unfinished,
              let next = nextReading(data.progress(year: year, id: row.id), commentary: commentary(year, row.id)) else { continue }
        let done = steps(data.progress(year: year, id: row.id))
        let name = titleName(row.names, prefs.naming)
        planned.append(PlannedReminder(day: day, title: "Shnayim Mikra: \(name)",
            body: "Next: \(data.readingLabel(next.reading)), \(aliyahNames[next.aliyah]).\(done > 0 ? " \(done) of 3 done." : "")"))
    }
    if planned.count == limit, let last = planned.last {
        planned[limit - 1] = PlannedReminder(day: last.day, title: last.title, body: last.body + " Open the app to keep reminders coming.")
    }
    return planned
}
