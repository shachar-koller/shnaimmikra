import ShnayimCore
import SwiftUI
import UIKit

@main
struct ShnayimMikraApp: App {
    @State private var app = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(app)
                .onAppear { app.start() }
        }
    }
}

/// Loading, the welcome screen, or the four tabs, in the chosen theme.
struct RootView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.scenePhase) private var scenePhase
    @State private var trackerTop = 0

    var body: some View {
        let theme = Theme.named(app.themeId)
        let palette = Palette(theme)
        let welcome = app.user == nil && !app.guestChosen

        ZStack {
            palette.page.ignoresSafeArea()
            if !app.ready {
                Text("Loading your account…").foregroundStyle(palette.muted)
            } else if welcome {
                WelcomeView().transition(.opacity)
            } else {
                // The tracker stays alive so its scroll position survives a trip to another tab.
                ZStack {
                    TrackerView(topRequest: trackerTop)
                        .opacity(app.tab == .tracker ? 1 : 0)
                        .allowsHitTesting(app.tab == .tracker)
                        .accessibilityHidden(app.tab != .tracker)
                    switch app.tab {
                    case .tracker: EmptyView()
                    case .chumash: ChumashView()
                    case .settings: SettingsView()
                    case .account: AccountView()
                    }
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    Color.clear.frame(height: NativeTabBar.contentClearance).allowsHitTesting(false)
                }
                .overlay(alignment: .bottom) {
                    if let undo = app.undo {
                        UndoToast(message: undo.message) { withAnimation(.snappy) { app.applyUndo() } }
                            // Clear of the tab bar, and of the pasuk buttons above it in Cards.
                            .padding(.bottom, NativeTabBar.contentClearance + (app.tab == .chumash && app.reader.mode == .cards ? 70 : 8))
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                            .id(undo.id)
                    }
                }
                .animation(.snappy, value: app.undo?.id)
                // Reaches the bottom of the screen, because UIKit floats the pill above the home indicator.
                .overlay {
                    NativeTabBar(selected: app.tab, palette: palette, alert: app.syncProblem, onSelect: select)
                        .frame(maxWidth: NativeTabBar.maxWidth)
                        .frame(height: NativeTabBar.height)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                        .ignoresSafeArea(edges: .bottom)
                }
                .transition(.opacity)
            }
            ConfettiBurst(trigger: app.celebration, colors: [palette.accent, palette.checkLine, palette.ink.opacity(0.75)])
                .ignoresSafeArea()
        }
        .animation(.easeInOut(duration: 0.25), value: welcome)
        .animation(.easeInOut(duration: 0.25), value: app.ready)
        .environment(\.palette, palette)
        .tint(palette.accent)
        // Following the device leaves the system's appearance alone and picks the matching theme.
        .preferredColorScheme(app.prefs.followDevice ? nil : (theme.isDark ? .dark : .light))
        .dynamicTypeSize(app.prefs.textSize == .larger ? larger(dynamicTypeSize) : dynamicTypeSize)
        .onAppear { app.systemDark = deviceIsDark() }
        .onChange(of: colorScheme) { _, _ in app.systemDark = deviceIsDark() }
        .onChange(of: app.prefs.followDevice) { _, _ in app.systemDark = deviceIsDark() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                app.systemDark = deviceIsDark()
                app.refreshCalendar()
                app.retry()
                app.planReminders()
            } else if phase == .background {
                app.reader.flush()
                app.finishBeforeSleep()
            }
        }
        // Also reconcile two devices left open without anything else happening.
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 60_000_000_000)
                if scenePhase == .active {
                    app.refreshCalendar()
                    app.retry()
                }
            }
        }
    }

    /// Tapping Tracker while already on it scrolls it back to the top.
    private func select(_ tab: AppModel.Tab) {
        if tab == .tracker && app.tab == .tracker { trackerTop += 1 }
        app.tab = tab
    }

    private func larger(_ size: DynamicTypeSize) -> DynamicTypeSize {
        let all = DynamicTypeSize.allCases
        guard let index = all.firstIndex(of: size) else { return size }
        return all[min(index + 2, all.count - 1)]
    }
}

/// The device's own appearance. The window's may be overridden by the chosen theme.
@MainActor
private func deviceIsDark() -> Bool {
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    return scene?.screen.traitCollection.userInterfaceStyle == .dark
}
