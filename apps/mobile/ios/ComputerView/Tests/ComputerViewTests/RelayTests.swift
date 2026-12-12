import XCTest

@testable import ComputerView

private let slot = "abcdefghijklmnopqrstuvwxyz"
private let other = "zyxwvutsrqponmlkjihgfedcba"
private let fragment = "t1.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdEfG.0123456789ABCDEF"

final class RelayTests: XCTestCase {
    private let relay = Relay()

    func test_a_computer_is_https_a_slot_under_a_built_in_relay_domain_on_the_default_port() {
        XCTAssertEqual(relay.computerOrigin("https://\(slot).novadeck.link"), "https://\(slot).novadeck.link")
        XCTAssertEqual(relay.computerOrigin("https://\(slot).novadeck.link/app/x?y#z"), "https://\(slot).novadeck.link")
        XCTAssertEqual(relay.computerOrigin("HTTPS://\(slot.uppercased()).NOVADECK.LINK/"), "https://\(slot).novadeck.link")
        XCTAssertEqual(relay.computerOrigin("https://\(slot).novadeck.link:443/"), "https://\(slot).novadeck.link")
    }

    func test_nothing_else_is_a_computer() {
        for url in [
            "http://\(slot).novadeck.link/",
            "https://\(slot).novadeck.link:8443/",
            "https://novadeck.link/",
            "https://www.novadeck.link/",
            "https://\(slot.dropLast()).novadeck.link/",
            "https://\(slot)a.novadeck.link/",
            "https://\(slot.dropLast())1.novadeck.link/",
            "https://\(slot).novadeck.link.evil.example/",
            "https://\(slot).evil.example/",
            "https://\(slot).sub.novadeck.link/",
            "https://\(slot).novadeck.link./",
            "https://user@\(slot).novadeck.link/",
            "https://user:pass@\(slot).novadeck.link/",
            "https://\(slot).novadeck.link@evil.example/",
            "https://evil.example/#https://\(slot).novadeck.link",
            "https://evil.example\\@\(slot).novadeck.link/",
            "https:\\\\\(slot).novadeck.link/",
            "https://\(slot).novadeck.link\\.evil.example/",
            "https://\(slot).novadeck.link%2eevil.example/",
            "https://\(slot).novadeck.link:44a/",
            "https://\(slot).novadeck.link:99999/",
            "https://[::1]/",
            "https://\(slot).nováděck.link/",
            "https://\(slot).novadeck.link/\tapp",
            "blob:https://\(slot).novadeck.link/1234",
            "data:text/html,hello",
            "about:blank",
            "javascript:alert(1)",
            "file:///var/mobile/Containers/Data/Application/computers.json",
            "\(slot).novadeck.link",
            "://\(slot).novadeck.link",
            "",
        ] { XCTAssertNil(relay.computerOrigin(url), url) }
    }

    func test_a_relay_on_this_machine_is_no_computer() {
        XCTAssertNil(relay.computerOrigin("http://\(slot).localhost:8787/"))
        XCTAssertNil(relay.computerOrigin("https://\(slot).localhost/"))
        XCTAssertNil(relay.computerOrigin("http://localhost:8787/"))
    }

    func test_an_origin_is_the_scheme_host_and_port_and_nothing_for_a_url_with_no_host() {
        XCTAssertEqual(relay.originOf("https://Example.COM/a?b#c"), "https://example.com")
        XCTAssertEqual(relay.originOf("http://example.com:8080/"), "http://example.com:8080")
        XCTAssertEqual(relay.originOf("https://example.com:443/"), "https://example.com")
        XCTAssertEqual(relay.originOf("https://example.com:/"), "https://example.com")
        XCTAssertEqual(relay.originOf("https://example.com:80/"), "https://example.com:80")
        XCTAssertEqual(relay.originOf("https://example.com?x=/y"), "https://example.com")
        // What a page may carry after its host is no business of the origin's.
        XCTAssertEqual(relay.originOf("https://example.com/a|b?c={d}#^"), "https://example.com")
        XCTAssertNil(relay.originOf("blob:https://example.com/1"))
        XCTAssertNil(relay.originOf("about:blank"))
        XCTAssertNil(relay.originOf("https:///no-host"))
        XCTAssertNil(relay.originOf("https:/example.com/"))
        XCTAssertNil(relay.originOf("not a url"))
    }

    func test_a_scheme_is_read_from_any_url() {
        XCTAssertEqual(relay.schemeOf("BLOB:https://example.com/1"), "blob")
        XCTAssertEqual(relay.schemeOf("tel:123"), "tel")
        XCTAssertEqual(relay.schemeOf("about:blank"), "about")
        XCTAssertNil(relay.schemeOf("//example.com/"))
        XCTAssertNil(relay.schemeOf("1x:y"))
        XCTAssertNil(relay.schemeOf(""))
    }

    func test_a_pairing_link_is_a_computers_bare_origin_with_a_well_formed_fragment() {
        let link = Invite.link(origin: "https://\(slot).novadeck.link", fragment: fragment)
        XCTAssertEqual(relay.invite("https://\(slot).novadeck.link/#\(fragment)"), link)
        XCTAssertEqual(relay.invite("  https://\(slot).novadeck.link#\(fragment)\n"), link)
    }

    func test_anything_else_isnt_a_link() {
        for text in [
            "",
            "hello",
            "https://\(slot).novadeck.link/",
            "https://\(slot).novadeck.link/#",
            "https://\(slot).novadeck.link/#short",
            "https://\(slot).novadeck.link/#\(String(repeating: "a", count: 201))",
            "https://\(slot).novadeck.link/#t1.<script>",
            "https://\(slot).novadeck.link/#t1.abc%20def",
            "https://\(slot).novadeck.link/#t1.abcdéf.abcdef",
            "https://\(slot).novadeck.link/app/#\(fragment)",
            "https://\(slot).novadeck.link/?add#\(fragment)",
            "https://\(slot).novadeck.link/?x=1#\(fragment)",
            "https://\(slot).novadeck.link/?#\(fragment)",
            "https://user@\(slot).novadeck.link/#\(fragment)",
            "http://\(slot).novadeck.link/#\(fragment)",
            "http://\(slot).localhost:8787/#\(fragment)",
            "http://relay.example/#\(fragment)",
            "intent://\(slot).novadeck.link/#\(fragment)",
            "https://\(slot).novadeck.link/#\(fragment) https://\(other).novadeck.link/#\(fragment)",
            "https://\(slot).novadeck.link/#\(fragment)\nhttps://\(other).novadeck.link/#\(fragment)",
        ] { XCTAssertEqual(relay.invite(text), .notALink, text) }
    }

    func test_the_same_shape_on_another_https_host_is_another_relays_link_kept_as_its_host_alone() {
        XCTAssertEqual(relay.invite("https://\(slot).Relay.Example/#\(fragment)"), .otherRelay(host: "\(slot).relay.example"))
        XCTAssertEqual(relay.invite("https://relay.example:8443/#\(fragment)"), .otherRelay(host: "relay.example"))
    }

    func test_a_damaged_link_under_this_apps_relay_is_no_link_and_no_other_relays_either() {
        for text in [
            "https://\(slot).novadeck.link:8443/#\(fragment)",
            "https://\(slot).novadeck.link./#\(fragment)",
            "https://not-a-slot.novadeck.link/#\(fragment)",
            "https://deeper.\(slot).novadeck.link/#\(fragment)",
            "https://novadeck.link/#\(fragment)",
        ] { XCTAssertEqual(relay.invite(text), .notALink, text) }
    }

    func test_everything_under_a_relays_domain_is_a_computers_ground_however_a_url_spells_it() {
        for url in [
            "https://\(slot).novadeck.link/",
            "https://u:p@\(slot).novadeck.link/",
            "https://\(slot).NOVADECK.link:8443/x?y#z",
            "http://anything.novadeck.link/",
            "https://a.b.novadeck.link/",
        ] { XCTAssertTrue(relay.underRelay(url), url) }
        for url in [
            "https://novadeck.link/",
            "https://example.com/",
            "https://novadeck.link.example.com/",
            "https://notnovadeck.link/",
            "https://example.com/?next=https://\(slot).novadeck.link/",
            "https://\(slot).localhost:8789/",
            "about:blank",
        ] { XCTAssertFalse(relay.underRelay(url), url) }
    }

    func test_a_url_keeps_its_origin_whatever_its_path_query_or_fragment_holds() {
        let origin = "https://\(slot).novadeck.link"
        for rest in ["/a|b", "/?q=^{x}`", "/#x{y}", "/%zz", "/?q=a\\b", "?x", "#y", ""] {
            XCTAssertEqual(relay.originOf("\(origin)\(rest)"), origin, rest)
        }
        XCTAssertNil(relay.originOf("\(origin)\\x/"))
        XCTAssertNil(relay.originOf("\(origin)/a b"))
        XCTAssertNil(relay.originOf("\(origin)./"))
    }
}
