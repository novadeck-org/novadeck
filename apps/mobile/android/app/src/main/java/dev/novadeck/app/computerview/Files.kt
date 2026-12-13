package dev.novadeck.app.computerview

import org.json.JSONException
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.channels.FileChannel
import java.nio.file.StandardOpenOption

/** Makes a rename last through a power cut, where the phone's file system lets a folder be synced. */
private fun syncFolder(folder: File) {
    try {
        FileChannel.open(folder.toPath(), StandardOpenOption.READ).use { it.force(true) }
    } catch (_: IOException) {
        // Not every file system syncs a folder. The file itself was synced before the rename.
    }
}

/** What went wrong with the list's file, for the one place that may say so. */
enum class ListTrouble {
    /** The file wasn't a list. The copy of the list as it stood one save before was, and is used. */
    UsedTheOneBefore,

    /** Neither was a list: the app starts with none. */
    StartedOver,
}

private fun write(to: File, bytes: ByteArray) {
    FileOutputStream(to).use {
        it.write(bytes)
        it.fd.sync()
    }
}

/**
 * The list in a file of the app's own folder. A save is a temp file, synced, then renamed over
 * it, so the file is always one whole list or another. The list as it stood before each save is
 * kept beside it (`computers.json.bak`), written the same way, for the day the file is read and
 * isn't a list all the same.
 */
class ListOnDisk(private val folder: File, private val trouble: (ListTrouble) -> Unit = {}) : ListFile {
    private val file get() = File(folder, "computers.json")
    private val before get() = File(folder, "computers.json.bak")

    /** A file's list, or null when it's missing or isn't one. A failed read throws. */
    private fun read(from: File): Computers? {
        if (!from.exists()) return null
        val text = from.readText()
        return try {
            Computers.fromJson(text)
        } catch (_: JSONException) {
            // Android's JSONException is checked. The JVM test library's is not.
            null
        } catch (_: RuntimeException) {
            null
        }
    }

    override fun load(): Computers {
        if (!file.exists() && !before.exists()) return Computers()
        read(file)?.let { return it }
        // One save behind: a store made since is nobody's and goes, and a computer removed
        // since is back. Far less than every computer pairing again.
        read(before)?.let {
            trouble(ListTrouble.UsedTheOneBefore)
            return it
        }
        // There is no knowing which store was whose. Every store of the app's is nobody's and
        // goes, and each computer is added again. The other choices are an app that never
        // starts or one that guesses.
        trouble(ListTrouble.StartedOver)
        return Computers()
    }

    override fun save(computers: Computers) {
        val temp = File(folder, "computers.json.tmp")
        write(temp, computers.toJson().toByteArray())
        // The list as it stands, kept before it's replaced. Only a good one: a file that isn't
        // a list never takes the place of the copy that is.
        if (read(file) != null) {
            val keep = File(folder, "computers.json.bak.tmp")
            write(keep, file.readBytes())
            if (!keep.renameTo(before)) throw IOException("The list's copy couldn't be kept")
        }
        if (!temp.renameTo(file)) throw IOException("The list couldn't be saved")
        syncFolder(folder)
    }
}

/**
 * The install marker in a file of the folder Android never backs up or transfers
 * (`getNoBackupFilesDir()`). A file that isn't there is definitely absent; any other failure
 * to read it is not, and changes nothing.
 */
class MarkerOnDisk(private val folder: File) : Marker {
    private val file get() = File(folder, "install-marker")

    override fun read(): MarkerRead =
        try {
            if (!folder.isDirectory) MarkerRead.Unreadable
            else if (!file.exists()) MarkerRead.Absent
            else file.readText().trim().let { if (it.isEmpty()) MarkerRead.Absent else MarkerRead.Value(it) }
        } catch (_: IOException) {
            MarkerRead.Unreadable
        } catch (_: SecurityException) {
            MarkerRead.Unreadable
        }

    override fun write(id: String) {
        val temp = File(folder, "install-marker.tmp")
        write(temp, id.toByteArray())
        if (!temp.renameTo(file)) throw IOException("The marker couldn't be saved")
        syncFolder(folder)
    }
}
