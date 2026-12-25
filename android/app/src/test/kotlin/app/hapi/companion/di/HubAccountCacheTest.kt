package app.hapi.companion.di

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.Rule
import org.junit.rules.TemporaryFolder

class HubAccountCacheTest {
    @get:Rule val tmp = TemporaryFolder()

    private fun cache(namespace: String?, url: String = "https://hub.example") =
        HubAccountCache(File(tmp.root, "files"), File(tmp.root, "cache"), url, namespace)

    @Test
    fun `same account restores its files and other accounts or hubs start clean`() {
        val first = cache("团队/一")
        val snapshots = assertNotNull(first.snapshots)
        val images = assertNotNull(first.images)
        snapshots.mkdirs()
        images.mkdirs()
        File(snapshots, "sessions.json").writeText("first")
        File(images, "entry").writeText("image")

        val restored = cache("团队/一", "HTTPS://HUB.EXAMPLE:443/")
        assertEquals("first", File(assertNotNull(restored.snapshots), "sessions.json").readText())
        assertEquals("image", File(assertNotNull(restored.images), "entry").readText())
        for (other in listOf(cache("团队_一"), cache("团队/一", "https://hub.example:8443"))) {
            assertFalse(assertNotNull(other.snapshots).exists())
            assertFalse(assertNotNull(other.images).exists())
        }
    }

    @Test
    fun `missing or blank namespace cannot restore or persist snapshots`() {
        for (account in listOf(null, "", "   ")) {
            val unknown = cache(account)
            assertNull(unknown.snapshots)
            assertNull(unknown.images)
        }
    }

    @Test
    fun `private LAN pairing keeps paths bounded and separate from URL-only directories`() {
        val paths = cache("../nested/".repeat(100), "http://192.168.1.2:1234")
        val snapshots = assertNotNull(paths.snapshots)
        val images = assertNotNull(paths.images)
        assertEquals(File(tmp.root, "files/hubs"), snapshots.parentFile)
        assertEquals(File(tmp.root, "cache/hub-images"), images.parentFile)
        assertNotEquals("http___192.168.1.2_1234", snapshots.name)
        assertNotEquals("http___192.168.1.2_1234", images.name)
        assertTrue(snapshots.name.length <= 255 && images.name.length <= 255)
    }
}
