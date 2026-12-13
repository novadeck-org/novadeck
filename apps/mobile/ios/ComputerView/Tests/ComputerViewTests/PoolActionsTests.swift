import XCTest

@testable import ComputerView

private let g = "https://gggggggggggggggggggggggggg.novadeck.link"
private let h = "https://hhhhhhhhhhhhhhhhhhhhhhhhhh.novadeck.link"

/// Hold WebKit's first callback to let a second result or a shell call arrive.
private final class DelayedStores: Stores {
    var reply: ((Set<String>) -> Void)?

    func names(_ then: @escaping (Set<String>) -> Void) {
        reply = then
    }

    func delete(_ id: String, _ then: @escaping () -> Void) {
        XCTFail("No store listed for deletion")
    }
}

final class PoolActionsTests: XCTestCase {
    @MainActor
    func test_replacement_waits_for_cleanup_and_consumes_the_link_once() async throws {
        let phone = Phone()
        let keeper = phone.start().keeper
        let id = try keeper.add(origin: g).row.id
        try keeper.paired(id)
        let stores = DelayedStores()
        let actions = PoolActions(keeper: keeper, stores: stores)
        var answers: [Bool] = []
        var closes = 0

        actions.replace(origin: h, fragment: "test")
        XCTAssertThrowsError(try actions.finish(replace: true))
        XCTAssertThrowsError(try actions.unpair(id, replace: false) { _ in XCTFail() })
        XCTAssertThrowsError(try actions.unpair("wrong", replace: true) { _ in XCTFail() })
        let row = try XCTUnwrap(actions.unpair(id, replace: true) { answers.append($0) })
        XCTAssertEqual(row.id, id)
        XCTAssertFalse(keeper.mayOpen(row))
        XCTAssertEqual(phone.list?.unconfirmed, true)
        XCTAssertTrue(keeper.computers.deletions.contains(try XCTUnwrap(row.storeId)))
        actions.cancelReplacement()
        XCTAssertThrowsError(try actions.finish(replace: true))

        XCTAssertTrue(actions.complete("1 told") { closes += 1 })
        XCTAssertFalse(actions.complete("1 unconfirmed") { closes += 1 })
        XCTAssertEqual(closes, 1)
        XCTAssertTrue(answers.isEmpty)
        XCTAssertThrowsError(try actions.finish(replace: true))
        let reply = try XCTUnwrap(stores.reply)
        reply([])
        XCTAssertEqual(answers, [true])
        XCTAssertFalse(keeper.computers.unconfirmed)
        let link = try XCTUnwrap(actions.finish(replace: true))
        XCTAssertEqual(link.origin, h)
        XCTAssertEqual(link.fragment, "test")
        XCTAssertNil(try actions.finish(replace: true))
        XCTAssertFalse(actions.busy)
    }

    @MainActor
    func test_no_answer_leaves_a_warning_until_the_person_finishes() async throws {
        let process = Phone().start()
        let keeper = process.keeper
        let row = try keeper.add(origin: g).row
        let actions = PoolActions(keeper: keeper, stores: process)
        var answers: [Bool] = []
        actions.replace(origin: h, fragment: "test")
        _ = try actions.unpair(row.id, replace: true) { answers.append($0) }
        XCTAssertTrue(actions.complete("1 unconfirmed") {})
        XCTAssertFalse(actions.complete("1 told") { XCTFail() })
        XCTAssertEqual(answers, [false])
        XCTAssertTrue(keeper.computers.unconfirmed)
        XCTAssertNil(try actions.finish(replace: false))
        XCTAssertFalse(keeper.computers.unconfirmed)
        XCTAssertNil(try actions.finish(replace: true))
    }

    @MainActor
    func test_a_restored_row_has_no_page_to_ask_and_keeps_its_warning() async throws {
        let phone = Phone()
        let first = phone.start()
        let row = try first.keeper.add(origin: g).row
        first.open(row)
        try first.keeper.paired(row.id)
        phone.marker = .absent
        let restored = phone.start()
        let actions = PoolActions(keeper: restored.keeper, stores: restored)
        var answers: [Bool] = []
        XCTAssertNil(try actions.unpair(row.id, replace: false) { answers.append($0) })
        XCTAssertTrue(actions.complete("1 unconfirmed") {})
        XCTAssertEqual(answers, [false])
        XCTAssertTrue(phone.start().keeper.computers.unconfirmed)
    }

    @MainActor
    func test_empty_only_resolves_an_unfinished_pairing() async throws {
        for paired in [false, true] {
            let process = Phone().start()
            let keeper = process.keeper
            let row = try keeper.add(origin: g).row
            if paired { try keeper.paired(row.id) }
            let actions = PoolActions(keeper: keeper, stores: process)
            var answers: [Bool] = []
            _ = try actions.unpair(row.id, replace: false) { answers.append($0) }
            XCTAssertTrue(actions.complete("1 empty") {})
            XCTAssertEqual(answers, [!paired])
            XCTAssertEqual(keeper.computers.unconfirmed, paired)
        }
    }
}
