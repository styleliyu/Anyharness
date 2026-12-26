/**
 * Doctor command implementation
 * 
 * Provides comprehensive diagnostics and troubleshooting information
 * for hapi CLI including configuration, runner status, logs, and links
 */

import chalk from 'chalk'
import { configuration } from '@/configuration'
import { readSettings } from '@/persistence'
import { readRunnerStatus } from './runnerStatusQuery'
import { findAllHappyProcesses } from '@/runner/doctor'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isBunCompiled, projectPath, runtimePath } from '@/projectPath'
import { getInvokedCwd } from '@/utils/invokedCwd'
import packageJson from '../../package.json'

/**
 * Get relevant environment information for debugging
 */
export function getEnvironmentInfo(): Record<string, any> {
    return {
        PWD: process.env.PWD,
        HAPI_HOME: process.env.HAPI_HOME,
        HAPI_API_URL: process.env.HAPI_API_URL,
        HAPI_PROJECT_ROOT: process.env.HAPI_PROJECT_ROOT,
        CLI_API_TOKEN_SET: Boolean(process.env.CLI_API_TOKEN),
        DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING: process.env.DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING,
        NODE_ENV: process.env.NODE_ENV,
        DEBUG: process.env.DEBUG,
        workingDirectory: getInvokedCwd(),
        happyDir: configuration?.happyHomeDir,
        apiUrl: configuration?.apiUrl,
        logsDir: configuration?.logsDir,
        processPid: process.pid,
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        user: process.env.USER,
        home: process.env.HOME,
        shell: process.env.SHELL,
        terminal: process.env.TERM,
    };
}

export function redactSettingsForDisplay(settings: Record<string, unknown>): Record<string, unknown> {
    return {
        ...settings,
        cliApiToken: settings.cliApiToken ? '***' : undefined,
        extraHeaders: settings.extraHeaders === undefined ? undefined : '***'
    }
}

function getLogFiles(logDir: string): { file: string, path: string, modified: Date }[] {
    if (!existsSync(logDir)) {
        return [];
    }

    try {
        return readdirSync(logDir)
            .filter(file => file.endsWith('.log'))
            .map(file => {
                const path = join(logDir, file);
                const stats = statSync(path);
                return { file, path, modified: stats.mtime };
            })
            .sort((a, b) => b.modified.getTime() - a.modified.getTime());
    } catch {
        return [];
    }
}

/**
 * Run doctor command specifically for runner diagnostics
 */
export async function runDoctorRunner(): Promise<void> {
    return runDoctorCommand('runner');
}

export async function runDoctorCommand(filter: 'all' | 'runner' = 'all', details = filter === 'all'): Promise<void> {
    if (filter === 'all') console.log(chalk.bold.cyan('\n🩺 hapi CLI Doctor\n'));

    // For 'all' filter, show everything. For 'runner', only show runner-related info
    if (filter === 'all') {
        // Version and basic info
        console.log(chalk.bold('📋 Basic Information'));
        console.log(`hapi CLI Version: ${chalk.green(packageJson.version)}`);
        console.log(`Platform: ${chalk.green(process.platform)} ${process.arch}`);
        console.log(`Node.js Version: ${chalk.green(process.version)}`);
        console.log('');

        // Runner spawn diagnostics
        console.log(chalk.bold('🔧 Runner Spawn Diagnostics'));
        const projectRoot = projectPath();
        const cliEntrypoint = join(projectRoot, 'src', 'index.ts');

        if (isBunCompiled()) {
            console.log(`Executable: ${chalk.blue(process.execPath)}`);
            console.log(`Runtime Assets: ${chalk.blue(runtimePath())}`);
        } else {
            console.log(`Project Root: ${chalk.blue(projectRoot)}`);
            console.log(`CLI Entrypoint: ${chalk.blue(cliEntrypoint)}`);
            console.log(`CLI Exists: ${existsSync(cliEntrypoint) ? chalk.green('✓ Yes') : chalk.red('❌ No')}`);
        }
        console.log('');

        // Configuration
        console.log(chalk.bold('⚙️  Configuration'));
        console.log(`hapi Home: ${chalk.blue(configuration.happyHomeDir)}`);
        console.log(`Bot URL: ${chalk.blue(configuration.apiUrl)}`);
        console.log(`Logs Dir: ${chalk.blue(configuration.logsDir)}`);

        // Environment
        console.log(chalk.bold('\n🌍 Environment Variables'));
        const env = getEnvironmentInfo();
        console.log(`HAPI_HOME: ${env.HAPI_HOME ? chalk.green(env.HAPI_HOME) : chalk.gray('not set')}`);
        console.log(`HAPI_API_URL: ${env.HAPI_API_URL ? chalk.green(env.HAPI_API_URL) : chalk.gray('not set')}`);
        console.log(`CLI_API_TOKEN: ${env.CLI_API_TOKEN_SET ? chalk.green('set') : chalk.gray('not set')}`);
        console.log(`DANGEROUSLY_LOG_TO_SERVER: ${env.DANGEROUSLY_LOG_TO_SERVER_FOR_AI_AUTO_DEBUGGING ? chalk.yellow('ENABLED') : chalk.gray('not set')}`);
        console.log(`DEBUG: ${env.DEBUG ? chalk.green(env.DEBUG) : chalk.gray('not set')}`);
        console.log(`NODE_ENV: ${env.NODE_ENV ? chalk.green(env.NODE_ENV) : chalk.gray('not set')}`);

        // Settings
        let settings;
        try {
            settings = await readSettings();
            console.log(chalk.bold('\n📄 Settings (settings.json):'));
            const displaySettings = redactSettingsForDisplay({ ...settings });
            console.log(chalk.gray(JSON.stringify(displaySettings, null, 2)));
        } catch (error) {
            console.log(chalk.bold('\n📄 Settings:'));
            console.log(chalk.red('❌ Failed to read settings'));
            settings = {};
        }

        // Authentication status (direct-connect)
        console.log(chalk.bold('\n🔐 Direct Connect Auth'));
        const envToken = process.env.CLI_API_TOKEN;
        const settingsToken = settings.cliApiToken;
        const hasToken = Boolean(envToken || settingsToken);
        const tokenSource = envToken ? 'environment variable' : (settingsToken ? 'settings file' : 'none');
        if (hasToken) {
            console.log(chalk.green(`✓ CLI_API_TOKEN is set (from ${tokenSource})`));
        } else {
            console.log(chalk.red('❌ CLI_API_TOKEN is not set'));
            console.log(chalk.gray('  Set CLI_API_TOKEN in the environment or configure it when prompted in an interactive terminal.'));
        }

    }

    // Runner status - shown for both 'all' and 'runner' filters
    if (filter === 'all') console.log(chalk.bold('\n🤖 Runner Status'));
    try {
        const state = await readRunnerStatus(details);

        if (state.status === 'running') {
            console.log(chalk.green('✓ Runner is running'));
            if (state.startedAt) console.log(`  Started: ${new Date(state.startedAt).toLocaleString()}`);
            if (details) {
                if (state.pid) console.log(`  PID: ${state.pid}`);
                if (state.cliVersion) console.log(`  CLI Version: ${state.cliVersion}`);
                if (state.httpPort) console.log(`  HTTP Port: ${state.httpPort}`);
            }
        } else if (state.status === 'unknown') {
            console.log(chalk.yellow('⚠️  Could not confirm runner status. Try again.'));
        } else {
            console.log(chalk.red('❌ Runner is not running'));
        }

        if (!details) {
            console.log(chalk.gray('For technical details, run hapi runner status --details.'));
            return;
        }

        // All hapi processes
        const allProcesses = await findAllHappyProcesses();
        if (allProcesses.length > 0) {
            console.log(chalk.bold('\n🔍 All hapi CLI Processes'));

            // Group by type
            const grouped = allProcesses.reduce((groups, process) => {
                if (!groups[process.type]) groups[process.type] = [];
                groups[process.type].push(process);
                return groups;
            }, {} as Record<string, typeof allProcesses>);

            // Display each group
            Object.entries(grouped).forEach(([type, processes]) => {
                const typeLabels: Record<string, string> = {
                    'current': '📍 Current Process',
                    'runner': '🤖 Runner',
                    'runner-version-check': '🔍 Runner Version Check (stuck)',
                    'runner-spawned-session': '🔗 Runner-Spawned Sessions',
                    'user-session': '👤 User Sessions',
                    'dev-runner': '🛠️  Dev Runner',
                    'dev-runner-spawned': '🛠️  Dev Runner-Spawned Sessions',
                    'dev-runner-version-check': '🛠️  Dev Runner Version Check (stuck)',
                    'dev-session': '🛠️  Dev Sessions',
                    'dev-doctor': '🛠️  Dev Doctor',
                    'dev-related': '🛠️  Dev Related',
                    'doctor': '🩺 Doctor',
                    'unknown': '❓ Unknown'
                };

                console.log(chalk.blue(`\n${typeLabels[type] || typeLabels.unknown}:`));
                processes.forEach(({ pid }) => {
                    const color = type === 'current' ? chalk.green :
                        type.startsWith('dev') ? chalk.cyan :
                            type.includes('runner') ? chalk.blue : chalk.gray;
                    console.log(`  ${color(`PID ${pid}`)}`);
                });
            });
        } else {
            console.log(chalk.red('❌ No hapi processes found'));
        }

        if (filter === 'all' && allProcesses.length > 1) { // More than just current process
            console.log(chalk.bold('\n💡 Process Management'));
            console.log(chalk.gray('Review active sessions with hapi runner list before using hapi runner stop-session <id>.'));
        }
    } catch {
        console.log(chalk.red('❌ Error checking runner status'));
    }

    // Log files - only show for 'all' filter
    if (filter === 'all') {
        console.log(chalk.bold('\n📝 Log Files'));

        // Get ALL log files
        const allLogs = getLogFiles(configuration.logsDir);
        
        if (allLogs.length > 0) {
            // Separate runner and regular logs
            const runnerLogs = allLogs.filter(({ file }) => file.includes('runner'));
            const regularLogs = allLogs.filter(({ file }) => !file.includes('runner'));

            // Show regular logs (max 10)
            if (regularLogs.length > 0) {
                console.log(chalk.blue('\nRecent Logs:'));
                const logsToShow = regularLogs.slice(0, 10);
                logsToShow.forEach(({ file, path, modified }) => {
                    console.log(`  ${chalk.green(file)} - ${modified.toLocaleString()}`);
                    console.log(chalk.gray(`    ${path}`));
                });
                if (regularLogs.length > 10) {
                    console.log(chalk.gray(`  ... and ${regularLogs.length - 10} more log files`));
                }
            }

            // Show runner logs (max 5)
            if (runnerLogs.length > 0) {
                console.log(chalk.blue('\nRunner Logs:'));
                const runnerLogsToShow = runnerLogs.slice(0, 5);
                runnerLogsToShow.forEach(({ file, path, modified }) => {
                    console.log(`  ${chalk.green(file)} - ${modified.toLocaleString()}`);
                    console.log(chalk.gray(`    ${path}`));
                });
                if (runnerLogs.length > 5) {
                    console.log(chalk.gray(`  ... and ${runnerLogs.length - 5} more runner log files`));
                }
            } else {
                console.log(chalk.yellow('\nNo runner log files found'));
            }
        } else {
            console.log(chalk.yellow('No log files found'));
        }

        // Support and bug reports
        console.log(chalk.bold('\n🐛 Support & Bug Reports'));
        const pkg = packageJson as unknown as { bugs?: string | { url?: string }; homepage?: string }
        const bugsUrl = typeof pkg.bugs === 'string' ? pkg.bugs : pkg.bugs?.url
        if (bugsUrl) {
            console.log(`Report issues: ${chalk.blue(bugsUrl)}`);
        }
        console.log(`Documentation: ${chalk.blue(pkg.homepage ?? 'See project README')}`);
    }

    if (filter === 'all') console.log(chalk.green('\n✅ Doctor diagnosis complete!\n'));
}
