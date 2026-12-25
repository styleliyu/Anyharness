package app.hapi.companion.di

import app.hapi.companion.feature.chat.composer.DraftQuote
import app.hapi.companion.feature.chat.composer.SavedComposer
import app.hapi.companion.feature.chat.composer.SavedInput
import app.hapi.companion.testPreferencesDataStore
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.rules.TemporaryFolder

class DataStoreChatDraftsTest {
    @get:Rule val tmp = TemporaryFolder()

    @Test fun `a single composer snapshot keeps the plain draft quotes and selection in sync`() = runTest {
        val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val store = testPreferencesDataStore(scope, File(tmp.root, "drafts.preferences_pb"))
            val drafts = DataStoreChatDrafts(store, "https://drafts.example")
            val quote = DraftQuote("id", "keep")
            val saved = SavedComposer(SavedInput("original", quotes = listOf(quote), selectionStart = 1, selectionEnd = 4))
            drafts.saveComposer("s", saved)
            assertEquals("original", drafts.load("s"))
            assertEquals(saved, drafts.loadComposer("s"))

            val empty = SavedComposer(SavedInput(" ", quotes = listOf(quote), selectionStart = 1, selectionEnd = 1))
            drafts.saveComposer("s", empty)
            assertNull(drafts.load("s"))
            assertEquals(empty, drafts.loadComposer("s"))
            drafts.live("s").value = empty
            drafts.saveComposer("s", saved)
            assertNull(drafts.load("s"))
            assertEquals(empty, drafts.loadComposer("s"))
            drafts.saveState("s", "composer", "{")
            assertFailsWith<IllegalArgumentException> { drafts.loadComposer("s") }
            assertEquals("{", drafts.loadState("s", "composer"))
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test fun `share append and receipt persist together across holder recreation and later edits`() = runTest {
        val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val store = testPreferencesDataStore(scope, File(tmp.root, "drafts.preferences_pb"))
            val first = DataStoreChatDrafts(store, "https://a.example")
            assertEquals("original\nshared", first.appendSharedText("session", "request", "original", "shared"))
            val restored = DataStoreChatDrafts(store, "https://a.example")
            assertEquals("original\nshared", restored.load("session"))
            restored.save("session", "edited")
            assertEquals("edited", restored.appendSharedText("session", "request", "edited", "shared"))
            assertEquals("edited", restored.load("session"))
            val anotherHub = DataStoreChatDrafts(store, "https://b.example")
            assertEquals("shared", anotherHub.appendSharedText("session", "request", "", "shared"))
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }

    @Test fun `superseding session migration carries receipts with its draft without replacing a target draft`() = runTest {
        val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val store = testPreferencesDataStore(scope, File(tmp.root, "drafts.preferences_pb"))
            val drafts = DataStoreChatDrafts(store, "https://a.example")
            drafts.appendSharedText("old", "request", "draft", "shared")
            drafts.move("old", "new")
            assertEquals("draft\nshared", drafts.load("new"))
            assertEquals("draft\nshared", drafts.appendSharedText("new", "request", "draft\nshared", "shared"))
            drafts.save("existing", "keep me")
            drafts.move("new", "existing")
            assertEquals("keep me", drafts.load("existing"))
            assertEquals("keep me\nshared", drafts.appendSharedText("existing", "request", "keep me", "shared"))
        } finally {
            scope.coroutineContext[Job]?.cancelAndJoin()
        }
    }
}
