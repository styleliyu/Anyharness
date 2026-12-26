package app.hapi.protocol.wire

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

class AgentActivityDecodingTest {
    @Test
    fun `Hub activity fixtures retain all fields including nulls and epoch milliseconds`() {
        val root = File(checkNotNull(System.getProperty("hapi.fixtures.dir")))
        val files = root.resolve("activity").listFiles { file -> file.extension == "json" }.orEmpty()
        assertTrue(files.isNotEmpty(), "Missing activity fixtures")
        val explicit = Json { encodeDefaults = true }
        for (file in files) {
            val document = HapiJson.parseToJsonElement(file.readText()).jsonObject
            assertEquals(1, document.getValue("fixtureVersion").jsonPrimitive.int, file.name)
            val raw = document.getValue("response")
            val response = HapiJson.decodeFromJsonElement(AgentActivityResponse.serializer(), raw)
            assertEquals(raw, explicit.encodeToJsonElement(AgentActivityResponse.serializer(), response), file.name)
        }
    }

    @Test
    fun `new wait kinds and turn reasons do not hide a session`() {
        val response = HapiJson.decodeFromString(
            AgentActivityResponse.serializer(),
            """
            {
                "since":0,"until":40,"generatedAt":41,"nextField":true,
                "sessions":[{
                    "id":"demo","flavor":"new-agent","feature":{},
                    "turns":[{"start":1,"end":30,"endReason":"paused","startedBy":"timer"}],
                    "waits":[{"start":5,"end":8,"kind":"review","tool":"Review","detail":[]}]
                }]
            }
            """.trimIndent(),
        )
        assertEquals(
            AgentActivitySession(
                id = "demo",
                flavor = "new-agent",
                turns = listOf(AgentActivityTurn(1, 30, "paused", "timer")),
                waits = listOf(AgentActivityWait(5, 8, "review", "Review")),
            ),
            response.sessions.single(),
        )
    }

    @Test
    fun `missing session data is not mistaken for an empty history`() {
        assertFailsWith<SerializationException> {
            HapiJson.decodeFromString(
                AgentActivityResponse.serializer(),
                """{"since":0,"until":30,"generatedAt":30,"sessions":[{"id":"demo","turns":[]}]}""",
            )
        }
    }
}
