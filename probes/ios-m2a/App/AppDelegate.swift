import UIKit

// The probe's app is a window and nothing else. The tests are hosted in it, and put their web
// views on its root view, so every web view belongs to a real app with a real Info.plist.

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        // The app's own record of leaving and returning to the foreground, in the test log: a
        // suspended app looks, from a test, like a clock that jumped.
        let names: [(Notification.Name, String)] = [
            (UIApplication.didBecomeActiveNotification, "active"),
            (UIApplication.willResignActiveNotification, "resigning"),
            (UIApplication.didEnterBackgroundNotification, "background"),
            (UIApplication.willEnterForegroundNotification, "foreground"),
            (UIApplication.didReceiveMemoryWarningNotification, "memory-warning"),
        ]
        for (name, label) in names {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                print("M2A-APP \(label) \(ISO8601DateFormatter().string(from: Date()))")
            }
        }
        return true
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = RootViewController()
        window.makeKeyAndVisible()
        self.window = window
        Stage.window = window
    }
}

final class RootViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
    }
}

/// Where the tests find the app's window.
@MainActor
enum Stage {
    static weak var window: UIWindow?

    static func rootViewController(timeout: TimeInterval = 30) async throws -> UIViewController {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let root = window?.rootViewController {
                root.loadViewIfNeeded()
                return root
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw NSError(domain: "M2AProbe", code: 1, userInfo: [NSLocalizedDescriptionKey: "the app's window never appeared"])
    }
}
