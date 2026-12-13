package dev.novadeck.app.computerview

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class FilesTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val list = Computers(
        deviceId = "this phone",
        pool = Row("a", "Studio", "https://abcdefghijklmnopqrstuvwxyz.novadeck.link", "nd-computer-1",
            permanent = true, camera = Answer.Granted, mic = Answer.Denied, added = 1_765_000_000_000),
        deletions = listOf("nd-computer-0"),
        stores = listOf(StoreMeta("nd-computer-0", true), StoreMeta("nd-computer-1", true), StoreMeta("nd-computer-2", false)),
        spare = "nd-computer-2",
    )

    @Test
    fun `the list comes back from its file as it was saved`() {
        val file = ListOnDisk(folder.root)
        assertEquals(Computers(), file.load())
        file.save(list)
        assertEquals(list, ListOnDisk(folder.root).load())
        assertEquals(list, Computers.fromJson(list.toJson()))
    }

    @Test
    fun aLegacyRegistryAndItsBackupStartAtPair() {
        val old = """{"deviceId":"old","rows":[{"id":"a"}],"stores":[],"deletions":[]}"""
        File(folder.root, "computers.json").writeText(old)
        File(folder.root, "computers.json.bak").writeText(old)
        val file = ListOnDisk(folder.root)
        assertEquals(Computers(), file.load())
        file.save(list)
        assertEquals(list, file.load())
    }

    @Test
    fun `a save leaves the list and the one before it, each written whole`() {
        val file = ListOnDisk(folder.root)
        file.save(list)
        assertEquals(listOf("computers.json"), folder.root.list()!!.toList())
        file.save(list.copy(spare = null))
        assertEquals(listOf("computers.json", "computers.json.bak"), folder.root.list()!!.sorted())
        assertEquals(null, file.load().spare)
        assertEquals(list, Computers.fromJson(File(folder.root, "computers.json.bak").readText()))
    }

    @Test
    fun `a file that isn't a list gives way to the list from one save before, and says so`() {
        val said = mutableListOf<ListTrouble>()
        val file = ListOnDisk(folder.root, said::add)
        file.save(list)
        file.save(list.copy(spare = null))
        for (text in listOf("", "not json", "{\"rows\": 5}")) {
            File(folder.root, "computers.json").writeText(text)
            assertEquals(text, list, ListOnDisk(folder.root, said::add).load())
        }
        assertEquals(List(3) { ListTrouble.UsedTheOneBefore }, said)
        // A missing file with a copy beside it is the same case, not a first start.
        File(folder.root, "computers.json").delete()
        assertEquals(list, file.load())
    }

    @Test
    fun `a file that isn't a list never takes the place of the copy that is`() {
        val file = ListOnDisk(folder.root)
        file.save(list)
        file.save(list.copy(spare = null))
        File(folder.root, "computers.json").writeText("not json")
        val loaded = file.load()
        file.save(loaded.copy(deviceId = "again"))
        assertEquals("again", file.load().deviceId)
        assertEquals(list, Computers.fromJson(File(folder.root, "computers.json.bak").readText()))
    }

    @Test
    fun `a good list says nothing`() {
        val said = mutableListOf<ListTrouble>()
        val file = ListOnDisk(folder.root, said::add)
        file.load()
        file.save(list)
        file.save(list.copy(spare = null))
        file.load()
        assertEquals(emptyList<ListTrouble>(), said)
    }

    @Test
    fun `the list holds no key and no pairing link, only what it names`() {
        val names = Regex("\"([a-zA-Z]+)\":").findAll(list.toJson()).map { it.groupValues[1] }.toSet()
        assertEquals(
            setOf("deviceId", "pool", "unconfirmed", "id", "name", "origin", "storeId", "permanent", "disabled", "pairAgain",
                "camera", "mic", "added", "deletions", "stores", "confirmed", "spare"),
            names,
        )
    }

    @Test
    fun `with no good copy either, a file that isn't a list loads as no list, and says so`() {
        val said = mutableListOf<ListTrouble>()
        for (text in listOf("", "not json", "[]", "{}", "{\"rows\": 5}", "{\"rows\": [{\"id\": \"a\"}]}")) {
            File(folder.root, "computers.json").writeText(text)
            assertEquals(text, Computers(), ListOnDisk(folder.root, said::add).load())
            File(folder.root, "computers.json.bak").writeText(text)
            assertEquals(text, Computers(), ListOnDisk(folder.root, said::add).load())
        }
        assertEquals(List(12) { ListTrouble.StartedOver }, said)
    }

    @Test
    fun `the marker is absent until written, then its id`() {
        val marker = MarkerOnDisk(folder.root)
        assertEquals(MarkerRead.Absent, marker.read())
        marker.write("this phone")
        assertEquals(MarkerRead.Value("this phone"), MarkerOnDisk(folder.root).read())
        assertFalse(File(folder.root, "install-marker.tmp").exists())
    }

    @Test
    fun `a marker whose folder can't be read is unreadable, not absent`() {
        assertEquals(MarkerRead.Unreadable, MarkerOnDisk(File(folder.root, "missing")).read())
    }
}
