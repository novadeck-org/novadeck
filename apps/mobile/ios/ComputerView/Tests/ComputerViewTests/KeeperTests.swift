import XCTest

@testable import ComputerView

private let g = "https://gggggggggggggggggggggggggg.novadeck.link"
private let h = "https://hhhhhhhhhhhhhhhhhhhhhhhhhh.novadeck.link"

final class KeeperTests: XCTestCase {
    private let phone = Phone()

    /// A computer paired in one process: its view opened, and its page kept a key.
    private func paired(_ origin: String, key: String) throws -> Row {
        let process = phone.start()
        let row = try process.keeper.add(origin: origin).row
        process.open(row, writing: key)
        try process.keeper.paired(row.id)
        return try XCTUnwrap(process.keeper.computers.row(row.id))
    }

    private func since(_ mark: Int) -> [String] {
        Array(phone.log.dropFirst(mark))
    }

    // The first start, and the install marker.

    func test_the_first_start_writes_the_marker_then_its_id_into_the_list() {
        let process = phone.start()
        XCTAssertEqual(phone.log, ["marker id1", "save"])
        XCTAssertEqual(process.keeper.computers.deviceId, "id1")
        XCTAssertEqual(phone.marker, .value("id1"))
        XCTAssertNil(process.keeper.blocked)
    }

    func test_a_start_interrupted_between_the_marker_and_the_list_finishes_as_a_first_start() {
        phone.marker = .value("written")
        XCTAssertEqual(phone.process().keeper.start(), .first)
        XCTAssertEqual(phone.list?.deviceId, "written")
    }

    func test_a_row_whose_store_the_registry_doesnt_record_or_a_deletion_waits_on_never_opens() throws {
        let row = try paired(g, key: "key of G")
        let store = try XCTUnwrap(row.storeId)
        let list = try XCTUnwrap(phone.list)
        phone.list = list.with { $0.stores = [] }
        XCTAssertFalse(phone.start().keeper.mayOpen(row))
        phone.list = list.with { $0.deletions = [store] }
        XCTAssertFalse(phone.start().keeper.mayOpen(row))
        phone.list = list
        XCTAssertTrue(phone.start().keeper.mayOpen(row))
    }

    func test_a_matching_marker_changes_nothing() throws {
        let row = try paired(g, key: "key of G")
        let mark = phone.log.count
        let process = phone.process()
        XCTAssertEqual(process.keeper.start(), .match)
        process.settle()
        XCTAssertEqual(process.keeper.listed(), [row])
        XCTAssertTrue(process.keeper.mayOpen(row))
        XCTAssertEqual(since(mark), [])
        XCTAssertEqual(process.data(of: row.storeId), ["key of G"])
    }

    func test_a_list_with_no_marker_came_from_a_backup_and_every_store_it_names_is_retired_before_anything_opens() throws {
        let row = try paired(g, key: "key of G")
        phone.marker = .absent
        let process = phone.process()
        XCTAssertEqual(process.keeper.start(), .restore)
        let restored = try XCTUnwrap(process.keeper.listed().first)
        XCTAssertEqual(process.keeper.listed().count, 1)
        XCTAssertEqual(restored.name, row.name)
        XCTAssertTrue(restored.pairAgain)
        XCTAssertNil(restored.storeId)
        XCTAssertEqual(restored.state, "pairAgain")
        XCTAssertFalse(process.keeper.mayOpen(restored))
        XCTAssertNotEqual(process.keeper.computers.deviceId, "id1")
        // The store's bytes came with the backup here, as M2a's restore brought them. They go.
        XCTAssertEqual(process.data(of: row.storeId), ["key of G"])
        process.settle()
        XCTAssertFalse(process.names.contains(try XCTUnwrap(row.storeId)))
        XCTAssertEqual(process.keeper.computers.deletions, [])
        XCTAssertEqual(process.keeper.computers.stores, [])
    }

    func test_a_marker_that_differs_is_a_restore_too_and_the_list_adopts_this_phones() throws {
        _ = try paired(g, key: "key of G")
        phone.marker = .value("another phone")
        let process = phone.process()
        XCTAssertEqual(process.keeper.start(), .restore)
        XCTAssertEqual(process.keeper.computers.deviceId, "another phone")
        XCTAssertEqual(phone.process().keeper.start(), .match)
    }

    func test_a_restored_computer_pairs_again_in_a_fresh_store_and_is_never_retired_a_second_time() throws {
        let before = try paired(g, key: "key of G")
        phone.marker = .absent
        let restored = phone.start()
        let again = try restored.keeper.add(origin: g)
        XCTAssertFalse(again.already)
        XCTAssertEqual(again.row.id, before.id)
        XCTAssertNotEqual(again.row.storeId, before.storeId)
        XCTAssertEqual(again.row.state, "notFinished")
        XCTAssertEqual(restored.data(of: again.row.storeId), [])
        restored.open(again.row, writing: "a fresh key")
        try restored.keeper.paired(again.row.id)
        let next = phone.process()
        XCTAssertEqual(next.keeper.start(), .match)
        next.settle()
        XCTAssertEqual(next.keeper.listed().map(\.storeId), [again.row.storeId])
        XCTAssertEqual(next.keeper.listed().map(\.state), ["paired"])
        XCTAssertEqual(next.data(of: again.row.storeId), ["a fresh key"])
    }

    func test_a_restored_store_that_cant_be_deleted_yet_still_never_opens() throws {
        let row = try paired(g, key: "key of G")
        phone.marker = .absent
        let process = phone.process()
        XCTAssertEqual(process.keeper.start(), .restore)
        // WebKit refuses the delete, as it does for a store in use.
        process.open(row)
        process.settle()
        XCTAssertEqual(process.data(of: row.storeId), ["key of G"])
        XCTAssertEqual(process.keeper.computers.deletions, [row.storeId])
        XCTAssertFalse(process.keeper.mayOpen(try XCTUnwrap(process.keeper.listed().first)))
        let again = try process.keeper.add(origin: g)
        XCTAssertNotEqual(again.row.storeId, row.storeId)
        // The next start deletes it.
        let next = phone.start()
        XCTAssertFalse(next.names.contains(try XCTUnwrap(row.storeId)))
        XCTAssertEqual(next.keeper.computers.deletions, [])
    }

    func test_a_computer_that_was_being_removed_doesnt_come_back_with_a_backup() throws {
        let row = try paired(g, key: "key of G")
        let process = phone.start()
        process.open(row)
        try process.keeper.remove(row.id)
        process.settle()
        phone.marker = .absent
        let restored = phone.start()
        XCTAssertNil(restored.keeper.computers.pool)
        XCTAssertFalse(restored.names.contains(try XCTUnwrap(row.storeId)))
    }

    func test_a_marker_that_cant_be_read_blocks_everything_and_deletes_nothing() throws {
        let row = try paired(g, key: "key of G")
        phone.marker = .unreadable
        let mark = phone.log.count
        let process = phone.process()
        XCTAssertEqual(process.keeper.start(), .unreadable)
        process.settle()
        XCTAssertEqual(process.keeper.blocked, .locked)
        XCTAssertEqual(since(mark), [])
        XCTAssertFalse(process.keeper.mayOpen(row))
        XCTAssertThrowsError(try process.keeper.add(origin: h))
        XCTAssertEqual(process.data(of: row.storeId), ["key of G"])
    }

    func test_a_list_that_cant_be_read_blocks_everything_too_and_writes_no_marker() {
        phone.list = Computers(deviceId: "id0")
        phone.listReadable = false
        let process = phone.process()
        XCTAssertEqual(process.keeper.start(), .unreadable)
        XCTAssertEqual(process.keeper.blocked, .locked)
        XCTAssertEqual(phone.log, [])
        XCTAssertEqual(phone.marker, .absent)
    }

    func test_once_the_phone_is_unlocked_the_same_process_starts_for_real() throws {
        let row = try paired(g, key: "key of G")
        let marker = phone.marker
        phone.marker = .unreadable
        let process = phone.process()
        XCTAssertEqual(process.keeper.start(), .unreadable)
        phone.marker = marker
        XCTAssertEqual(process.keeper.start(), .match)
        XCTAssertNil(process.keeper.blocked)
        XCTAssertTrue(process.keeper.mayOpen(row))
        XCTAssertEqual(process.data(of: row.storeId), ["key of G"])
    }

    func test_a_second_start_in_one_process_does_nothing() {
        let process = phone.start()
        let mark = phone.log.count
        XCTAssertEqual(process.keeper.start(), .first)
        XCTAssertEqual(since(mark), [])
    }

    func test_nothing_opens_before_the_start() throws {
        let row = try paired(g, key: "key of G")
        let process = phone.process()
        XCTAssertFalse(process.keeper.mayOpen(row))
        XCTAssertThrowsError(try process.keeper.add(origin: h))
    }

    // Adding.

    func test_a_new_stores_id_is_saved_to_the_registry_then_its_row_before_anything_loads() throws {
        let process = phone.start()
        let mark = phone.log.count
        let added = try process.keeper.add(origin: g)
        XCTAssertEqual(added, Added(row: Row(id: "id3", name: "Novadeck", origin: g, storeId: "id2", permanent: false, added: 3_000), already: false))
        XCTAssertEqual(since(mark), ["save", "save"])
        // The registry alone, one save behind; then the row.
        XCTAssertEqual(phone.before?.stores, ["id2"])
        XCTAssertNil(phone.before?.pool)
        XCTAssertEqual(phone.list?.stores, ["id2"])
        XCTAssertEqual(phone.list?.pool, added.row)
        // Nothing was made yet: the store appears when its view opens.
        XCTAssertEqual(process.names, [])
    }

    func test_a_store_whose_rows_save_was_lost_is_still_the_apps_and_the_next_start_deletes_it() throws {
        let process = phone.start()
        let row = try process.keeper.add(origin: g).row
        process.open(row, writing: "key of G")
        // The list's file is damaged, and the copy from one save before is the list.
        phone.list = phone.before
        let mark = phone.log.count
        let next = phone.start()
        XCTAssertEqual(next.keeper.listed(), [])
        XCTAssertEqual(next.names, [])
        XCTAssertEqual(since(mark), ["save", "delete id2", "save"])
        XCTAssertEqual(phone.list?.stores, [])
        XCTAssertEqual(phone.list?.deletions, [])
    }

    func test_a_kill_between_the_registrys_save_and_the_rows_leaves_an_id_with_no_store_which_is_cleared() throws {
        let process = phone.start()
        _ = try process.keeper.add(origin: g)
        phone.list = phone.before
        let next = phone.start()
        XCTAssertEqual(phone.list?.stores, [])
        XCTAssertEqual(next.keeper.listed(), [])
        // The link is as good as new: the computer is added again, in a new store.
        XCTAssertEqual(try next.keeper.add(origin: g).row.storeId, "id4")
    }

    func test_a_restored_computers_new_store_is_in_the_registry_one_save_before_its_row_too() throws {
        _ = try paired(g, key: "key of G")
        phone.marker = .absent
        let next = phone.start()
        let again = try next.keeper.add(origin: g).row
        XCTAssertEqual(phone.before?.stores.contains(try XCTUnwrap(again.storeId)), true)
        XCTAssertNil(phone.before?.pool?.storeId)
        XCTAssertEqual(phone.list?.pool?.storeId, again.storeId)
    }

    func test_one_origin_has_one_row_a_link_for_a_computer_not_finished_reuses_its_row_and_store() throws {
        let process = phone.start()
        let first = try process.keeper.add(origin: g)
        let second = try process.keeper.add(origin: g)
        XCTAssertEqual(first, second)
        XCTAssertEqual(process.keeper.listed().count, 1)
        XCTAssertEqual(process.keeper.computers.stores.count, 1)
    }

    func test_a_link_for_a_computer_listed_and_paired_adds_nothing() throws {
        let row = try paired(g, key: "key of G")
        let process = phone.start()
        let mark = phone.log.count
        XCTAssertEqual(try process.keeper.add(origin: g), Added(row: row, already: true))
        XCTAssertEqual(since(mark), [])
    }

    func test_a_new_pool_requires_unpairing_the_current_pool_first() throws {
        let process = phone.start()
        let row = try process.keeper.add(origin: g).row
        XCTAssertThrowsError(try process.keeper.add(origin: h))
        XCTAssertThrowsError(try process.keeper.beginUnpair("stale"))
        XCTAssertEqual(process.keeper.current, row)
    }

    func test_a_store_a_computer_never_opened_is_kept_for_it() throws {
        let first = phone.start()
        let row = try first.keeper.add(origin: g).row
        // Killed before its view opened: WebKit lists nothing, and the row keeps its store's id.
        let next = phone.start()
        XCTAssertEqual(next.keeper.listed(), [row])
        XCTAssertEqual(next.keeper.computers.stores, [row.storeId])
        XCTAssertTrue(next.keeper.mayOpen(row))
    }

    // Remove.

    func test_remove_is_recorded_before_the_delete_is_tried() throws {
        let row = try paired(g, key: "key of G")
        let store = try XCTUnwrap(row.storeId)
        let process = phone.start()
        let mark = phone.log.count
        try process.keeper.remove(row.id)
        XCTAssertEqual(phone.list?.row(row.id)?.disabled, true)
        XCTAssertEqual(phone.list?.deletions, [store])
        process.settle()
        XCTAssertEqual(since(mark), ["save", "delete \(store)", "save"])
        XCTAssertFalse(process.keeper.awaits(row.id))
        XCTAssertNil(process.keeper.computers.pool)
        XCTAssertEqual(process.keeper.computers.deletions, [])
        XCTAssertEqual(process.keeper.computers.stores, [])
        XCTAssertFalse(process.names.contains(store))
    }

    func test_a_store_this_process_opened_goes_at_the_next_start_and_its_row_cant_open_meanwhile() throws {
        let row = try paired(g, key: "key of G")
        let store = try XCTUnwrap(row.storeId)
        let process = phone.start()
        process.open(row)
        let mark = phone.log.count
        try process.keeper.remove(row.id)
        process.settle()
        // WebKit isn't even asked: it refuses, or deletes late, a store this process used.
        XCTAssertEqual(since(mark), ["save"])
        XCTAssertTrue(process.keeper.awaits(row.id))
        XCTAssertEqual(process.keeper.listed(), [])
        let held = try XCTUnwrap(process.keeper.computers.row(row.id))
        XCTAssertTrue(held.disabled)
        XCTAssertFalse(process.keeper.mayOpen(held))
        XCTAssertEqual(process.keeper.stores().filter(\.removing).map(\.id), [store])
        let next = phone.start()
        XCTAssertFalse(next.names.contains(store))
        XCTAssertNil(next.keeper.computers.pool)
        XCTAssertEqual(next.keeper.computers.deletions, [])
        XCTAssertEqual(next.keeper.stores().map(\.id), [])
    }

    func test_a_store_whose_folder_isnt_written_yet_is_not_taken_for_gone_by_the_process_that_opened_it() throws {
        let process = phone.start()
        let row = try process.keeper.add(origin: g).row
        // The view opened, and WebKit hasn't made the folder yet.
        process.keeper.opening(try XCTUnwrap(row.storeId))
        try process.keeper.remove(row.id)
        process.settle()
        XCTAssertTrue(process.keeper.awaits(row.id))
        XCTAssertEqual(process.keeper.computers.stores, [row.storeId])
        // It wrote the folder after all. The next start finds it in the records, and deletes it.
        process.open(row, writing: "a key made late")
        let next = phone.start()
        XCTAssertEqual(next.names, [])
        XCTAssertEqual(next.keeper.computers, Computers(deviceId: "id1"))
    }

    func test_a_kill_after_the_record_and_before_the_delete_leaves_a_row_that_cant_open_and_the_next_start_deletes() throws {
        let row = try paired(g, key: "key of G")
        let store = try XCTUnwrap(row.storeId)
        // The record alone, as a kill right after it leaves things.
        phone.list = phone.list?.withRow(row.id) { $0.disabled = true }.with { $0.deletions = [store] }
        let process = phone.process()
        process.keeper.start()
        XCTAssertFalse(process.keeper.mayOpen(try XCTUnwrap(process.keeper.computers.row(row.id))))
        process.settle()
        XCTAssertFalse(process.names.contains(store))
        XCTAssertNil(process.keeper.computers.pool)
    }

    func test_a_crash_during_sign_out_preserves_the_warning_and_retires_the_store() throws {
        let old = try paired(g, key: "key of G")
        let keeper = phone.start().keeper
        XCTAssertEqual(try keeper.beginUnpair(old.id), old)
        XCTAssertFalse(keeper.mayOpen(old))
        let next = phone.start().keeper
        XCTAssertNil(next.current)
        XCTAssertTrue(next.computers.unconfirmed)
        XCTAssertThrowsError(try next.add(origin: h))
        try next.acknowledge()
        let replacement = try next.add(origin: h).row
        XCTAssertFalse(next.computers.unconfirmed)
        XCTAssertNotEqual(old.storeId, replacement.storeId)
        try next.remove(old.id)
        XCTAssertEqual(next.current, replacement)
    }

    func test_only_stores_in_the_apps_own_registry_are_ever_deleted() throws {
        let active = try paired(g, key: "key of G")
        // WebKit lists a store the registry never held: another library's, or nobody's.
        phone.folders["6F1C0C9E-0000-4000-8000-000000000001"] = ["someone else's"]
        // And the registry holds one that no row does.
        phone.folders["orphan"] = ["left behind"]
        phone.list = phone.list?.with { $0.stores += ["orphan"] }
        let next = phone.start()
        XCTAssertEqual(next.names, [try XCTUnwrap(active.storeId), "6F1C0C9E-0000-4000-8000-000000000001"])
        XCTAssertEqual(next.keeper.computers.stores, [active.storeId])
        XCTAssertFalse(phone.log.contains("delete 6F1C0C9E-0000-4000-8000-000000000001"))
    }

    func test_a_record_for_a_store_the_registry_doesnt_hold_asks_for_no_delete() throws {
        _ = phone.start()
        phone.folders["not ours"] = ["someone else's"]
        phone.list = phone.list?.with { $0.deletions = ["not ours"] }
        let next = phone.start()
        XCTAssertEqual(next.names, ["not ours"])
        XCTAssertFalse(phone.log.contains("delete not ours"))
    }

    // The loader's marks.

    func test_a_failed_pairing_discards_a_row_that_never_finished_with_its_store() throws {
        let process = phone.start()
        let row = try process.keeper.add(origin: g).row
        process.open(row, writing: "a pending key")
        XCTAssertTrue(try process.keeper.unpaired(row.id))
        process.settle()
        XCTAssertEqual(process.keeper.listed(), [])
        XCTAssertEqual(process.keeper.computers.deletions, [row.storeId])
        XCTAssertEqual(phone.start().names, [])
    }

    func test_empty_only_resolves_a_never_permanent_row() throws {
        let process = phone.start()
        let row = try process.keeper.add(origin: g).row
        XCTAssertTrue(row.resolved(by: "1 empty"))
        XCTAssertFalse(row.resolved(by: "1 unconfirmed"))
        try process.keeper.paired(row.id)
        let paired = try XCTUnwrap(process.keeper.current)
        XCTAssertFalse(paired.resolved(by: "1 empty"))
        XCTAssertTrue(paired.resolved(by: "1 told"))
    }

    func test_retiring_a_restored_row_saves_a_warning_even_without_a_store() throws {
        let row = try paired(g, key: "key of G")
        phone.marker = .absent
        let restored = phone.start()
        let prior = try restored.keeper.beginUnpair(row.id)
        XCTAssertNil(prior.storeId)
        XCTAssertFalse(prior.resolved(by: "1 empty"))
        XCTAssertTrue(phone.start().keeper.computers.unconfirmed)
    }

    func test_a_paired_row_ignores_a_failed_pairing() throws {
        let row = try paired(g, key: "key of G")
        let process = phone.start()
        XCTAssertFalse(try process.keeper.unpaired(row.id))
        XCTAssertEqual(process.keeper.listed(), [row])
    }

    func test_a_restored_row_keeps_its_place_when_its_new_pairing_fails_and_loses_that_attempts_store() throws {
        let row = try paired(g, key: "key of G")
        phone.marker = .absent
        let process = phone.start()
        let attempt = try process.keeper.add(origin: g).row
        XCTAssertTrue(try process.keeper.unpaired(row.id))
        let after = try XCTUnwrap(process.keeper.listed().first)
        XCTAssertTrue(after.pairAgain)
        XCTAssertNil(after.storeId)
        XCTAssertEqual(after.state, "pairAgain")
        XCTAssertEqual(process.keeper.computers.deletions, [attempt.storeId])
    }

    func test_either_mark_makes_a_row_permanent_once() throws {
        let process = phone.start()
        let row = try process.keeper.add(origin: g).row
        try process.keeper.paired(row.id)
        XCTAssertEqual(process.keeper.listed().map(\.permanent), [true])
        let mark = phone.log.count
        try process.keeper.paired(row.id)
        XCTAssertEqual(since(mark), [])
    }

    // Permission answers.

    func test_an_answer_is_remembered_per_computer_for_what_was_asked() throws {
        let process = phone.start()
        let one = try process.keeper.add(origin: g).row
        XCTAssertEqual(decide(one, camera: true, mic: false), .ask)
        try process.keeper.remember(one.id, camera: true, mic: false, allow: true)
        let answered = try XCTUnwrap(process.keeper.computers.row(one.id))
        XCTAssertEqual(decide(answered, camera: true, mic: false), .grant)
        XCTAssertEqual(decide(answered, camera: false, mic: true), .ask)
        XCTAssertEqual(decide(answered, camera: true, mic: true), .ask)
        try process.keeper.remember(one.id, camera: false, mic: true, allow: false)
        let refused = try XCTUnwrap(process.keeper.computers.row(one.id))
        XCTAssertEqual(decide(refused, camera: false, mic: true), .deny)
        XCTAssertEqual(decide(refused, camera: true, mic: true), .deny)
        XCTAssertEqual(decide(refused, camera: true, mic: false), .grant)
        try process.keeper.remove(one.id)
        let two = try process.keeper.add(origin: h).row
        XCTAssertEqual(decide(two, camera: true, mic: false), .ask)
    }

    func test_a_request_for_neither_the_camera_nor_the_microphone_is_denied() throws {
        let process = phone.start()
        XCTAssertEqual(decide(try process.keeper.add(origin: g).row, camera: false, mic: false), .deny)
    }

    func test_the_answers_survive_a_restart() throws {
        let row = try paired(g, key: "key of G")
        let process = phone.start()
        try process.keeper.remember(row.id, camera: true, mic: true, allow: true)
        XCTAssertEqual(decide(try XCTUnwrap(phone.start().keeper.listed().first), camera: true, mic: true), .grant)
    }
}

final class RowStateTests: XCTestCase {
    private let row = Row(id: "a", name: "Studio", origin: g, storeId: "store", permanent: true)

    func test_the_shell_is_told_a_row_is_paired_not_finished_or_to_pair_again() {
        XCTAssertEqual(row.state, "paired")
        XCTAssertEqual(row.with { $0.permanent = false }.state, "notFinished")
        // Restored from a backup: no store, so nothing to open until a fresh link comes.
        XCTAssertEqual(row.with { $0.storeId = nil; $0.pairAgain = true }.state, "pairAgain")
        // With that link taken, it opens again and its pairing isn't finished yet.
        XCTAssertEqual(row.with { $0.pairAgain = true }.state, "notFinished")
    }
}
