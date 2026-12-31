// Pictures of a chat on the phone, and notes on them (docs/PICTURE-NOTES-TASK.md). The drawing, pins, drafts and
// sending text are the shared piece the Mac uses: apple/Shared/PictureNotes.swift.
import SwiftUI

extension View {
    /// Opens a picture over the whole screen. `sent` gets the id of the attachment that was marked and sent.
    func pictureNotes(_ show: Binding<PictureShow?>, sent: @escaping (UUID) -> Void = { _ in }) -> some View {
        fullScreenCover(item: show) { picture in
            let model = AppModel.shared
            PictureEditor(show: picture, client: try? model.client(), choices: NoteDestination.choices(model.state.agents),
                          close: { show.wrappedValue = nil }) { chat, words, file, original in
                model.say(words, to: chat, files: [file])
                if let original { sent(original) }
            }
        }
    }
}
