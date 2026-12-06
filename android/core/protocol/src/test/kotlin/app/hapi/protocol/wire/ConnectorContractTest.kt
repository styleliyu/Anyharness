package app.hapi.protocol.wire

import kotlinx.serialization.decodeFromString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectorContractTest {
    @Test
    fun decodesConnectorCatalogAndBuildsDynamicFilterChips() {
        val raw = """
            {
              "connectors": [
                {
                  "manifest": {
                    "id": "codex",
                    "displayName": "Codex",
                    "shortLabel": "Codex",
                    "accentTone": "indigo",
                    "source": "builtin",
                    "supportedTransports": ["shared-daemon", "standalone-app-server"],
                    "usageReporting": "native",
                    "capabilities": {
                      "liveDesktopSync": true,
                      "bidirectionalUserEcho": true,
                      "turnDiff": true,
                      "steerMidTurn": true
                    }
                  },
                  "health": {
                    "id": "codex",
                    "installed": true,
                    "loggedIn": true,
                    "desktopRunning": true,
                    "activeTransport": "shared-daemon",
                    "state": "desktop-live",
                    "latencyMs": 14,
                    "checkedAt": 1700000000000
                  }
                },
                {
                  "manifest": {
                    "id": "opencode-acp",
                    "displayName": "OpenCode ACP",
                    "shortLabel": "OpenCode",
                    "accentTone": "slate",
                    "source": "acp-custom",
                    "supportedTransports": ["acp-stdio"],
                    "usageReporting": "unavailable",
                    "capabilities": {
                      "remoteApproval": true
                    }
                  }
                }
              ],
              "updatedAt": 1700000000000
            }
        """.trimIndent()

        val parsed = HapiJson.decodeFromString<ConnectorCatalogResponse>(raw)
        assertEquals(2, parsed.connectors.size)
        assertTrue(parsed.connectors[0].manifest.capabilities.liveDesktopSync)
        assertFalse(parsed.connectors[1].manifest.capabilities.liveDesktopSync)
        assertEquals("unavailable", parsed.connectors[1].manifest.usageReporting)

        val chips = BuiltinConnectors.buildFilterChips(
            manifests = parsed.connectors.map { it.manifest },
            observedFlavors = listOf("dsh"),
        )
        assertEquals(
            listOf(null to "全部", "codex" to "Codex", "opencode-acp" to "OpenCode", "dsh" to "DSH"),
            chips,
        )
    }

    @Test
    fun decodesOptionalBridgeMetadataWithoutBreakingLegacySessions() {
        val legacy = HapiJson.decodeFromString<SessionMetadata>("""{"path":"/repo","host":"win"}""")
        assertNull(legacy.bridgeChannel)
        assertNull(legacy.bridgeTarget)

        val bridged = HapiJson.decodeFromString<SessionMetadata>(
            """{"path":"/repo","host":"win","bridgeChannel":"desktop-bridge","bridgeTarget":"dsh-desktop"}"""
        )
        assertEquals("desktop-bridge", bridged.bridgeChannel)
        assertEquals("dsh-desktop", bridged.bridgeTarget)

        val projected = SummaryPatching.toSessionSummaryMetadata(bridged)
        assertEquals("desktop-bridge", projected?.bridgeChannel)
        assertEquals("dsh-desktop", projected?.bridgeTarget)
    }
}
