package app.hapi.protocol.catalog

import app.hapi.protocol.wire.BuiltinConnectors
import app.hapi.protocol.wire.RunnerSkew
import app.hapi.protocol.wire.SyncEvent
import app.hapi.protocol.wire.SyncEvents
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class Stage3ProtocolContractTest {

    @Test
    fun `active flavors are restricted to agy codex dsh and agy supports effort`() {
        assertEquals(listOf("agy", "codex", "dsh"), AgentFlavor.KNOWN.map { it.id })
        assertEquals(listOf("agy", "codex", "dsh"), AgentFlavor.CREATABLE.map { it.id })
        assertTrue(Flavors.supportsEffort("agy"))
        assertTrue(Flavors.supportsEffort("dsh"))
    }

    @Test
    fun `builtin agy connector advertises electron-cdp transport`() {
        val agy = BuiltinConnectors.manifests.firstOrNull { it.id == "agy" }
        assertTrue(agy != null)
        assertTrue(agy.supportedTransports.contains("electron-cdp"))
    }

    @Test
    fun `required machine capabilities exclude cursor-chat-store-status`() {
        assertFalse(RunnerSkew.REQUIRED_MACHINE_CAPABILITIES.contains("cursor-chat-store-status"))
    }

    @Test
    fun `sync events parse machine-agy-models-updated and preserve new optional fields`() {
        val agyModels = SyncEvents.parse("""{"type":"machine-agy-models-updated","machineId":"m1"}""")
        assertFalse(agyModels is SyncEvent.Unknown, "machine-agy-models-updated must not parse as Unknown")

        val invalidated = SyncEvents.parse(
            """{"type":"messages-invalidated","sessionId":"s1","reason":"rewind","truncateFromLocalId":"loc-1"}"""
        )
        assertTrue(invalidated is SyncEvent.MessagesInvalidated)

        val consumed = SyncEvents.parse(
            """{"type":"messages-consumed","sessionId":"s1","localIds":["l1"],"invokedAt":123,"steered":true}"""
        )
        assertTrue(consumed is SyncEvent.MessagesConsumed)

        val indeterminate = SyncEvents.parse(
            """{"type":"messages-indeterminate","sessionId":"s1","localIds":["l1"],"dispatching":true}"""
        )
        assertTrue(indeterminate is SyncEvent.MessagesIndeterminate)
    }
}
