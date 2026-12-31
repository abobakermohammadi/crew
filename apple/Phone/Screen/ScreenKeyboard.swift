// The keyboard, with no text field behind it: characters go straight to the Mac and are never kept.
import UIKit

/// Whatever the keyboard types into: the Mac screen or the Windows PC.
@MainActor protocol ScreenTyping: AnyObject {
    func type(_ text: String)
    func key(_ name: String, extra: [String])
}
extension ScreenSession: ScreenTyping {}

final class ScreenKeyboardView: UIView, UIKeyInput {
    private let session: any ScreenTyping
    var onHide: () -> Void = {}

    init(session: any ScreenTyping) {
        self.session = session
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError() }

    override var canBecomeFirstResponder: Bool { true }
    override func resignFirstResponder() -> Bool {
        let done = super.resignFirstResponder()
        if done { onHide() }
        return done
    }

    // Nothing to learn from: no correcting, no suggesting, and iOS treats it as a password field.
    @objc var autocorrectionType: UITextAutocorrectionType = .no
    @objc var autocapitalizationType: UITextAutocapitalizationType = .none
    @objc var spellCheckingType: UITextSpellCheckingType = .no
    @objc var smartQuotesType: UITextSmartQuotesType = .no
    @objc var smartDashesType: UITextSmartDashesType = .no
    @objc var smartInsertDeleteType: UITextSmartInsertDeleteType = .no
    @objc var inlinePredictionType: UITextInlinePredictionType = .no
    @objc var keyboardAppearance: UIKeyboardAppearance = .dark
    @objc var isSecureTextEntry = true

    var hasText: Bool { true } // so delete always arrives
    func insertText(_ text: String) { session.type(text) }
    func deleteBackward() { session.key("delete", extra: []) }

    // A hardware keyboard: special keys and shortcuts go across as keys.
    private static let special: [UIKeyboardHIDUsage: String] = [
        .keyboardEscape: "esc", .keyboardTab: "tab", .keyboardLeftArrow: "left", .keyboardRightArrow: "right",
        .keyboardUpArrow: "up", .keyboardDownArrow: "down", .keyboardHome: "home", .keyboardEnd: "end",
        .keyboardPageUp: "pageup", .keyboardPageDown: "pagedown", .keyboardDeleteForward: "forwarddelete",
    ]

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        var rest = presses
        for press in presses {
            guard let key = press.key else { continue }
            var mods: [String] = []
            if key.modifierFlags.contains(.command) { mods.append("cmd") }
            if key.modifierFlags.contains(.control) { mods.append("ctrl") }
            if key.modifierFlags.contains(.alternate) { mods.append("alt") }
            if key.modifierFlags.contains(.shift) { mods.append("shift") }
            if let name = Self.special[key.keyCode] {
                session.key(name, extra: mods)
            } else if mods.contains("cmd") || mods.contains("ctrl"), ScreenKeys.resolve(key.charactersIgnoringModifiers.lowercased()) != nil {
                session.key(key.charactersIgnoringModifiers.lowercased(), extra: mods)
            } else {
                continue
            }
            rest.remove(press)
        }
        if !rest.isEmpty { super.pressesBegan(rest, with: event) }
    }
}
