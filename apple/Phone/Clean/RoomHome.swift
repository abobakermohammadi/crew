import SwiftUI

/// Rooms on Home: a quiet line or two for the running ones, and "New room".
/// Nothing at all until the Mac says it knows rooms.
struct RoomHomeSection: View {
    @Binding var path: [String]
    var rooms = RoomsModel.shared

    var body: some View {
        if let list = rooms.list {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 6) {
                    Button { path.append(RoomRoute.all) } label: {
                        HStack(spacing: 6) {
                            CleanHeading(text: "Rooms").fixedSize()
                            if !list.isEmpty {
                                Image(systemName: "chevron.right").font(Dial.text(.caption).weight(.semibold)).foregroundStyle(Clean.dim)
                            }
                        }
                        .cleanTarget()
                    }
                    .buttonStyle(PressStyle())
                    .disabled(list.isEmpty)
                    .accessibilityHint("Shows all rooms")
                    Spacer(minLength: 8)
                    Button { path.append(RoomRoute.new) } label: {
                        Label("New room", systemImage: "plus").font(Dial.text(.subheadline).weight(.medium)).foregroundStyle(Clean.dim)
                    }
                    .buttonStyle(CleanTextAction())
                }
                ForEach(rooms.live.prefix(2)) { RoomRow(room: $0, path: $path, brief: true).hairline() }
            }
        }
    }
}

extension Room {
    /// The phone's state mark: light while it runs, red only for trouble.
    var mark: Color { state == .failed ? Dial.red : state == .running || state == .asking || state == .done ? Dial.ink : Clean.dim }
}

struct RoomRow: View {
    var room: Room
    @Binding var path: [String]
    /// Home's row: two lines, like every other row there.
    var brief = false
    @Environment(\.dynamicTypeSize) private var type

    var body: some View {
        let newest = RoomsModel.shared.session(room.id).messages.last { $0.kind != "system" }
        let speaker = newest.map { m in room.members.first { $0.id == m.from }?.name ?? "You" }
        Button { path.append(RoomRoute.open(room.id)) } label: {
            HStack(alignment: .top, spacing: 12) {
                Thread().stroke(room.mark.opacity(0.8), style: .init(lineWidth: 1.3, lineCap: .round))
                    .overlay {
                        GeometryReader { g in
                            ForEach(0..<3, id: \.self) { i in
                                Circle().fill(room.mark).frame(width: 5, height: 5)
                                    .position([CGPoint(x: 3, y: 4), CGPoint(x: g.size.width - 3, y: 4), CGPoint(x: g.size.width / 2, y: g.size.height - 3)][i])
                            }
                        }
                    }
                    .frame(width: 28, height: 22).padding(.top, 3)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(room.title).font(Dial.text(.callout).weight(.medium)).lineLimit(type.isAccessibilitySize ? nil : 1)
                    Group {
                        if room.state == .resting, let until = room.resumes { RoomCountdown(until: until) }
                        else { Text("Round \(room.round), \(room.stateWords)") }
                    }
                    .font(Dial.text(.footnote)).foregroundStyle(room.state == .asking ? Dial.ink : Clean.dim)
                    if !brief, let newest, let speaker {
                        Text("\(speaker): \(newest.text)").font(Dial.text(.footnote)).foregroundStyle(Clean.dim)
                            .lineLimit(type.isAccessibilitySize ? 3 : 1)
                            .contentTransition(.opacity)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 6).frame(minHeight: 56)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityElement(children: .combine)
    }

    private struct Thread: Shape {
        func path(in r: CGRect) -> Path {
            var p = Path()
            let bottom = CGPoint(x: r.midX, y: r.maxY - 3)
            for x in [3, r.maxX - 3] {
                p.move(to: CGPoint(x: x, y: 4))
                p.addCurve(to: bottom, control1: CGPoint(x: x, y: r.midY + 4), control2: CGPoint(x: bottom.x, y: r.midY - 4))
            }
            return p
        }
    }
}

struct RoomList: View {
    @Binding var path: [String]
    var rooms = RoomsModel.shared

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 4) {
                // Running rooms are cards, finished ones plain rows.
                ForEach(rooms.live) { RoomRow(room: $0, path: $path).cleanCard(padding: 12) }
                ForEach((rooms.list ?? []).filter { $0.state.ended }) { RoomRow(room: $0, path: $path).hairline() }
                Button("New room", systemImage: "plus") { path.append(RoomRoute.new) }
                    .buttonStyle(CleanButtonStyle()).padding(.top, 8)
                if rooms.list?.isEmpty == true { Sleeping(text: "No rooms yet.") }
                if let problem = rooms.roomsError {
                    CleanError(text: problem)
                    Button("Try again") { Task { await rooms.refresh() } }.buttonStyle(CleanButtonStyle())
                } else if rooms.list == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            .padding(.horizontal, 18).padding(.vertical, 8)
        }
        .background(Dial.page.ignoresSafeArea())
        .task { await rooms.refresh() }
        .navigationTitle("Rooms")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("New room", systemImage: "plus") { path.append(RoomRoute.new) }
            }
        }
        .refreshable { await rooms.refresh() }
        .task { await rooms.refresh() }
    }
}
