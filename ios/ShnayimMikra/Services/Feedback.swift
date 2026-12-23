import Foundation
import ShnayimCore
import UIKit
import UserNotifications

/// Reminders as local notifications, each saying what's next in that week's parsha. The web app
/// exports a calendar file instead; the days and time are the same synced preferences.
enum Reminders {

    enum Permission { case allowed, denied, notAsked }

    static func permission() async -> Permission {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return .allowed
        case .denied: return .denied
        default: return .notAsked
        }
    }

    /// Replaces everything scheduled with `planned`. Only asks for permission when `ask` is set,
    /// which is when the person changed reminders on this device. Never run two at once.
    static func apply(_ planned: [PlannedReminder], hour: Int, minute: Int, ask: Bool) async {
        let center = UNUserNotificationCenter.current()
        // Reminders are this app's only notifications, including ones an older version scheduled.
        center.removeAllPendingNotificationRequests()
        guard !planned.isEmpty || ask else { return }
        if await permission() == .notAsked && ask {
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
        }
        guard await permission() == .allowed else { return }
        for reminder in planned {
            let content = UNMutableNotificationContent()
            content.title = reminder.title
            content.body = reminder.body
            content.sound = .default
            let (year, month, day) = reminder.day.components
            let date = DateComponents(calendar: Calendar(identifier: .gregorian), year: year, month: month, day: day, hour: hour, minute: minute)
            try? await center.add(UNNotificationRequest(identifier: "learning-reminder-\(reminder.day.number)", content: content,
                                                        trigger: UNCalendarNotificationTrigger(dateMatching: date, repeats: false)))
        }
    }
}

@MainActor
enum Haptics {
    static func tap(_ enabled: Bool) {
        guard enabled, !UIAccessibility.isReduceMotionEnabled else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }

    static func success(_ enabled: Bool) {
        guard enabled, !UIAccessibility.isReduceMotionEnabled else { return }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }
}
