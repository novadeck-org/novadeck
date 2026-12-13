import SwiftUI

// The app takes no link from outside: no URL scheme, no universal link. A computer is added
// only from inside it, by a scan or a paste the person makes there (mobile-rfc §3.3).
@main
struct NovadeckApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .ignoresSafeArea()
        }
    }
}
