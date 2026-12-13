#if canImport(UIKit)
import UIKit

/// The pool page occupies the whole safe area over the shell.
final class Screen: UIViewController {
    private let page: UIView

    init(page: UIView) {
        self.page = page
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

        page.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(page)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            page.topAnchor.constraint(equalTo: safe.topAnchor),
            page.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            page.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            page.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
        ])
    }
}
#endif
