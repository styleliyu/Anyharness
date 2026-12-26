package app.hapi.protocol.git

/** Git quotes non-ASCII UTF-8 bytes as octal escapes, even in rename metadata. */
internal fun decodeGitPath(value: String): String {
    if (value.length < 2 || value.first() != '"' || value.last() != '"') return value
    val bytes = value.encodeToByteArray()
    val end = bytes.lastIndex
    var read = 1
    var written = 0
    while (read < end) {
        val char = bytes[read++]
        if (char != '\\'.code.toByte()) {
            if (char == '"'.code.toByte()) return value
            bytes[written++] = char
            continue
        }
        if (read == end) return value
        val escape = bytes[read++].toInt().toChar()
        val code = when (escape) {
            '\\', '"' -> escape.code
            'a' -> 7
            'b' -> 8
            't' -> 9
            'n' -> 10
            'v' -> 11
            'f' -> 12
            'r' -> 13
            in '0'..'3' -> {
                if (read + 2 > end) return value
                val middle = bytes[read++].toInt() - '0'.code
                val last = bytes[read++].toInt() - '0'.code
                if (middle !in 0..7 || last !in 0..7) return value
                (escape - '0') * 64 + middle * 8 + last
            }
            else -> return value
        }
        if (code == 0) return value
        bytes[written++] = code.toByte()
    }
    return try {
        bytes.decodeToString(endIndex = written, throwOnInvalidSequence = true)
    } catch (_: java.nio.charset.CharacterCodingException) {
        value
    }
}
