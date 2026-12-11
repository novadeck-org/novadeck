import UIKit
import WebKit
import XCTest

@testable import M2AProbe

/// The host names the job's /etc/hosts points at the probe's server (scripts/run.sh).
enum Hosts {
    static let a = "m2a-a.novadeck.link"
    static let b = "m2a-b.novadeck.link"
    static let numbered = (1...6).map { "m2a-\($0).novadeck.link" }
    /// Under a suffix that is on the Public Suffix List, as a slot would be if novadeck.link were.
    static let suffixed = "relay.m2a-probe.workers.dev"
    static let suffixedSibling = "other.m2a-probe.workers.dev"
    static let suffixedStranger = "relay.m2a-other.workers.dev"
}

/// How a page load ended, as the harness can see it without touching the page.
enum PageOutcome {
    case result([String: Any])
    case failed([String])
    case timeout(String)

    var json: [String: Any]? {
        if case .result(let value) = self { return value }
        return nil
    }

    /// For the evidence: the page's own report, or why there isn't one.
    var evidence: Any {
        switch self {
        case .result(let value): return value
        case .failed(let failures): return ["navigationFailed": failures]
        case .timeout(let title): return ["timeout": title]
        }
    }

    func dict(_ key: String) -> [String: Any]? { json?[key] as? [String: Any] }
    func string(_ key: String) -> String? { json?[key] as? String }
}

extension Dictionary where Key == String, Value == Any {
    func flag(_ key: String) -> Bool { (self[key] as? Bool) ?? false }
    func text(_ key: String) -> String? { self[key] as? String }
}

/// One line per finding, appended to results.jsonl in M2A_OUT and printed, so a result survives
/// even if the file can't be written. A finding is recorded, not asserted: the job is green when
/// the harness ran, and the table says what it found.
@MainActor
enum Results {
    static let environment = ProcessInfo.processInfo.environment

    static func record(_ item: String, _ status: String, _ evidence: [String: Any]) {
        let boundList = Bundle.main.object(forInfoDictionaryKey: "WKAppBoundDomains") as? [String]
        let bound: Any = boundList.map { $0 as Any } ?? "no key"
        let entry: [String: Any] = [
            "item": item,
            "status": status,
            "variant": Bundle.main.object(forInfoDictionaryKey: "M2AVariant") as? String ?? "?",
            "appBound": bound,
            "os": UIDevice.current.systemVersion,
            "at": ISO8601DateFormatter().string(from: Date()),
            "evidence": evidence,
        ]
        guard JSONSerialization.isValidJSONObject(entry),
            let data = try? JSONSerialization.data(withJSONObject: entry, options: [.sortedKeys]),
            let line = String(data: data, encoding: .utf8)
        else {
            print("M2A-RESULT-UNSERIALIZABLE \(item) \(status) \(evidence)")
            return
        }
        print("M2A-RESULT \(line)")
        guard let out = environment["M2A_OUT"] else { return }
        let file = URL(fileURLWithPath: out).appendingPathComponent("results.jsonl")
        if let handle = try? FileHandle(forWritingTo: file) {
            handle.seekToEndOfFile()
            handle.write(Data((line + "\n").utf8))
            try? handle.close()
        } else {
            try? Data((line + "\n").utf8).write(to: file)
        }
    }
}

@MainActor
class ProbeCase: XCTestCase {
    var root: UIViewController!
    var views: [ComputerView] = []

    var port: Int { Int(Results.environment["M2A_PORT"] ?? "") ?? 8443 }
    var variant: String { Bundle.main.object(forInfoDictionaryKey: "M2AVariant") as? String ?? "?" }

    override func setUp() async throws {
        continueAfterFailure = true
        root = try await Stage.rootViewController()
    }

    override func tearDown() async throws {
        for view in views { view.close() }
        views.removeAll()
    }

    func short() -> String { String(UUID().uuidString.prefix(8)).lowercased() }

    func origin(_ host: String) -> Origin { Origin(scheme: "https", host: host, port: port) }

    func url(_ host: String, _ path: String, _ query: [String: String] = [:]) -> URL {
        var components = URLComponents()
        components.scheme = "https"
        components.host = host
        components.port = port
        components.path = path
        if !query.isEmpty {
            components.queryItems = query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        }
        return components.url!
    }

    func open(_ host: String, store: ComputerView.Store, limits: Bool = true, channel: Bool = false) -> ComputerView {
        let view = ComputerView(
            store: store, origin: origin(host), limitsToAppBound: limits, installChannel: channel, in: root.view)
        views.append(view)
        return view
    }

    func close(_ view: ComputerView) {
        view.close()
        views.removeAll { $0 === view }
    }

    func pause(_ seconds: Double) async {
        try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }

    /// Loads a probe page and waits for its report: a title that starts with "M2A:" and carries
    /// this load's id (and, when asked, comes from `reportingHost`).
    func load(
        _ view: ComputerView,
        _ host: String,
        _ path: String,
        ops: String? = nil,
        query: [String: String] = [:],
        reportingHost: String? = nil,
        timeout: TimeInterval = 45
    ) async -> PageOutcome {
        var query = query
        let id = query["id"] ?? short()
        query["id"] = id
        if let ops { query["ops"] = ops }
        view.load(url(host, path, query))
        return await report(
            id: id, reportingHost: reportingHost, timeout: timeout, title: { view.webView.title },
            failures: { view.failures })
    }

    func report(
        id: String?,
        reportingHost: String? = nil,
        timeout: TimeInterval,
        title currentTitle: () -> String?,
        failures: () -> [String] = { [] }
    ) async -> PageOutcome {
        let deadline = Date().addingTimeInterval(timeout)
        var failedAt: Date?
        func reported() -> [String: Any]? {
            guard let title = currentTitle(), title.hasPrefix("M2A:"),
                let data = String(title.dropFirst(4)).data(using: .utf8),
                let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            else { return nil }
            let sameID = id == nil || (json["id"] as? String) == id
            let sameHost = reportingHost == nil || ((json["host"] as? String) ?? "").hasPrefix(reportingHost!)
            return sameID && sameHost ? json : nil
        }
        while Date() < deadline {
            if let json = reported() { return .result(json) }
            // A failed navigation can still be followed by a report (a frame's failure, say), so
            // give the page a moment before calling it failed.
            if !failures().isEmpty {
                if failedAt == nil { failedAt = Date() }
                if Date().timeIntervalSince(failedAt!) > 3 { return .failed(failures()) }
            }
            await pause(0.1)
        }
        // A runner that stalls can pass the deadline between two looks: look once more.
        if let json = reported() { return .result(json) }
        return .timeout(currentTitle() ?? "")
    }

    /// Whether the probe's server answers for `host` from inside the simulator, outside WebKit:
    /// the host name resolves and the job's CA is trusted.
    func serverAnswers(_ host: String) async -> [String: Any] {
        do {
            let (data, response) = try await URLSession.shared.data(from: url(host, "/__server/ping"))
            return [
                "status": (response as? HTTPURLResponse)?.statusCode ?? 0,
                "body": String(data: data, encoding: .utf8) ?? "",
            ]
        } catch {
            return ["error": "\((error as NSError).domain) \((error as NSError).code): \(error.localizedDescription)"]
        }
    }

    /// The app-bound list as WebKit parsed it (SPI, probe only).
    func webKitAppBoundDomains() async -> [String] {
        await WebKitSPI.appBoundDomains(WKWebsiteDataStore.default()) ?? ["<no SPI>"]
    }

    func serviceWorkerWorked(_ outcome: PageOutcome) -> Bool {
        guard let sw = outcome.dict("sw") else { return false }
        return sw.flag("reg") && sw.flag("active") && sw.flag("ctl") && sw.flag("bysw")
    }
}
