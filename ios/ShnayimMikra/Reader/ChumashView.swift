import ShnayimCore
import SwiftUI

/// The Chumash tab: one reading session shown as Cards, Flow or Classic. Ported from src/reader.js.
struct ChumashView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.palette) private var palette
    @State private var scrolledID: String?

    var body: some View {
        let reader = app.reader!
        let item = app.item
        VStack(spacing: 0) {
            ReaderHeader(item: item)
            Divider().overlay(palette.line)
            content(reader)
        }
        .background(palette.page)
        .task(id: "\(app.owner ?? "guest"):\(app.year):\(item.id)") { reader.sync(item) }
        .sheet(isPresented: Binding(get: { reader.choosingParsha }, set: { reader.choosingParsha = $0 })) {
            ParshaPicker(current: item.id) { id in
                reader.choosingParsha = false
                reader.chooseParsha(id)
            }
            .environment(app)
            .environment(\.palette, palette)
        }
    }

    @ViewBuilder
    private func content(_ reader: ReaderController) -> some View {
        switch reader.text {
        case .loading:
            stateMessage("Loading \(reader.name)…")
        case .failed:
            VStack(spacing: 12) {
                Text("The text of this parsha couldn’t be read. Your place is saved.")
                    .foregroundStyle(palette.muted)
                    .multilineTextAlignment(.center)
                Button("Try again") { reader.retry() }
                    .buttonStyle(PrimaryButtonStyle(prominent: false))
                    .frame(maxWidth: 260)
            }
            .padding(32)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .ready(let parsha):
            let verses = parsha.aliyot[reader.aliyah].verses
            ScrollView {
                Group {
                    switch reader.mode {
                    case .cards:
                        CardDeck()
                    case .flow:
                        LazyVStack(alignment: .leading, spacing: 10) {
                            ForEach(verses) { verse in
                                ForEach(pasukParts(app.reader.choice), id: \.self) { part in
                                    PasukPartView(verse: verse, part: part, showReference: part == .first)
                                        .id("\(verse.ref)|\(part.rawValue)")
                                }
                            }
                            EndActions().id("end").padding(.top, 10)
                        }
                        .scrollTargetLayout()
                    case .classic:
                        ClassicText(verses: verses)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .frame(maxWidth: 720)
                .frame(maxWidth: .infinity)
                ReaderCredit()
                    .padding(16)
                    .frame(maxWidth: 720)
            }
            .scrollPosition(id: $scrolledID, anchor: .top)
            .id("\(parsha.id):\(reader.mode.rawValue):\(reader.aliyah)")
            .onAppear { scrollToPlace(reader, parsha) }
            .onChange(of: reader.scrollRequest) { _, _ in scrollToPlace(reader, parsha) }
            .onChange(of: scrolledID) { _, id in follow(reader, parsha, id) }
        }
    }

    private func stateMessage(_ text: String) -> some View {
        Text(text)
            .foregroundStyle(palette.muted)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// Puts the saved place at the top of the screen.
    private func scrollToPlace(_ reader: ReaderController, _ parsha: ParshaText) {
        let position = reader.position
        let verses = parsha.aliyot[position.aliyah].verses
        let target: String?
        switch reader.mode {
        case .cards:
            target = nil
        case .flow:
            target = position.end ? "end" : "\(position.ref ?? verses[0].ref)|\(shownPart(position.part, reader.choice).rawValue)"
        case .classic:
            if position.end { target = "end" }
            else {
                let paragraphs = HebrewText.classicParagraphs(verses, palette: palette)
                target = paragraphs.firstIndex { $0.verses.contains(position.ref ?? "") }.map { "p\($0)" } ?? "p0"
            }
        }
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) { scrolledID = target }
    }

    /// The topmost reading on screen is where they are.
    private func follow(_ reader: ReaderController, _ parsha: ParshaText, _ id: String?) {
        guard let id, reader.mode != .cards else { return }
        let verses = parsha.aliyot[reader.position.aliyah].verses
        if id == "end" {
            reader.track(ref: verses[verses.count - 1].ref, part: .second, end: true)
        } else if reader.mode == .flow {
            let pieces = id.split(separator: "|").map(String.init)
            guard pieces.count == 2, let part = PasukPart(rawValue: pieces[1]) else { return }
            reader.track(ref: pieces[0], part: part, end: false)
        } else if id.hasPrefix("p"), let index = Int(id.dropFirst()) {
            let paragraphs = HebrewText.classicParagraphs(verses, palette: palette)
            guard paragraphs.indices.contains(index) else { return }
            let shown = paragraphs[index].verses
            // Within a paragraph, keep the exact pasuk they were on.
            if let ref = reader.position.ref, shown.contains(ref), !reader.position.end { return }
            reader.track(ref: shown[0], part: .first, end: false)
        }
    }
}

/// Title, aliyah steps, mode and place. Stays put while the text scrolls.
struct ReaderHeader: View {
    @Environment(AppModel.self) private var app
    @Environment(\.palette) private var palette
    let item: ParshaRow

    var body: some View {
        let reader = app.reader!
        VStack(alignment: .leading, spacing: 10) {
            Button { reader.choosingParsha = true } label: {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(app.heroName(item.names))
                        .font(.title2.weight(.bold))
                        .foregroundStyle(palette.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                    Image(systemName: "chevron.down")
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(palette.muted)
                    Spacer(minLength: 8)
                    if app.naming != .hebrew {
                        Text(hebrewName(item.names))
                            .font(.subheadline)
                            .foregroundStyle(palette.muted)
                            .lineLimit(1)
                    }
                }
                .environment(\.layoutDirection, app.naming == .hebrew ? .rightToLeft : .leftToRight)
            }
            .buttonStyle(PressableStyle())
            .accessibilityLabel("\(app.heroName(item.names)). Choose parsha")

            AliyahStrip()

            Picker("Reading mode", selection: Binding(get: { reader.mode }, set: { mode in
                withAnimation(.snappy) { reader.chooseMode(mode) }
            })) {
                ForEach(ReaderMode.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.segmented)

            HStack(spacing: 10) {
                if reader.mode != .classic { CommentaryMenu() }
                Text(reader.mode == .classic ? reader.locationText : reader.shortLocationText)
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(palette.muted)
                    .contentTransition(.numericText())
                    .fixedSize()
                    .accessibilityLabel(reader.locationText)
                if let progress = reader.readingProgress {
                    ProgressView(value: Double(progress.value), total: Double(max(progress.total, 1)))
                        .tint(palette.accent)
                        .animation(.easeOut(duration: 0.25), value: progress.value)
                        .accessibilityLabel("Reading position in this parsha")
                        .accessibilityValue(progress.description)
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 10)
        .frame(maxWidth: 720)
        .frame(maxWidth: .infinity)
        .background(palette.page)
    }
}

/// Targum, Rashi or both. The tracker shows the same choice.
struct CommentaryMenu: View {
    @Environment(AppModel.self) private var app
    @Environment(\.palette) private var palette

    var body: some View {
        let reader = app.reader!
        Menu {
            Picker("After Mikra", selection: Binding(get: { reader.choice }, set: { reader.chooseCommentary($0) })) {
                ForEach(CommentaryChoice.allCases, id: \.self) { Text(app.data.choiceLabel($0)).tag($0) }
            }
        } label: {
            HStack(spacing: 4) {
                Text(app.data.choiceLabel(reader.choice)).lineLimit(1)
                Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold)).foregroundStyle(palette.muted)
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(palette.ink)
            .padding(.horizontal, 10)
            .frame(maxWidth: 150, minHeight: 32)
            .fixedSize(horizontal: true, vertical: false)
            .background(palette.card, in: Capsule())
            .overlay(Capsule().strokeBorder(palette.line))
            // The pill stays slim, but a finger gets the usual height.
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .padding(.vertical, -6)
        .accessibilityLabel("After Mikra")
        .accessibilityValue(app.data.choiceLabel(reader.choice))
    }
}

/// Seven steps: where you are, what's marked, and one tap to get anywhere.
struct AliyahStrip: View {
    @Environment(AppModel.self) private var app
    @Environment(\.palette) private var palette
    @Namespace private var current

    var body: some View {
        let reader = app.reader!
        let counted = reader.location.map { app.commentaryOf($0.id) } ?? .onkelos
        HStack(spacing: 6) {
            ForEach(0..<aliyahCount, id: \.self) { index in
                let count = aliyahMarkCount(reader.progress, index, counted)
                let done = count == 3
                let here = index == reader.aliyah
                Button {
                    withAnimation(.snappy) { reader.goToAliyah(index) }
                } label: {
                    HStack(spacing: 3) {
                        if done {
                            Image(systemName: "checkmark").font(.system(size: 10, weight: .heavy))
                        }
                        Text(here ? aliyahNames[index] : "\(index + 1)")
                            .font(.caption.weight(.semibold).monospacedDigit())
                            .lineLimit(1)
                            .fixedSize()
                    }
                    .foregroundStyle(here ? palette.onAccent : done ? palette.accent : palette.ink)
                    .padding(.horizontal, here ? 10 : 0)
                    .frame(minWidth: 30, maxWidth: here ? nil : .infinity, minHeight: 30)
                    .background {
                        ZStack {
                            Capsule().fill(count > 0 && !done ? palette.readingOn : palette.readingBackground)
                            Capsule().strokeBorder(done ? palette.readingOnLine : palette.line)
                            if here {
                                Capsule().fill(palette.accent).matchedGeometryEffect(id: "here", in: current)
                            }
                        }
                    }
                }
                .buttonStyle(PressableStyle())
                .accessibilityLabel("Aliyah \(index + 1), \(aliyahNames[index]), \(done ? "complete" : "\(count) of 3 marked")")
                .accessibilityAddTraits(here ? .isSelected : [])
            }
        }
        .animation(.spring(response: 0.35, dampingFraction: 0.8), value: reader.aliyah)
    }
}

/// One reading of a pasuk: Mikra I, Targum Onkelos, Rashi, or Mikra II.
struct PasukPartView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.palette) private var palette
    let verse: Verse
    let part: PasukPart
    var showReference = false

    var body: some View {
        let parts = part == .targum ? verse.onkelos : verse.torah
        let comments = app.data.peirushIsRashi ? verse.rashi : nil
        let isCommentary = part == .targum || part == .rashi
        VStack(alignment: .leading, spacing: 6) {
            if showReference {
                Text(app.reader.pasukReference(verse))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(palette.softInk)
                    .environment(\.layoutDirection, app.naming == .hebrew ? .rightToLeft : .leftToRight)
            }
            if part != .rashi || comments != nil {
                Text(app.reader.partLabel(part).uppercased())
                    .font(.caption2.weight(.semibold))
                    .tracking(0.5)
                    .foregroundStyle(isCommentary ? palette.accent : palette.muted)
            }
            if part == .rashi {
                if let comments { RashiText(comments: comments) } else {
                    // One slim line, so a pasuk without any doesn't slow them down.
                    Text(app.data.peirushIsRashi ? "No Rashi on this pasuk." : "\(app.readingLabel(.rashi)): use your own sefer.")
                        .font(.footnote)
                        .foregroundStyle(palette.muted)
                }
            } else if let parts {
                Text(HebrewText.inline(parts, palette: palette))
                    .foregroundStyle(palette.ink)
                    .lineSpacing(6)
                    // Always the full pasuk: on a card, layout could otherwise cut it to one line.
                    .fixedSize(horizontal: false, vertical: true)
                    .rightToLeft()
                    .textSelection(.enabled)
            } else {
                Text(part == .targum ? "Targum Onkelos is not available for this pasuk." : "This pasuk’s text is not available.")
                    .font(.footnote)
                    .foregroundStyle(palette.muted)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, part == .rashi && comments == nil ? 8 : 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(isCommentary ? palette.readingBackground : palette.card,
                    in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(palette.line))
        .padding(.top, showReference ? 8 : 0)
        // Each comment is read on its own, so a long Rashi isn't one endless element.
        .accessibilityElement(children: part == .rashi ? .contain : .combine)
    }
}

/// Every comment in full, each its own paragraph.
struct RashiText: View {
    @Environment(\.palette) private var palette
    let comments: [[TextPart]]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(comments.enumerated()), id: \.offset) { _, comment in
                Text(HebrewText.inline(comment, palette: palette, size: HebrewText.rashiSize))
                    .foregroundStyle(palette.ink)
                    .lineSpacing(4)
                    .fixedSize(horizontal: false, vertical: true)
                    .rightToLeft()
                    .textSelection(.enabled)
            }
        }
    }
}

/// A whole pasuk, as one card shows it.
struct PasukGroup: View {
    @Environment(AppModel.self) private var app
    let verse: Verse
    var body: some View {
        VStack(spacing: 10) {
            ForEach(pasukParts(app.reader.choice), id: \.self) { part in
                PasukPartView(verse: verse, part: part, showReference: part == .first)
            }
        }
    }
}

struct ClassicText: View {
    @Environment(\.palette) private var palette
    let verses: [Verse]

    var body: some View {
        let paragraphs = HebrewText.classicParagraphs(verses, palette: palette)
        LazyVStack(alignment: .leading, spacing: 16) {
            ForEach(Array(paragraphs.enumerated()), id: \.offset) { index, paragraph in
                Text(paragraph.text)
                    .foregroundStyle(palette.ink)
                    .lineSpacing(8)
                    .fixedSize(horizontal: false, vertical: true)
                    .rightToLeft()
                    .textSelection(.enabled)
                    .id("p\(index)")
            }
            EndActions().id("end").padding(.top, 10)
        }
        .scrollTargetLayout()
        .padding(16)
        .background(palette.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
}

/// The end of an aliyah: what's marked, the marking buttons, and the way on.
struct EndActions: View {
    @Environment(AppModel.self) private var app
    @Environment(\.palette) private var palette

    var body: some View {
        let reader = app.reader!
        let index = reader.aliyah
        let last = index == aliyahCount - 1
        let progress = reader.progress
        VStack(alignment: .leading, spacing: 12) {
            Text(last ? "End of \(reader.name)" : "End of \(aliyahNames[index])")
                .font(.headline)
                .foregroundStyle(palette.ink)
                .accessibilityAddTraits(.isHeader)
            if reader.mode == .classic {
                HStack(spacing: 8) {
                    ForEach([Reading.mikra1, .mikra2], id: \.self) { reading in
                        let done = progress[aliyahField(reading, index)] == true
                        MarkButton(done: done, label: done ? "\(app.readingLabel(reading)) marked" : "Mark \(app.readingLabel(reading))", canUnmark: true) {
                            reader.toggle(reading)
                        }
                    }
                }
                note("Each marks one reading of this aliyah. Tap a marked one to uncheck it.")
            } else {
                let marked = readings(reader.choice)
                WrappingRow(spacing: 14) {
                    ForEach(marked, id: \.self) { reading in
                        let on = progress[aliyahField(reading, index)] == true
                        Button { reader.toggle(reading) } label: {
                            HStack(spacing: 5) {
                                CheckBox(on: on, size: 18)
                                Text(app.readingLabel(reading)).font(.footnote).foregroundStyle(palette.ink).lineLimit(1)
                            }
                            .frame(minHeight: 44)
                        }
                        .buttonStyle(CheckPressStyle())
                        .accessibilityLabel(app.readingLabel(reading))
                        .accessibilityValue(on ? "Marked" : "Not marked")
                        .accessibilityHint(on ? "Unchecks this reading" : "Checks this reading")
                    }
                }
                let done = isMarked(progress, aliyahCompletionPatch(index, reader.choice))
                MarkButton(done: done, label: done ? "Aliyah complete" : "Mark aliyah complete") {
                    reader.mark(aliyahCompletionPatch(index, reader.choice), undo: "\(aliyahNames[index]) marked complete")
                }
                note("Marks \(listed(marked.map { app.readingLabel($0) })) for this aliyah only. Tap one above to check or uncheck it alone.")
            }
            if !reader.saveNote.isEmpty {
                Text(reader.saveNote).font(.footnote).foregroundStyle(palette.warning)
            }
            let lead = reader.marksDone
            if last {
                if let following = reader.nextParsha {
                    Button("Continue to \(app.titleName(following.names))") {
                        withAnimation(.snappy) { reader.chooseParsha(following.id) }
                    }
                    .buttonStyle(PrimaryButtonStyle(prominent: lead))
                }
                Button("Choose another parsha") { reader.choosingParsha = true }
                    .buttonStyle(PrimaryButtonStyle(prominent: false))
            } else {
                Button {
                    withAnimation(.snappy) { reader.goToAliyah(index + 1) }
                } label: {
                    HStack {
                        Text("Continue to next aliyah")
                        Text(aliyahNames[index + 1]).opacity(0.7)
                    }
                }
                .buttonStyle(PrimaryButtonStyle(prominent: lead))
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(palette.line))
        .animation(.snappy, value: progress)
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.caption).foregroundStyle(palette.muted)
    }
}

/// A row that moves on to another line when it runs out of width, as four checks can on a small phone.
struct WrappingRow: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let (points, size) = arrange(subviews, width: proposal.width ?? .infinity)
        _ = points
        return CGSize(width: proposal.width ?? size.width, height: size.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (subview, point) in zip(subviews, arrange(subviews, width: bounds.width).points) {
            subview.place(at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y),
                          proposal: ProposedViewSize(width: bounds.width, height: nil))
        }
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> (points: [CGPoint], size: CGSize) {
        var points: [CGPoint] = [], x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0, widest: CGFloat = 0
        for subview in subviews {
            let ideal = subview.sizeThatFits(.unspecified)
            let size = CGSize(width: min(ideal.width, width), height: ideal.height)
            if x > 0 && x + size.width > width { x = 0; y += row; row = 0 }
            points.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            row = max(row, size.height)
            widest = max(widest, x - spacing)
        }
        return (points, CGSize(width: widest, height: y + row))
    }
}

struct MarkButton: View {
    @Environment(\.palette) private var palette
    let done: Bool
    let label: String
    var canUnmark = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if done { Image(systemName: "checkmark").font(.footnote.weight(.bold)).transition(.scale.combined(with: .opacity)) }
                Text(label)
            }
            .font(.subheadline.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: 44)
            .foregroundStyle(done ? palette.accent : palette.onAccent)
            .background(done ? palette.readingOn : palette.accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(done ? palette.readingOnLine : .clear))
        }
        .buttonStyle(PressableStyle())
        .disabled(done && !canUnmark)
        .animation(.spring(response: 0.35, dampingFraction: 0.6), value: done)
    }
}

struct ReaderCredit: View {
    @Environment(\.palette) private var palette

    var body: some View {
        Text(LocalizedStringKey("Torah: [Miqra according to the Masorah](https://en.wikisource.org/wiki/User:Dovi/Miqra_according_to_the_Masorah), [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Targum Onkelos: Torat Emet, public domain. Rashi: Rosenbaum and Silbermann, 1929–34, public domain. All via [Sefaria](https://www.sefaria.org), with layout adapted. Every parsha is included in the app, so reading works offline."))
            .font(.caption2)
            .foregroundStyle(palette.muted)
            .tint(palette.softInk)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Every parsha of the cycle, by sefer.
struct ParshaPicker: View {
    @Environment(AppModel.self) private var app
    @Environment(\.palette) private var palette
    @Environment(\.dismiss) private var dismiss
    let current: String
    let choose: (String) -> Void

    var body: some View {
        let rows = app.rows
        NavigationStack {
            ScrollViewReader { proxy in
                List {
                    ForEach(Array(sefarim(for: app.naming).enumerated()), id: \.offset) { index, sefer in
                        Section(sefer.en) {
                            ForEach(rows.filter { seferOf($0.id) == index }) { row in
                                Button { choose(row.id) } label: {
                                    HStack {
                                        Text(app.titleName(row.names)).foregroundStyle(palette.ink)
                                        Spacer()
                                        if row.id == current { Image(systemName: "checkmark").foregroundStyle(palette.accent) }
                                        StatusRing(fraction: Double(aliyahSteps(app.state(row.id), app.commentaryOf(row.id))) / 21, done: isComplete(app.state(row.id)))
                                    }
                                }
                                .id(row.id)
                                .listRowBackground(palette.card)
                            }
                        }
                    }
                }
                .scrollContentBackground(.hidden)
                .background(palette.page)
                .onAppear { proxy.scrollTo(current, anchor: .center) }
            }
            .navigationTitle("Choose parsha")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
        .tint(palette.accent)
        .presentationDetents([.medium, .large])
    }
}
