package app.hapi.protocol.git

import app.hapi.protocol.wire.HapiJson
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

class GitRenameTest {
    @Test fun productionStatusNumstatAndPatchIdentifyTheSameFile() {
        val file = File(checkNotNull(System.getProperty("hapi.fixtures.dir")), "git/rename.json")
        val doc = HapiJson.parseToJsonElement(file.readText()).jsonObject
        val request = doc.getValue("request").jsonObject
        val entry = GitStatusParser.buildGitStatusFiles(
            doc.getValue("status").jsonPrimitive.content, "", doc.getValue("numstat").jsonPrimitive.content,
        ).stagedFiles.single()
        assertEquals(GitFileChange.RENAMED, entry.status)
        assertEquals(request.getValue("path").jsonPrimitive.content, entry.fullPath)
        assertEquals(request.getValue("originalPath").jsonPrimitive.content, entry.renameSource)
        val stdout = doc.getValue("response").jsonObject.getValue("stdout").jsonPrimitive.content
        val patch = UnifiedDiffParser.parse(stdout).single()
        assertEquals(DiffChangeKind.RENAME, patch.changeKind)
        assertEquals(entry.fullPath, patch.newPath)
        assertEquals(entry.oldPath, patch.oldPath)
        assertEquals(100, patch.similarity)
        assertEquals(0, patch.hunks.size)
    }

    @Test fun onlyTheIndexSideOfARenameWithLocalEditsUsesTheOriginalPath() {
        val status = "2 RM N... 100644 100644 100644 aaaa bbbb R083 src/新 文件[1].kt\tsrc/旧 文件.kt\r\n"
        val result = GitStatusParser.buildGitStatusFiles(
            status, "8\t1\tsrc/新 文件[1].kt\r\n", "1\t2\tsrc/{旧 文件.kt => 新 文件[1].kt}\r\n",
        )
        val staged = result.stagedFiles.single()
        val working = result.unstagedFiles.single()
        assertEquals("src/旧 文件.kt", staged.renameSource)
        assertEquals("src/新 文件[1].kt", staged.fullPath)
        assertEquals(1 to 2, staged.linesAdded to staged.linesRemoved)
        assertEquals(staged.fullPath, working.fullPath)
        assertEquals(8 to 1, working.linesAdded to working.linesRemoved)
        assertEquals(GitFileChange.MODIFIED, working.status)
        assertNull(working.oldPath)
        assertNull(working.renameSource)
        val copied = GitStatusParser.buildGitStatusFiles(status.replace("2 RM", "2 C.").replace("R083", "C083"), "", "")
            .stagedFiles.single()
        assertEquals(GitFileChange.ADDED, copied.status)
        assertEquals(staged.oldPath, copied.oldPath)
        assertNull(copied.renameSource)
    }

    @Test fun gitOctalEscapesRepresentBytesInStatusStatsAndPatchHeaders() {
        val old = """"\346\227\247 \345\220\215\347\247\260.txt""""
        val new = """"\346\226\260 \345\220\215\347\247\260.txt""""
        val result = GitStatusParser.buildGitStatusFiles(
            "2 R. N... 100644 100644 100644 43372ede 43372ede R100 $new\t$old\n? $old\n",
            "", "2\t4\t$old => $new\n",
        )
        val staged = result.stagedFiles.single()
        assertEquals("新 名称.txt", staged.fullPath)
        assertEquals("旧 名称.txt", staged.renameSource)
        assertEquals(2 to 4, staged.linesAdded to staged.linesRemoved)
        assertEquals("旧 名称.txt", result.unstagedFiles.single().fullPath)
        val patch = UnifiedDiffParser.parse(
            "diff --git a/old b/new\nsimilarity index 100%\nrename from $old\nrename to $new\n",
        ).single()
        assertEquals(staged.fullPath, patch.newPath)
        assertEquals(staged.oldPath, patch.oldPath)
        for (invalid in listOf(""""\000"""", """"\777"""", """"\376"""", """"\33"""")) {
            assertEquals(invalid, decodeGitPath(invalid))
        }
    }
}
