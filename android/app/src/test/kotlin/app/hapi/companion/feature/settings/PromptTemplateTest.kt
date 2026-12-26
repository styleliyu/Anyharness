package app.hapi.companion.feature.settings

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PromptTemplateTest {
    @Test fun literalsAndMalformedPlaceholdersKeepTheirOriginalShortcut() {
        for (body in listOf(
            "继续", "", "检查 {文件}", "{{}} {{   }}", "{{\n文件}}", "{{未完成", "{{{模块}}}",
            """{"payload":{"text":"a"}}""", "{{a.b}}", "{{run()}}", "{{" + "名".repeat(33) + "}}",
            "原".repeat(PromptTemplate.MAX_LENGTH + 1),
        )) assertNull(PromptTemplate.parse(body))
    }

    @Test fun fieldsAreOrderedDistinctAndCaseSensitive() {
        val body = "  {{ 模块 }}{{user_2}}\r\n{{模块}} / {{user-2}} / {{User_2}}  "
        val template = assertNotNull(PromptTemplate.parse(body))
        assertEquals(listOf("模块", "user_2", "user-2", "User_2"), template.fields)
        val empty = template.preview(emptyMap())
        assertEquals(body, empty.text)
        assertFalse(empty.canInsert)
        assertEquals(4, empty.remaining)
        val partial = template.preview(mapOf("模块" to "文件", "User_2" to "  \n", "unknown" to "其他"))
        assertEquals("  文件{{user_2}}\r\n文件 / {{user-2}} / {{User_2}}  ", partial.text)
        assertEquals(3, partial.remaining)
        assertFalse(partial.canInsert)
    }

    @Test fun replacementsAreLiteralAndNeverFillOtherPlaceholders() {
        val raw = "  {{路径}}  {{说明}}\n{{路径}}\n"
        val first = """D:\work\$1\{{说明}}\🔎"""
        val second = "  验证\r\n{{路径}}  "
        val template = assertNotNull(PromptTemplate.parse(raw))
        val result = template.preview(mapOf("路径" to first, "说明" to second))
        assertTrue(result.canInsert)
        assertEquals(0, result.remaining)
        assertEquals("  $first  $second\n$first\n", result.text)
        assertEquals(raw, template.preview(emptyMap()).text)
    }

    @Test fun excessiveFieldsOrOversizedTemplatesNeverPartiallyExpand() {
        val max = (1..PromptTemplate.MAX_FIELDS).joinToString("") { "{{字段$it}}" }
        val repeated = assertNotNull(PromptTemplate.parse(max + max))
        assertEquals(PromptTemplate.MAX_FIELDS, repeated.fields.size)
        assertTrue(repeated.preview(repeated.fields.associateWith { "值" }).canInsert)
        for (source in listOf(max + "{{额外}}", "字".repeat(PromptTemplate.MAX_LENGTH) + "{{变量}}")) {
            val template = assertNotNull(PromptTemplate.parse(source))
            assertNotNull(template.problem)
            assertTrue(template.fields.isEmpty())
            val preview = template.preview(emptyMap())
            assertFalse(preview.canInsert)
            assertNull(preview.text)
        }
    }

    @Test fun expansionLimitCountsRepeatedFieldsAndAllSurroundingText() {
        val template = assertNotNull(PromptTemplate.parse("a{{内容}}bc{{内容}}d"))
        val exact = "x".repeat((PromptTemplate.MAX_LENGTH - 4) / 2)
        val fit = template.preview(mapOf("内容" to exact))
        assertEquals(PromptTemplate.MAX_LENGTH, fit.text?.length)
        assertTrue(fit.canInsert)
        for (large in listOf(exact + "x", "x".repeat(100_000))) {
            val over = template.preview(mapOf("内容" to large))
            assertFalse(over.canInsert)
            assertNull(over.text)
        }
        assertTrue(template.preview(mapOf("内容" to exact)).canInsert)
    }
}
