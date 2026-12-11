package dev.novadeck.app.computerview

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

/** The list in a file of the app's own folder. A save is a temp file, synced, then renamed over it. */
class ListOnDisk(private val folder: File) : ListFile {
    private val file get() = File(folder, "computers.json")

    override fun load(): Computers {
        if (!file.exists()) return Computers()
        val text = file.readText()
        return try {
            Computers.fromJson(text)
        } catch (_: RuntimeException) {
            // Read, and not a list: there is no knowing which store was whose. It loads as no
            // list, so every store of the app's is nobody's and goes, and each computer is
            // added again. The other choices are an app that never starts or one that guesses.
            Computers()
        }
    }

    override fun save(computers: Computers) {
        val temp = File(folder, "computers.json.tmp")
        FileOutputStream(temp).use {
            it.write(computers.toJson().toByteArray())
            it.fd.sync()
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
        FileOutputStream(temp).use {
            it.write(id.toByteArray())
            it.fd.sync()
        }
        if (!temp.renameTo(file)) throw IOException("The marker couldn't be saved")
        syncFolder(folder)
    }
}
