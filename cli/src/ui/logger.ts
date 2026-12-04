/**
 * Design decisions:
 * - Logging writes to file for debugging so interactive agent sessions stay clean.
 * - All persisted log lines pass through sensitive credential redaction (RL-2).
 * - Log files rotate at 10 MiB and keep at most 5 rotated archives (≤ 50 MiB disk cap, NFR-1.1).
 */

import chalk from 'chalk'
import { appendFileSync } from 'fs'
import { configuration } from '@/configuration'
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { readRunnerState } from '@/persistence'

const DEFAULT_MAX_LOG_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_ROTATED_FILES = 5

/**
 * Redact JWTs, Bearer headers, AnyHarness device/pairing tokens (ahd./ahp.),
 * API keys (sk-*), and query/flag token values before writing any log line (RL-2).
 */
export function redactSensitiveLogText(text: string): string {
  return text
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:ahd|ahp)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[HAPI_TOKEN]')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[API_KEY]')
    .replace(/([?&](?:code|token|accessToken|managerToken)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(--(?:token|manager-token|api-key)(?:=|\s+))[^\s"']+/gi, '$1[REDACTED]')
}

function createTimestampForFilename(date: Date = new Date()): string {
  return date.toLocaleString('sv-SE', {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).replace(/[: ]/g, '-').replace(/,/g, '') + '-pid-' + process.pid
}

function createTimestampForLogEntry(date: Date = new Date()): string {
  return date.toLocaleTimeString('en-US', {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3
  })
}

function getSessionLogPath(): string {
  const timestamp = createTimestampForFilename()
  const filename = configuration.isRunnerProcess ? `${timestamp}-runner.log` : `${timestamp}.log`
  return join(configuration.logsDir, filename)
}

export class Logger {
  private readonly maxBytes: number
  private readonly maxRotatedFiles: number

  constructor(
    public readonly logFilePath = getSessionLogPath(),
    opts?: { maxBytes?: number; maxRotatedFiles?: number }
  ) {
    this.maxBytes = opts?.maxBytes ?? DEFAULT_MAX_LOG_BYTES
    this.maxRotatedFiles = opts?.maxRotatedFiles ?? DEFAULT_MAX_ROTATED_FILES
  }

  localTimezoneTimestamp(): string {
    return createTimestampForLogEntry()
  }

  debug(message: string, ...args: unknown[]): void {
    this.logToFile(`[${this.localTimezoneTimestamp()}]`, message, ...args)
  }

  debugLargeJson(
    message: string,
    object: unknown,
    maxStringLength: number = 100,
    maxArrayLength: number = 10,
  ): void {
    if (!process.env.DEBUG) {
      return
    }

    const truncateStrings = (obj: unknown): unknown => {
      if (typeof obj === 'string') {
        return obj.length > maxStringLength
          ? obj.substring(0, maxStringLength) + '... [truncated for logs]'
          : obj
      }

      if (Array.isArray(obj)) {
        const truncatedArray = obj.slice(0, maxArrayLength).map(item => truncateStrings(item))
        if (obj.length > maxArrayLength) {
          truncatedArray.push(`... [truncated array for logs up to ${maxArrayLength} items]` as unknown)
        }
        return truncatedArray
      }

      if (obj && typeof obj === 'object') {
        const result: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(obj)) {
          if (key === 'usage') {
            continue
          }
          result[key] = truncateStrings(value)
        }
        return result
      }

      return obj
    }

    const truncatedObject = truncateStrings(object)
    const json = JSON.stringify(truncatedObject, null, 2)
    this.logToFile(`[${this.localTimezoneTimestamp()}]`, message, '\n', json)
  }

  info(message: string, ...args: unknown[]): void {
    this.logToConsole('info', '', message, ...args)
    this.debug(message, ...args)
  }

  infoDeveloper(message: string, ...args: unknown[]): void {
    this.debug(message, ...args)
    if (process.env.DEBUG) {
      this.logToConsole('info', '[DEV]', message, ...args)
    }
  }

  warn(message: string, ...args: unknown[]): void {
    this.logToConsole('warn', '', message, ...args)
    this.debug(`[WARN] ${message}`, ...args)
  }

  getLogPath(): string {
    return this.logFilePath
  }

  private logToConsole(level: 'debug' | 'error' | 'info' | 'warn', prefix: string, message: string, ...args: unknown[]): void {
    switch (level) {
      case 'debug':
        console.log(chalk.gray(prefix), message, ...args)
        break
      case 'error':
        console.error(chalk.red(prefix), message, ...args)
        break
      case 'warn':
        console.log(chalk.yellow(prefix), message, ...args)
        break
      case 'info':
      default:
        console.log(chalk.blue(prefix), message, ...args)
        break
    }
  }

  private rotateIfNeeded(incomingBytes: number): void {
    if (this.maxBytes <= 0 || !existsSync(this.logFilePath)) return
    let currentSize = 0
    try {
      currentSize = statSync(this.logFilePath).size
    } catch {
      return
    }
    if (currentSize + incomingBytes <= this.maxBytes) return

    const maxKeep = Math.max(0, this.maxRotatedFiles)
    if (maxKeep === 0) {
      try { unlinkSync(this.logFilePath) } catch { /* ignore */ }
      return
    }

    const oldest = `${this.logFilePath}.${maxKeep}`
    try {
      if (existsSync(oldest)) unlinkSync(oldest)
    } catch { /* ignore */ }

    for (let i = maxKeep - 1; i >= 1; i--) {
      const from = `${this.logFilePath}.${i}`
      const to = `${this.logFilePath}.${i + 1}`
      try {
        if (existsSync(from)) renameSync(from, to)
      } catch { /* ignore */ }
    }

    try {
      renameSync(this.logFilePath, `${this.logFilePath}.1`)
    } catch { /* ignore */ }
  }

  private logToFile(prefix: string, message: string, ...args: unknown[]): void {
    const formattedArgs = args.map(arg => {
      if (typeof arg === 'string') return arg
      try {
        return JSON.stringify(arg)
      } catch {
        return String(arg)
      }
    }).join(' ')
    const rawLine = formattedArgs
      ? `${prefix} ${message} ${formattedArgs}\n`
      : `${prefix} ${message}\n`
    const logLine = redactSensitiveLogText(rawLine)

    try {
      const dir = dirname(this.logFilePath)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      this.rotateIfNeeded(Buffer.byteLength(logLine, 'utf8'))
      appendFileSync(this.logFilePath, logLine)
    } catch (appendError) {
      if (process.env.DEBUG) {
        console.error('[DEV MODE ONLY THROWING] Failed to append to log file:', appendError)
        throw appendError
      }
    }
  }
}

export let logger = new Logger()

export type LogFileInfo = {
  file: string
  path: string
  modified: Date
}

export async function listRunnerLogFiles(limit: number = 50): Promise<LogFileInfo[]> {
  try {
    const logsDir = configuration.logsDir
    if (!existsSync(logsDir)) {
      return []
    }

    const logs = readdirSync(logsDir)
      .filter(file => file.endsWith('-runner.log'))
      .map(file => {
        const fullPath = join(logsDir, file)
        const stats = statSync(fullPath)
        return { file, path: fullPath, modified: stats.mtime } as LogFileInfo
      })
      .sort((a, b) => b.modified.getTime() - a.modified.getTime())

    try {
      const state = await readRunnerState()
      if (!state) return logs.slice(0, Math.max(0, limit))

      if (state.runnerLogPath && existsSync(state.runnerLogPath)) {
        const stats = statSync(state.runnerLogPath)
        const persisted: LogFileInfo = {
          file: basename(state.runnerLogPath),
          path: state.runnerLogPath,
          modified: stats.mtime
        }
        const idx = logs.findIndex(l => l.path === persisted.path)
        if (idx >= 0) {
          const [found] = logs.splice(idx, 1)
          logs.unshift(found)
        } else {
          logs.unshift(persisted)
        }
      }
    } catch {
      // Ignore errors reading runner state; fall back to directory listing
    }

    return logs.slice(0, Math.max(0, limit))
  } catch {
    return []
  }
}

export async function getLatestRunnerLog(): Promise<LogFileInfo | null> {
  const [latest] = await listRunnerLogFiles(1)
  return latest || null
}
