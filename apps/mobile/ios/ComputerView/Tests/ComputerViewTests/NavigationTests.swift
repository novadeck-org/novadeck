import XCTest

@testable import ComputerView

private let own = "https://abcdefghijklmnopqrstuvwxyz.novadeck.link"
private let other = "https://zyxwvutsrqponmlkjihgfedcba.novadeck.link"

final class NavigationTests: XCTestCase {
    private let navigation = Navigation(relay: Relay())

    func test_the_views_own_origin_stays_with_a_tap_or_without() {
        for url in ["\(own)/", "\(own)/app/", "\(own)/?paired", "\(own)/app/files/a.txt?x=1#y", "\(own):443/"] {
            for gesture in [true, false] {
                XCTAssertEqual(navigation.verdict(own: own, url: url, gesture: gesture), .stay, url)
            }
        }
    }

    func test_another_https_site_opens_in_the_browser_on_a_tap_and_nowhere_without_one() {
        for url in ["https://example.com/", "https://novadeck.dev/docs", "https://novadeck.link/"] {
            XCTAssertEqual(navigation.verdict(own: own, url: url, gesture: true), .browser, url)
            XCTAssertEqual(navigation.verdict(own: own, url: url, gesture: false), .cancel, url)
        }
    }

    func test_another_computers_origin_is_refused_by_every_route_a_pairing_link_included() {
        for url in ["\(other)/", "\(other)/app/", "\(other)/?add#t1.key.code", "\(other)/#t1.key.code"] {
            for gesture in [true, false] {
                XCTAssertEqual(navigation.verdict(own: own, url: url, gesture: gesture), .refuse, url)
            }
        }
    }

    func test_another_computers_address_is_refused_however_it_is_spelled() {
        let host = String(other.dropFirst("https://".count))
        let mine = String(own.dropFirst("https://".count))
        for url in [
            "https://u@\(host)/?add#t1.key.code",
            "https://u:p@\(host)/",
            "https://\(host)./?add#t1.key.code",
            "https://\(host):8443/?add#t1.key.code",
            "https://\(host.uppercased())/#t1.key.code",
            "https://deeper.\(host)/",
            "https://not-a-slot.novadeck.link/#t1.key.code",
            "http://\(host)/",
            // The view's own address, spelled as some other origin.
            "\(own)./app/",
            "\(own):8443/app/",
            "http://\(mine)/app/",
        ] {
            for gesture in [true, false] {
                XCTAssertEqual(navigation.verdict(own: own, url: url, gesture: gesture), .refuse, url)
            }
        }
    }

    func test_a_page_of_the_views_own_origin_stays_whatever_its_path_query_or_fragment_holds() {
        let mine = String(own.dropFirst("https://".count))
        for url in [
            "\(own)/app/?q=a|b", "\(own)/app/?q=^{x}`", "\(own)/app/#x{y}", "\(own)/app/%zz", "\(own)/app/?q=100%", "\(own)/app/[1]",
            "\(own)/app/?q=a\\b", "https://u@\(mine)/app/",
        ] {
            XCTAssertEqual(navigation.verdict(own: own, url: url, gesture: false), .stay, url)
            XCTAssertTrue(navigation.onOrigin(own: own, url: url), url)
        }
        XCTAssertEqual(navigation.mark(own: own, url: "\(own)/app/?q=a|b#x{y}"), .reachedApp)
    }

    func test_a_url_the_reader_cant_make_out_is_refused() {
        for url in [
            "https://exa mple.com/", "https://example.com/a b", "https://example.com/\n", "https://[::1]/", "https://example.com:99999/",
            "https://example.com:8x/", "https://exa\\mple.com/", "https://example.com\\@\(own)/", "https://exämple.com/", "https://example.com./",
        ] {
            for gesture in [true, false] {
                XCTAssertEqual(navigation.verdict(own: own, url: url, gesture: gesture), .refuse, url)
            }
        }
    }

    func test_every_other_scheme_is_refused_with_a_tap_or_without() {
        for url in [
            "http://example.com/",
            "http://abcdefghijklmnopqrstuvwxyz.novadeck.link/",
            "itms-apps://apps.apple.com/app/id1",
            "tel:123",
            "mailto:someone@example.com",
            "sms:123",
            "facetime:someone@example.com",
            "x-apple-reminder://",
            "blob:\(own)/1234-5678",
            "data:text/html,<h1>hello</h1>",
            "about:blank",
            "about:srcdoc",
            "javascript:alert(1)",
            "file:///var/mobile/a.html",
            "capacitor://localhost/",
            "novadeck://open",
            "https:///no-host",
            "",
        ] {
            for gesture in [true, false] {
                XCTAssertEqual(navigation.verdict(own: own, url: url, gesture: gesture), .refuse, url)
            }
        }
    }

    func test_a_look_alike_of_the_views_origin_is_not_the_views_origin() {
        for url in [
            "\(own).evil.example/",
            "\(own)./",
            "https://abcdefghijklmnopqrstuvwxyz.novadeck.link@evil.example/",
            "https://evil.example/\(own)",
            "\(own):8443/",
        ] { XCTAssertNotEqual(navigation.verdict(own: own, url: url, gesture: false), .stay, url) }
    }

    func test_the_last_guard_knows_the_views_own_origin_from_any_other() {
        XCTAssertTrue(navigation.onOrigin(own: own, url: "\(own)/app/"))
        XCTAssertFalse(navigation.onOrigin(own: own, url: "\(other)/app/"))
        XCTAssertFalse(navigation.onOrigin(own: own, url: "about:blank"))
        XCTAssertFalse(navigation.onOrigin(own: own, url: "data:text/html,x"))
    }

    func test_a_frame_may_load_what_webkit_shows_itself_and_nothing_another_app_would_open() {
        for url in ["https://example.com/embed", "\(other)/", "about:blank", "about:srcdoc", "blob:\(own)/1234", "data:text/html,x"] {
            XCTAssertTrue(navigation.frameMayLoad(url), url)
        }
        for url in ["tel:123", "sms:123", "mailto:a@example.com", "itms-apps://apps.apple.com/app/id1", "novadeck://open", "http://example.com/", ""] {
            XCTAssertFalse(navigation.frameMayLoad(url), url)
        }
    }

    func test_the_loaders_marks_are_read_from_the_top_level_url_of_the_views_own_origin() {
        XCTAssertEqual(navigation.mark(own: own, url: "\(own)/?paired"), .paired)
        XCTAssertEqual(navigation.mark(own: own, url: "\(own)?paired"), .paired)
        XCTAssertEqual(navigation.mark(own: own, url: "\(own)/?unpaired"), .unpaired)
        XCTAssertEqual(navigation.mark(own: own, url: "\(own)/app/"), .reachedApp)
        XCTAssertEqual(navigation.mark(own: own, url: "\(own)/app/index.html?x#y"), .reachedApp)
        XCTAssertEqual(navigation.mark(own: own, url: "\(own)/?paired#anything"), .paired)
    }

    func test_nothing_else_is_a_mark() {
        for url in [
            "\(own)/",
            "\(own)/?add",
            "\(own)/?paired=1",
            "\(own)/?paired&x",
            "\(own)/x?paired",
            "\(own)/app",
            "\(own)/apparatus/",
            "\(own)/#?paired",
            "\(other)/?paired",
            "\(other)/app/",
            "https://example.com/?unpaired",
            "about:blank",
        ] { XCTAssertNil(navigation.mark(own: own, url: url), url) }
    }
}
