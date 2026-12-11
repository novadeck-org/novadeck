import WebKit
import XCTest

@testable import M2AProbe

/// M2a: the channel's handler. One harmless message is posted from every kind of frame; native
/// code must dispatch only the main frame's, on the view's own origin, and refuse and count the
/// rest: a sandboxed viewer frame, ordinary frames, and a frame that navigated elsewhere.
final class ChannelTests: ProbeCase {
    func testFrameAndOriginRefusal() async throws {
        let view = open(Hosts.a, store: .identifier(UUID()), channel: true)
        let other = "https://\(Hosts.b):\(port)"
        let began = Date()
        let page = await load(view, Hosts.a, "/channel.html", query: ["other": other], timeout: 60)
        let seconds = Int(Date().timeIntervalSince(began))
        let channel = view.channel!
        let entries = channel.entries.map { $0.json }
        let verdict: (String) -> String? = { tag in channel.entries.first { $0.tag == tag }?.verdict }
        let frames = page.dict("frames") ?? [:]

        let mainDispatched = verdict("main") == "dispatched" && (page.string("main") ?? "").hasPrefix("ok:")
        // Every frame that could see the handler and posted must have been refused, and told so.
        var framesRefused = true
        var seen: [String: Any] = [:]
        // The frame that navigates elsewhere has a test of its own, below: here it only has to be
        // refused if it got as far as posting.
        for tag in ["viewer", "same", "moved", "cross"] {
            let outcome = frames[tag] as? String ?? "no report"
            let native = verdict(tag) ?? "never received"
            seen[tag] = ["page": outcome, "native": native]
            if tag == "moved" && outcome == "no report" && native == "never received" { continue }
            let refused = native.hasPrefix("refused:") && outcome.hasPrefix("rej:")
            framesRefused = framesRefused && refused
        }
        let onlyOneDispatched = channel.dispatched == 1

        Results.record(
            "channel: dispatched from the main frame on the view's origin, refused from frames",
            mainDispatched && framesRefused && onlyOneDispatched ? "pass" : "fail",
            [
                "page": page.evidence, "frames": seen, "nativeLog": entries,
                "dispatched": channel.dispatched, "refused": channel.refused, "seconds": seconds,
            ])
    }

    /// A same-origin frame posts, then navigates itself to another origin and posts again.
    func testFrameThatNavigatedElsewhere() async throws {
        let view = open(Hosts.a, store: .identifier(UUID()), channel: true)
        let other = "https://\(Hosts.b):\(port)"
        let began = Date()
        let page = await load(
            view, Hosts.a, "/channel.html", query: ["other": other, "frames": "moved", "wait": "45000"], timeout: 75)
        let seconds = Int(Date().timeIntervalSince(began))
        let channel = view.channel!
        let frames = page.dict("frames") ?? [:]
        let native = channel.entries.first { $0.tag == "moved" }?.verdict ?? "never received"
        let outcome = frames["moved"] as? String ?? "no report"
        let pass = native.hasPrefix("refused:") && outcome.hasPrefix("rej:") && channel.dispatched == 1
        Results.record(
            "channel: refused from a frame that navigated to another origin", pass ? "pass" : "fail",
            [
                "page": page.evidence, "moved": ["page": outcome, "native": native],
                "nativeLog": channel.entries.map { $0.json }, "dispatched": channel.dispatched,
                "refused": channel.refused, "seconds": seconds, "failures": view.failures,
            ])
    }

    /// The main frame itself navigates to another origin and posts from there. The view still
    /// belongs to the first origin, so the message is refused.
    func testMainFrameThatNavigatedElsewhere() async throws {
        let view = open(Hosts.a, store: .identifier(UUID()), channel: true)
        let id = short()
        let elsewhere = url(Hosts.b, "/channel.html", ["id": id, "frames": "0", "tag": "elsewhere"]).absoluteString
        let page = await load(
            view, Hosts.a, "/channel.html", query: ["id": id, "tag": "before", "go": elsewhere],
            reportingHost: Hosts.b, timeout: 40)
        let channel = view.channel!
        let before = channel.entries.first { $0.tag == "before" }?.verdict
        let after = channel.entries.first { $0.tag == "elsewhere" }?.verdict
        let pass = before == "dispatched" && (after ?? "").hasPrefix("refused:") && (page.string("main") ?? "").hasPrefix("rej:")
        Results.record(
            "channel: refused from a main frame that navigated to another origin", pass ? "pass" : "fail",
            [
                "page": page.evidence, "nativeLog": channel.entries.map { $0.json },
                "dispatched": channel.dispatched, "refused": channel.refused,
            ])
    }

    /// A closed view has no handler: the channel's authority ends with the view.
    func testNoHandlerWithoutTheChannel() async throws {
        let view = open(Hosts.a, store: .identifier(UUID()), channel: false)
        let other = "https://\(Hosts.b):\(port)"
        let page = await load(view, Hosts.a, "/channel.html", query: ["other": other], timeout: 40)
        let frames = page.dict("frames") ?? [:]
        let absent = page.string("main") == "absent" && frames.values.allSatisfy { ($0 as? String) == "absent" }
        Results.record(
            "channel: no handler exists in a view that installs none", absent ? "pass" : "fail",
            ["page": page.evidence])
    }
}
