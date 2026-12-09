package app.hapi.protocol.wire

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Mirrors `shared/src/runnerCapabilities.test.ts`. */
class RunnerSkewTest {

    @Test
    fun `required capabilities contain agent-availability only`() {
        assertEquals(
            listOf(RunnerSkew.CAPABILITY_AGENT_AVAILABILITY),
            RunnerSkew.REQUIRED_MACHINE_CAPABILITIES,
        )
    }

    @Test
    fun `missing or empty advertised capabilities are skewed`() {
        assertTrue(RunnerSkew.isMachineCapabilitySkewed(null))
        assertTrue(RunnerSkew.isMachineCapabilitySkewed(emptyList()))
        assertEquals(
            listOf("agent-availability"),
            RunnerSkew.missingRequiredCapabilities(emptyList()),
        )
    }

    @Test
    fun `advertising the required capabilities is not skewed even with extras`() {
        val advertised = listOf("agent-availability", "stop-runner")
        assertFalse(RunnerSkew.isMachineCapabilitySkewed(advertised))
        assertEquals(emptyList(), RunnerSkew.missingRequiredCapabilities(advertised))
    }

    @Test
    fun `mtime drift detects a newer on-disk binary`() {
        assertTrue(RunnerSkew.cliBinaryUpdatedOnDisk(metadata(startedCliMtimeMs = 100, installedCliMtimeMs = 200)))
        assertFalse(RunnerSkew.cliBinaryUpdatedOnDisk(metadata(startedCliMtimeMs = 100, installedCliMtimeMs = 100)))
        assertFalse(RunnerSkew.cliBinaryUpdatedOnDisk(metadata(startedCliMtimeMs = 100, installedCliMtimeMs = null)))
        assertFalse(RunnerSkew.cliBinaryUpdatedOnDisk(metadata(startedCliMtimeMs = null, installedCliMtimeMs = 200)))
        assertFalse(RunnerSkew.cliBinaryUpdatedOnDisk(null))
    }

    private fun metadata(
        startedCliMtimeMs: Long?,
        installedCliMtimeMs: Long?,
    ) = MachineMetadata(
        host = "beefy-box",
        platform = "darwin",
        happyCliVersion = "0.30.7",
        startedCliMtimeMs = startedCliMtimeMs,
        installedCliMtimeMs = installedCliMtimeMs,
    )
}
