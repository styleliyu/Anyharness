package app.hapi.protocol.catalog

import app.hapi.protocol.wire.SessionMetadata

/**
 * Mirrors `STEERING_SUPPORTED_FLAVORS` and `isSteeringSupportedForSession` in
 * `shared/src/modes.ts`. Only flavors whose native runtime supports soft mid-turn
 * injection (Steer) expose the Steer control in the queue/composer.
 */
object SteeringSupport {
    val SUPPORTED_FLAVORS: Set<String> = setOf("codex")

    fun isSupportedForFlavor(flavor: String?): Boolean =
        flavor != null && flavor in SUPPORTED_FLAVORS

    fun isSupported(metadata: SessionMetadata?): Boolean =
        metadata?.flavor == "codex"
}
