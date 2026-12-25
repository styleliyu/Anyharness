package app.hapi.data.api

import app.hapi.protocol.catalog.Flavors
import app.hapi.protocol.wire.Session

fun Session.acceptsPermissionActions(): Boolean =
    active && metadata?.lifecycleState != "archived" && metadata?.lifecycleState != "stopped"

// Shared Codex treats a missing rejection decision as a request to cancel the turn.
fun permissionDenialDecision(flavor: String?): String? =
    if (Flavors.isCodexFamily(flavor)) "denied" else null
