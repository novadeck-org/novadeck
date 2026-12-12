#if canImport(UIKit)
import UIKit

/// The system's own Paste button, which the shell's Add screen leaves a slot for. A tap on it is
/// the person's leave to read the clipboard, so iOS asks nothing more. A read without it brings
/// "Allow Paste?" every time.
///
/// What was pasted is handed to native code alone: the shell never sees it.
final class PasteSlot: UIView {
    private let pasted: @MainActor (String?) -> Void

    init(pasted: @escaping @MainActor (String?) -> Void) {
        self.pasted = pasted
        super.init(frame: .zero)
        // A link comes as text or as a URL, depending on where it was copied.
        let accepted = UIPasteConfiguration(forAccepting: NSString.self)
        accepted.addTypeIdentifiers(forAccepting: NSURL.self)
        pasteConfiguration = accepted

        let look = UIPasteControl.Configuration()
        look.displayMode = .labelOnly
        look.cornerStyle = .fixed
        look.cornerRadius = 12
        look.baseBackgroundColor = Colours.strong
        look.baseForegroundColor = Colours.onStrong
        let control = UIPasteControl(configuration: look)
        control.target = self
        control.frame = bounds
        control.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(control)
    }

    required init?(coder: NSCoder) {
        return nil
    }

    override func canPaste(_ itemProviders: [NSItemProvider]) -> Bool {
        true
    }

    override func paste(itemProviders: [NSItemProvider]) {
        let answer = pasted
        if let text = itemProviders.first(where: { $0.canLoadObject(ofClass: String.self) }) {
            _ = text.loadObject(ofClass: String.self) { found, _ in
                DispatchQueue.main.async { MainActor.assumeIsolated { answer(found) } }
            }
        } else if let link = itemProviders.first(where: { $0.canLoadObject(ofClass: URL.self) }) {
            _ = link.loadObject(ofClass: URL.self) { found, _ in
                DispatchQueue.main.async { MainActor.assumeIsolated { answer(found?.absoluteString) } }
            }
        } else {
            answer(nil)
        }
    }
}
#endif
