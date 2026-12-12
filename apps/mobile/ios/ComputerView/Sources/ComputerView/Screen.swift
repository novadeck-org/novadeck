#if canImport(UIKit)
import UIKit

/// The native screen a computer's page is shown in, over the shell: a strip with the computer's
/// name and host and a way back to the list, and the page below it (mobile-rfc §3.5).
///
/// Everything in the strip is native and comes from the native list, never from the page, so a
/// page can't pass for the shell or for another computer.
final class Screen: UIViewController {
    private let name: String
    private let host: String
    private let page: UIView
    private let leave: () -> Void

    init(name: String, host: String, page: UIView, leave: @escaping () -> Void) {
        self.name = name
        self.host = host
        self.page = page
        self.leave = leave
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        return nil
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // It covers the shell whole: nothing of the shell shows around a computer's page or
        // takes a touch while one is up, and nothing of it is read out either.
        view.backgroundColor = Colours.paper
        view.accessibilityViewIsModal = true

        let back = UIButton(type: .system)
        back.setImage(UIImage(systemName: "chevron.backward"), for: .normal)
        back.tintColor = Colours.ink
        back.accessibilityLabel = Words.backToComputers
        back.addTarget(self, action: #selector(tappedBack), for: .touchUpInside)
        // The names take the strip's width, not the button.
        back.setContentHuggingPriority(.required, for: .horizontal)

        let title = UILabel()
        title.text = name
        title.font = .preferredFont(forTextStyle: .headline)
        title.adjustsFontForContentSizeCategory = true
        title.textColor = Colours.ink
        title.lineBreakMode = .byTruncatingTail

        let place = UILabel()
        place.text = host
        place.font = .preferredFont(forTextStyle: .caption1)
        place.adjustsFontForContentSizeCategory = true
        place.textColor = Colours.muted
        // A host's start and end tell two computers apart; its middle is cut first.
        place.lineBreakMode = .byTruncatingMiddle

        let names = UIStackView(arrangedSubviews: [title, place])
        names.axis = .vertical

        let strip = UIStackView(arrangedSubviews: [back, names])
        strip.axis = .horizontal
        strip.alignment = .center

        for each in [strip, page] {
            each.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(each)
        }
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            back.widthAnchor.constraint(greaterThanOrEqualToConstant: 48),
            back.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
            strip.topAnchor.constraint(equalTo: safe.topAnchor),
            strip.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            strip.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -16),
            // The page keeps clear of the bars, as it would in a browser.
            page.topAnchor.constraint(equalTo: strip.bottomAnchor),
            page.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            page.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            page.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
        ])
    }

    @objc private func tappedBack() {
        leave()
    }
}
#endif
