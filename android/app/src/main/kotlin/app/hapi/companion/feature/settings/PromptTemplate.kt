package app.hapi.companion.feature.settings

internal class PromptTemplate private constructor(
    private val source: String,
    private val slots: List<Slot>,
    val fields: List<String>,
    val problem: String? = null,
) {
    private class Slot(val start: Int, val end: Int, val name: String)

    class Preview(val text: String?, val remaining: Int) {
        val canInsert: Boolean get() = text != null && remaining == 0
    }

    /** Walk only the source spans, so values containing braces, dollar signs or paths stay literal. */
    fun preview(values: Map<String, String>): Preview {
        val missing = fields.filterTo(mutableSetOf()) { values[it].isNullOrBlank() }
        val overflow = Preview(null, missing.size)
        if (problem != null) return overflow
        val result = StringBuilder()
        var cursor = 0
        for (slot in slots) {
            val value = if (slot.name in missing) source.substring(slot.start, slot.end) else values.getValue(slot.name)
            if (value.length > MAX_LENGTH - result.length - (slot.start - cursor)) return overflow
            result.append(source, cursor, slot.start).append(value)
            cursor = slot.end
        }
        if (source.length - cursor > MAX_LENGTH - result.length) return overflow
        result.append(source, cursor, source.length)
        return Preview(result.toString(), missing.size)
    }

    companion object {
        const val MAX_FIELDS = 8
        const val MAX_LENGTH = 8_000
        private val placeholder = Regex("""(?<!\{)\{\{[ \t]*([\p{L}\p{N}_-]{1,32})[ \t]*\}\}(?!\})""")

        fun parse(body: String): PromptTemplate? {
            if ("{{" !in body) return null
            val fields = linkedSetOf<String>()
            val slots = mutableListOf<Slot>()
            for (match in placeholder.findAll(body)) {
                if (body.length > MAX_LENGTH) {
                    return PromptTemplate(body, emptyList(), emptyList(), "模板超过 $MAX_LENGTH 字，只能插入原文。")
                }
                val name = match.groupValues[1]
                fields.add(name)
                if (fields.size > MAX_FIELDS) {
                    return PromptTemplate(body, emptyList(), emptyList(), "最多填写 $MAX_FIELDS 个不同参数，请减少参数或插入原文。")
                }
                slots += Slot(match.range.first, match.range.last + 1, name)
            }
            return if (slots.isEmpty()) null else PromptTemplate(body, slots, fields.toList())
        }
    }
}
