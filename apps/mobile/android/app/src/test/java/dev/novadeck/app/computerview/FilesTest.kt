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
        rows = listOf(
            Row("a", "Studio", "https://abcdefghijklmnopqrstuvwxyz.novadeck.link", "nd-computer-1", permanent = true,
                camera = Answer.Granted, mic = Answer.Denied, added = 1_765_000_000_000),
            Row("b", "Laptop \"two\" \\ ü", "https://zyxwvutsrqponmlkjihgfedcba.novadeck.link", null, permanent = true,
                disabled = true, pairAgain = true),
        ),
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
    fun `a save leaves one file, written whole`() {
        val file = ListOnDisk(folder.root)
        file.save(list)
        file.save(list.copy(spare = null))
        assertEquals(listOf("computers.json"), folder.root.list()!!.toList())
        assertEquals(null, file.load().spare)
    }

    @Test
    fun `the list holds no key and no pairing link, only what it names`() {
        val names = Regex("\"([a-zA-Z]+)\":").findAll(list.toJson()).map { it.groupValues[1] }.toSet()
        assertEquals(
            setOf("deviceId", "rows", "id", "name", "origin", "storeId", "permanent", "disabled", "pairAgain",
                "camera", "mic", "added", "deletions", "stores", "confirmed", "spare"),
            names,
        )
    }

    @Test
    fun `a file that isn't a list loads as no list, and the app starts over from it`() {
        for (text in listOf("", "not json", "[]", "{\"rows\": 5}", "{\"rows\": [{\"id\": \"a\"}]}")) {
            File(folder.root, "computers.json").writeText(text)
            assertEquals(text, Computers(), ListOnDisk(folder.root).load())
        }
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
