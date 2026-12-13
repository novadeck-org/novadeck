import XCTest

@testable import ComputerView

final class FilesTests: XCTestCase {
    private var folder: URL!

    override func setUpWithError() throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("computerview-\(UUID().uuidString)")
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: folder)
    }

    private let computers = Computers(
        deviceId: "device",
        pool: Row(id: "a", name: "Novadeck", origin: "https://gggggggggggggggggggggggggg.novadeck.link", storeId: "store-a", permanent: true, added: 1_700_000_000_000)
            .with { $0.camera = .granted },
        deletions: ["store-c"],
        stores: ["store-a", "store-c"])

    func test_no_file_is_an_empty_list() throws {
        XCTAssertEqual(try ListOnDisk(folder: folder).load(), Computers())
    }

    func test_the_list_comes_back_from_its_file_as_it_was_saved() throws {
        try ListOnDisk(folder: folder).save(computers)
        XCTAssertEqual(try ListOnDisk(folder: folder).load(), computers)
    }

    func test_a_legacy_registry_and_its_backup_start_at_pair() throws {
        let old = #"{"deviceId":"old","rows":[{"id":"a"}],"stores":[],"deletions":[]}"#
        try write(old, to: "computers.json")
        try write(old, to: "computers.json.bak")
        let list = ListOnDisk(folder: folder)
        XCTAssertEqual(try list.load(), Computers())
        try list.save(computers)
        XCTAssertEqual(try list.load(), computers)
    }

    func test_legacy_stores_and_deletions_are_only_carried_forward_for_cleanup() throws {
        let a = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"
        let b = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb"
        let c = "cccccccc-cccc-4ccc-cccc-cccccccccccc"
        try write(#"{"rows":[{"id":"old"}],"stores":["\#(a.uppercased())",null,"other"],"deletions":["\#(b)"]}"#, to: "computers.json")
        try write(#"{"rows":[],"stores":["\#(c)","\#(a)"]}"#, to: "computers.json.bak")
        let list = ListOnDisk(folder: folder)
        let cleanup = try list.load()
        XCTAssertEqual(cleanup, Computers(deletions: [a, b, c], stores: [a, b, c]))
        try list.save(cleanup)
        XCTAssertEqual(try list.load(), cleanup)
    }

    func test_a_save_leaves_the_list_written_whole_and_the_one_before_beside_it() throws {
        let list = ListOnDisk(folder: folder)
        try list.save(computers)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path), ["computers.json"])
        try list.save(Computers(deviceId: "device"))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted(), ["computers.json", "computers.json.bak"])
        XCTAssertEqual(try list.load(), Computers(deviceId: "device"))
        let kept = try JSONDecoder().decode(Computers.self, from: Data(contentsOf: folder.appendingPathComponent("computers.json.bak")))
        XCTAssertEqual(kept, computers)
    }

    func test_the_list_holds_no_key_and_no_pairing_link_only_what_it_names() throws {
        try ListOnDisk(folder: folder).save(computers)
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: folder.appendingPathComponent("computers.json")))
        let list = try XCTUnwrap(json as? [String: Any])
        XCTAssertEqual(list.keys.sorted(), ["deletions", "deviceId", "pool", "stores", "unconfirmed"])
        let pool = try XCTUnwrap(list["pool"] as? [String: Any])
        XCTAssertEqual(
            Set(pool.keys),
            ["id", "name", "origin", "storeId", "permanent", "disabled", "pairAgain", "camera", "mic", "added"])
    }

    private func write(_ text: String, to name: String) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data(text.utf8).write(to: folder.appendingPathComponent(name))
    }

    private func loaded() throws -> (Computers, [ListTrouble]) {
        var said: [ListTrouble] = []
        let list = try ListOnDisk(folder: folder) { said.append($0) }.load()
        return (list, said)
    }

    func test_a_file_that_isnt_a_list_gives_way_to_the_list_as_it_stood_one_save_before() throws {
        let list = ListOnDisk(folder: folder)
        try list.save(computers)
        try list.save(Computers(deviceId: "device"))
        for damaged in ["{", "", "[]", #"{"deviceId":"device"}"#, #"{"rows":[],"deletions":[]}"#, #"{"rows":{},"deletions":[],"stores":[]}"#] {
            try write(damaged, to: "computers.json")
            let (found, said) = try loaded()
            XCTAssertEqual(found, computers, damaged)
            XCTAssertEqual(said, [.usedTheOneBefore], damaged)
        }
    }

    private struct Marked: Marker {
        func read() -> MarkerRead { .value("device") }
        func write(_ id: String) throws {}
    }

    private func keeper(_ said: @escaping (ListTrouble) -> Void = { _ in }) -> Keeper {
        var ids = 0
        return Keeper(
            file: ListOnDisk(folder: folder, trouble: said), marker: Marked(),
            newId: {
                ids += 1
                return "id\(ids)"
            }, now: { 0 })
    }

    // The real file under the real keeper: the save a damaged file loses is the row's, and the
    // copy still says whose the store is.
    func test_a_store_added_just_before_the_file_was_damaged_is_still_in_the_registry_and_is_deleted() throws {
        try ListOnDisk(folder: folder).save(Computers(deviceId: "device"))
        let first = keeper()
        first.start()
        let store = try XCTUnwrap(try first.add(origin: "https://gggggggggggggggggggggggggg.novadeck.link").row.storeId)
        try Data("not a list".utf8).write(to: folder.appendingPathComponent("computers.json"))

        var said: [ListTrouble] = []
        let next = keeper { said.append($0) }
        XCTAssertEqual(next.start(), .match)
        XCTAssertEqual(said, [.usedTheOneBefore])
        XCTAssertEqual(next.listed(), [])
        XCTAssertEqual(next.computers.stores, [store])
        // WebKit lists the store, which a view made: the keeper names it to delete.
        XCTAssertEqual(try next.settle(listed: [store]), [store])
        XCTAssertEqual(try next.settle(listed: []), [])
        XCTAssertEqual(try ListOnDisk(folder: folder).load().stores, [])
    }

    func test_a_damaged_file_never_takes_the_place_of_the_copy_that_is_a_list() throws {
        let list = ListOnDisk(folder: folder)
        try list.save(computers)
        try list.save(Computers(deviceId: "device"))
        try write("{", to: "computers.json")
        try list.save(Computers(deviceId: "later"))
        try write("{", to: "computers.json")
        XCTAssertEqual(try loaded().0, computers)
    }

    func test_with_the_file_and_its_copy_both_damaged_the_app_starts_with_no_computers_and_says_so() throws {
        try write("{", to: "computers.json")
        try write("nothing", to: "computers.json.bak")
        let (found, said) = try loaded()
        XCTAssertEqual(found, Computers())
        XCTAssertEqual(said, [.startedOver])
        try write("{", to: "computers.json")
        try FileManager.default.removeItem(at: folder.appendingPathComponent("computers.json.bak"))
        XCTAssertEqual(try loaded().1, [.startedOver])
    }

    func test_the_copy_alone_is_the_list() throws {
        try ListOnDisk(folder: folder).save(computers)
        try FileManager.default.moveItem(at: folder.appendingPathComponent("computers.json"), to: folder.appendingPathComponent("computers.json.bak"))
        let (found, said) = try loaded()
        XCTAssertEqual(found, computers)
        XCTAssertEqual(said, [.usedTheOneBefore])
    }

    func test_a_good_list_says_nothing() throws {
        try ListOnDisk(folder: folder).save(computers)
        XCTAssertEqual(try loaded().1, [])
        XCTAssertEqual(try ListOnDisk(folder: folder.appendingPathComponent("none")) { _ in XCTFail("no file is no trouble") }.load(), Computers())
    }

    func test_a_file_the_phone_cant_read_now_is_an_error_and_no_list_is_decided_without_it() throws {
        // A folder where the file should be: there, and no read of it succeeds.
        try FileManager.default.createDirectory(at: folder.appendingPathComponent("computers.json"), withIntermediateDirectories: true)
        var said: [ListTrouble] = []
        XCTAssertThrowsError(try ListOnDisk(folder: folder) { said.append($0) }.load())
        XCTAssertEqual(said, [])
    }
}
