package app.hapi.companion

import androidx.datastore.core.DataStore
import androidx.datastore.core.DataStoreFactory
import androidx.datastore.core.InterProcessCoordinator
import androidx.datastore.core.ReadScope
import androidx.datastore.core.Storage
import androidx.datastore.core.StorageConnection
import androidx.datastore.core.WriteScope
import androidx.datastore.core.createSingleProcessCoordinator
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.PreferencesSerializer
import androidx.datastore.preferences.core.emptyPreferences
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okio.buffer
import okio.sink
import okio.source

/**
 * JVM test helper for Preferences DataStore backed by a real file on disk.
 *
 * AndroidX DataStore's default `FileStorage` relies on `File.renameTo`, which fails
 * on Windows NTFS whenever the destination file already exists (every second write).
 * This `Storage<Preferences>` uses the real `PreferencesSerializer` and atomic
 * `Files.move(..., REPLACE_EXISTING)` so multi-write and cold-start reload tests
 * behave identically across Linux, macOS, and Windows.
 */
internal fun testPreferencesDataStore(
    scope: CoroutineScope,
    file: File,
): DataStore<Preferences> = DataStoreFactory.create(
    storage = WindowsSafePreferencesStorage(file),
    scope = scope,
)

private class WindowsSafePreferencesStorage(
    private val file: File,
) : Storage<Preferences> {
    override fun createConnection(): StorageConnection<Preferences> =
        WindowsSafePreferencesConnection(file)
}

private class WindowsSafePreferencesConnection(
    private val file: File,
) : StorageConnection<Preferences> {
    private val transactionMutex = Mutex()
    override val coordinator: InterProcessCoordinator =
        createSingleProcessCoordinator(file.canonicalPath)

    override suspend fun <R> readScope(block: suspend ReadScope<Preferences>.(locked: Boolean) -> R): R {
        val locked = transactionMutex.tryLock()
        try {
            return object : ReadScope<Preferences> {
                override suspend fun readData(): Preferences = readFile()
                override fun close() {}
            }.block(locked)
        } finally {
            if (locked) transactionMutex.unlock()
        }
    }

    override suspend fun writeScope(block: suspend WriteScope<Preferences>.() -> Unit) {
        transactionMutex.withLock {
            object : WriteScope<Preferences> {
                override suspend fun readData(): Preferences = readFile()
                override suspend fun writeData(value: Preferences) {
                    file.parentFile?.mkdirs()
                    val tmp = File(file.parentFile, "${file.name}.tmp")
                    tmp.sink().buffer().use { sink ->
                        PreferencesSerializer.writeTo(value, sink)
                    }
                    Files.move(
                        tmp.toPath(),
                        file.toPath(),
                        StandardCopyOption.REPLACE_EXISTING,
                    )
                }
                override fun close() {}
            }.block()
        }
    }

    override fun close() {}

    private suspend fun readFile(): Preferences {
        if (!file.exists()) return emptyPreferences()
        return file.source().buffer().use { source ->
            PreferencesSerializer.readFrom(source)
        }
    }
}
