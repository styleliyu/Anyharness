package app.hapi.protocol.catalog

import app.hapi.protocol.wire.HapiJson
import app.hapi.protocol.wire.SessionMetadata
import app.hapi.protocol.wire.stringOrNull
import java.io.File
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Catalog conformance pinned against `shared/fixtures/catalogs/modes.json`
 * (generated from `shared/src/modes.ts`) and `shared/src/flavors.ts`.
 */
class CatalogTest {

    private val modesFixture by lazy {
        val path = System.getProperty("hapi.fixtures.dir")
        assertNotNull(path, "hapi.fixtures.dir system property not set (see core/protocol/build.gradle.kts)")
        val file = File(path, "catalogs/modes.json")
        assertTrue(file.isFile, "modes catalog fixture does not exist: $file")
        HapiJson.parseToJsonElement(file.readText()).jsonObject
    }

    @Test
    fun `permission mode ids follow PERMISSION_MODES declaration order`() {
        assertEquals(
            listOf(
                "default", "auto", "plan", "autoReview", "read-only", "yolo",
                "request-review", "agent-decides", "always-proceed",
            ),
            PermissionMode.entries.map { it.wireId },
        )
    }

    @Test
    fun `per-flavor permission modes match shared fixtures modes-json`() {
        val byFlavor = modesFixture.getValue("permissionModesByFlavor").jsonObject
        assertEquals(setOf("agy", "codex", "dsh"), byFlavor.keys)

        for ((flavor, entriesJson) in byFlavor) {
            val expected = entriesJson.jsonArray.map { entry ->
                val obj = entry.jsonObject
                Triple(
                    obj.getValue("mode").stringOrNull,
                    obj.getValue("label").stringOrNull,
                    obj.getValue("tone").stringOrNull,
                )
            }
            val actual = PermissionModes.forFlavor(flavor).map { mode ->
                Triple(mode.wireId, mode.label, mode.tone.name.lowercase())
            }
            assertEquals(expected, actual, "permission modes drift for flavor=$flavor")
        }

        // Unknown / null / retired flavors return emptyList().
        assertTrue(PermissionModes.forFlavor(null).isEmpty())
        assertTrue(PermissionModes.forFlavor("mystery-agent").isEmpty())
        assertTrue(PermissionModes.forFlavor("claude").isEmpty())
    }

    @Test
    fun `codex collaboration modes match shared fixtures modes-json`() {
        val expected = modesFixture.getValue("codexCollaborationModes").jsonArray.map { entry ->
            val obj = entry.jsonObject
            obj.getValue("mode").stringOrNull to obj.getValue("label").stringOrNull
        }
        val actual = CodexCollaborationMode.entries.map { it.wireId to it.label }
        assertEquals(expected, actual)
    }

    @Test
    fun `mode allowance mirrors isPermissionModeAllowedForFlavor`() {
        assertTrue(PermissionModes.isAllowedForFlavor(PermissionMode.Plan, "dsh"))
        assertTrue(PermissionModes.isAllowedForFlavor(PermissionMode.RequestReview, "agy"))
        assertFalse(PermissionModes.isAllowedForFlavor(PermissionMode.RequestReview, "codex"))
        assertFalse(PermissionModes.isAllowedForFlavor(PermissionMode.Yolo, "dsh"))
        assertFalse(PermissionModes.isAllowedForFlavor(PermissionMode.Default, "unknown"))
    }

    @Test
    fun `agent flavors match active AGENT_FLAVORS`() {
        assertEquals(listOf("agy", "codex", "dsh"), AgentFlavor.KNOWN.map { it.id })
        assertEquals(AgentFlavor.KNOWN, AgentFlavor.CREATABLE)
        assertEquals(AgentFlavor.Agy, AgentFlavor.from("agy"))
        assertEquals(AgentFlavor.Codex, AgentFlavor.from("codex"))
        assertEquals(AgentFlavor.Dsh, AgentFlavor.from("dsh"))
        assertEquals(AgentFlavor.Other("newagent"), AgentFlavor.from("newagent"))
        assertNull(AgentFlavor.from(null))
        assertTrue(AgentFlavor.isKnown("dsh"))
        assertFalse(AgentFlavor.isKnown("claude"))
        assertFalse(AgentFlavor.isKnown("newagent"))
    }

    @Test
    fun `flavor capabilities and labels match flavors-ts`() {
        assertTrue(Flavors.supportsEffort("agy"))
        assertTrue(Flavors.supportsEffort("dsh"))
        assertFalse(Flavors.supportsEffort("codex"))
        assertFalse(Flavors.supportsEffort(null))
        assertTrue(AgentFlavor.KNOWN.all { Flavors.supportsModelChange(it.id) })
        assertFalse(Flavors.supportsModelChange("unknown"))
        assertEquals("Antigravity", Flavors.label("agy"))
        assertEquals("Codex", Flavors.label("codex"))
        assertEquals("DeepSeek Harness", Flavors.label("dsh"))
        assertEquals("Unknown", Flavors.label("mystery"))
        assertTrue(Flavors.isCodexFamily("codex"))
        assertFalse(Flavors.isCodexFamily("agy"))
        assertFalse(Flavors.isCodexFamily("dsh"))
    }

    @Test
    fun `steering support is restricted to codex`() {
        assertEquals(setOf("codex"), SteeringSupport.SUPPORTED_FLAVORS)
        assertTrue(SteeringSupport.isSupportedForFlavor("codex"))
        assertFalse(SteeringSupport.isSupportedForFlavor("agy"))
        assertFalse(SteeringSupport.isSupportedForFlavor("dsh"))
        assertTrue(SteeringSupport.isSupported(SessionMetadata(path = "/p", host = "h", flavor = "codex")))
        assertFalse(SteeringSupport.isSupported(SessionMetadata(path = "/p", host = "h", flavor = "agy")))
        assertFalse(SteeringSupport.isSupported(null))
    }
}
