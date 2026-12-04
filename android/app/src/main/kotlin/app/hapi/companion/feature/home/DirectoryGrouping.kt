package app.hapi.companion.feature.home

import app.hapi.protocol.wire.HarnessProject
import app.hapi.protocol.wire.Machine
import app.hapi.protocol.wire.SessionSummary

internal const val SCRATCH_DIRECTORY_KEY = "__scratch__"
internal const val SCRATCH_DIRECTORY_TITLE = "自由对话 / 未归类"

internal data class DirectoryItem(
    val key: String,
    val machineId: String,
    val path: String,
    val displayName: String,
    val project: HarnessProject?,
    val isScratch: Boolean = false,
)

internal data class DirectoryGroupingResult(
    val directories: List<DirectoryItem>,
    val sessionsByDir: Map<String, List<SessionSummary>>,
    val scratchRootsByMachine: Map<String, String>,
)

/**
 * Normalizes a filesystem path for cross-platform prefix matching without
 * collapsing POSIX `/` or Windows drive root `C:/` to empty string (FR-3.1).
 */
internal fun normalizeDirectoryPath(raw: String?): String {
    val trimmed = raw?.trim().orEmpty()
    if (trimmed.isEmpty()) return ""
    val slashed = trimmed.replace('\\', '/')
    if (slashed == "/" || (slashed.length == 3 && slashed[1] == ':' && slashed[2] == '/')) {
        return slashed
    }
    if (slashed.length == 2 && slashed[1] == ':') {
        return "$slashed/"
    }
    val stripped = slashed.trimEnd('/')
    if (stripped.isEmpty()) return "/"
    if (stripped.length == 2 && stripped[1] == ':') return "$stripped/"
    return stripped
}

internal fun directoryKey(machineId: String, path: String): String {
    val norm = normalizeDirectoryPath(path)
    val canonical = if (norm.length >= 2 && norm[1] == ':') norm.lowercase() else norm
    return "$machineId::$canonical"
}

internal fun displayNameForPath(path: String): String {
    val norm = normalizeDirectoryPath(path)
    if (norm.isEmpty()) return SCRATCH_DIRECTORY_TITLE
    if (norm == "/" || (norm.length == 3 && norm[1] == ':' && norm[2] == '/')) return norm
    return norm.substringAfterLast('/').ifEmpty { norm }
}

/**
 * Identifies the host's controlled scratch workspace root (e.g. `~/.anyharness/scratch`)
 * from machine metadata without mistaking normal project repos for scratch (FR-3.2, RL-8).
 */
internal fun resolveMachineScratchRoot(
    machine: Machine,
    projectPaths: Set<String> = emptySet(),
): String? {
    val roots = machine.metadata?.workspaceRoots.orEmpty()
    if (roots.isEmpty()) return null
    val normalizedProjects = projectPaths.map { normalizeDirectoryPath(it).lowercase() }.toSet()
    val happyHome = normalizeDirectoryPath(machine.metadata?.happyHomeDir)
    val explicitHomeScratch = if (happyHome.isNotEmpty()) {
        val parent = happyHome.substringBeforeLast('/', "")
        setOf(
            "${happyHome.trimEnd('/')}/scratch".lowercase(),
            if (parent.isNotEmpty()) "${parent.trimEnd('/')}/scratch".lowercase() else "",
        ).filter { it.isNotEmpty() }.toSet()
    } else emptySet()

    // 1. Exact match against desktop/happy home scratch or `/.anyharness/scratch`
    roots.firstOrNull { root ->
        val norm = normalizeDirectoryPath(root).lowercase()
        norm in explicitHomeScratch ||
            norm.endsWith("/.anyharness/scratch") ||
            norm.endsWith("/anyharness/scratch")
    }?.let { return it }

    // 2. Fallback: a workspaceRoot ending in `/scratch` that is NOT registered as a user project
    return roots.firstOrNull { root ->
        val norm = normalizeDirectoryPath(root).lowercase()
        norm.endsWith("/scratch") && norm !in normalizedProjects
    }
}

internal fun isScratchSession(
    session: SessionSummary,
    scratchRoots: Set<String> = emptySet(),
): Boolean {
    if (session.metadata?.workspaceKind.equals("scratch", ignoreCase = true)) return true
    val path = sessionDirectoryPath(session)
    if (path.isNullOrBlank()) return true
    val norm = normalizeDirectoryPath(path).lowercase()
    if (norm.endsWith("/.anyharness/scratch") || norm.endsWith("/anyharness/scratch")) return true
    return scratchRoots.any { root -> isPathWithinDirectory(path, root) }
}

/**
 * Longest-prefix unique directory owner (matches Hub `resolveSessionOwnerProject`, FR-3.1).
 * A child-directory session is assigned ONLY to the deepest matching directory card.
 */
internal fun resolveUniqueDirectoryOwner(
    session: SessionSummary,
    directories: List<DirectoryItem>,
    scratchRoots: Set<String> = emptySet(),
): DirectoryItem? {
    if (isScratchSession(session, scratchRoots)) return null
    val machineId = session.metadata?.machineId ?: return null
    val candidatePath = sessionDirectoryPath(session) ?: return null
    return directories
        .asSequence()
        .filter { !it.isScratch && it.machineId == machineId && isPathWithinDirectory(candidatePath, it.path) }
        .maxByOrNull { normalizeDirectoryPath(it.path).length }
}

internal fun buildDirectoryGrouping(
    projects: List<HarnessProject>,
    sessions: List<SessionSummary>,
    machines: List<Machine>,
    offline: Boolean = false,
): DirectoryGroupingResult {
    val visibleProjects = projects.filter { it.visibility != "removed" }
    val projectPathsByMachine = visibleProjects.groupBy { it.machineId }.mapValues { (_, list) ->
        list.map { it.path }.toSet()
    }
    val scratchRootsByMachine = LinkedHashMap<String, String>()
    for (machine in machines) {
        val scratchRoot = resolveMachineScratchRoot(machine, projectPathsByMachine[machine.id].orEmpty())
        if (scratchRoot != null) {
            scratchRootsByMachine[machine.id] = scratchRoot
        }
    }
    val allScratchRoots = scratchRootsByMachine.values.toSet()

    val dirMap = LinkedHashMap<String, DirectoryItem>()
    for (proj in visibleProjects) {
        val normPath = normalizeDirectoryPath(proj.path)
        if (normPath.isEmpty()) continue
        if (allScratchRoots.any { normalizeDirectoryPath(it).equals(normPath, ignoreCase = true) }) continue
        val key = directoryKey(proj.machineId, proj.path)
        dirMap[key] = DirectoryItem(
            key = key,
            machineId = proj.machineId,
            path = proj.path,
            displayName = proj.displayName.ifBlank { displayNameForPath(proj.path) },
            project = proj,
            isScratch = false,
        )
    }

    val substantive = sessions.filter(::isSubstantiveSession)
    // Synthesize implicit directories only for non-scratch sessions with valid non-empty paths not yet covered.
    for (row in substantive) {
        if (isScratchSession(row, allScratchRoots)) continue
        val mId = row.metadata?.machineId ?: continue
        val path = sessionDirectoryPath(row) ?: continue
        val existingDirs = dirMap.values.toList()
        if (resolveUniqueDirectoryOwner(row, existingDirs, allScratchRoots) != null) continue
        val key = directoryKey(mId, path)
        if (key !in dirMap) {
            dirMap[key] = DirectoryItem(
                key = key,
                machineId = mId,
                path = path,
                displayName = displayNameForPath(path),
                project = null,
                isScratch = false,
            )
        }
    }

    val projectDirs = dirMap.values.toList()
    val buckets = LinkedHashMap<String, MutableList<SessionSummary>>()
    projectDirs.forEach { buckets[it.key] = mutableListOf() }
    val scratchBucket = mutableListOf<SessionSummary>()

    for (row in substantive) {
        val owner = resolveUniqueDirectoryOwner(row, projectDirs, allScratchRoots)
        if (owner != null) {
            buckets.getOrPut(owner.key) { mutableListOf() }.add(row)
        } else {
            scratchBucket.add(row)
        }
    }

    val comparator = compareByDescending<SessionSummary> { it.pinned == true }
        .thenBy { sessionDisplayStatus(it, offline).priority }
        .thenByDescending { it.updatedAt }

    val sortedBuckets = LinkedHashMap<String, List<SessionSummary>>()
    for ((key, list) in buckets) {
        sortedBuckets[key] = list.sortedWith(comparator)
    }

    val finalDirs = projectDirs.toMutableList()
    if (scratchBucket.isNotEmpty()) {
        val primaryMachine = machines.firstOrNull { it.active } ?: machines.firstOrNull()
        val scratchMachineId = primaryMachine?.id
            ?: scratchBucket.firstNotNullOfOrNull { it.metadata?.machineId }
            ?: ""
        val scratchPath = scratchRootsByMachine[scratchMachineId]
            ?: scratchRootsByMachine.values.firstOrNull()
            ?: ""
        finalDirs.add(
            DirectoryItem(
                key = SCRATCH_DIRECTORY_KEY,
                machineId = scratchMachineId,
                path = scratchPath,
                displayName = SCRATCH_DIRECTORY_TITLE,
                project = null,
                isScratch = true,
            ),
        )
        sortedBuckets[SCRATCH_DIRECTORY_KEY] = scratchBucket.sortedWith(comparator)
    }

    return DirectoryGroupingResult(
        directories = finalDirs,
        sessionsByDir = sortedBuckets,
        scratchRootsByMachine = scratchRootsByMachine,
    )
}
