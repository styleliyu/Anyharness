import { feature } from 'bun:bundle';

import ripgrepArchiveLicense from '../../tools/archives/ripgrep-LICENSE' assert { type: 'file' };
import ripgrepLicense from '../../tools/licenses/ripgrep-LICENSE' assert { type: 'file' };
import tunwgLicense from '../../../shared/tools/tunwg/LICENSE' assert { type: 'file' };

export interface EmbeddedAsset {
    relativePath: string;
    sourcePath: string;
}

function asset(relativePath: string, sourcePath: string): EmbeddedAsset {
    return {
        relativePath,
        sourcePath
    };
}

const COMMON_ASSETS: EmbeddedAsset[] = [
    asset('tools/archives/ripgrep-LICENSE', ripgrepArchiveLicense),
    asset('tools/licenses/ripgrep-LICENSE', ripgrepLicense),
    asset('tools/tunwg/LICENSE', tunwgLicense)
];

async function selectEmbeddedAssets(): Promise<EmbeddedAsset[]> {
    if (feature('HAPI_TARGET_DARWIN_ARM64')) {
        const [
            { default: ripgrepArm64Darwin },
            { default: tunwgArm64Darwin }
        ] = await Promise.all([
            import('../../tools/archives/ripgrep-arm64-darwin.tar.gz', { assert: { type: 'file' } }),
            import('../../../shared/tools/tunwg/tunwg-arm64-darwin', { assert: { type: 'file' } })
        ]);
        return [
            ...COMMON_ASSETS,
            asset('tools/archives/ripgrep-arm64-darwin.tar.gz', ripgrepArm64Darwin),
            asset('tools/tunwg/tunwg', tunwgArm64Darwin)
        ];
    }

    if (feature('HAPI_TARGET_DARWIN_X64')) {
        const [
            { default: ripgrepX64Darwin },
            { default: tunwgX64Darwin }
        ] = await Promise.all([
            import('../../tools/archives/ripgrep-x64-darwin.tar.gz', { assert: { type: 'file' } }),
            import('../../../shared/tools/tunwg/tunwg-x64-darwin', { assert: { type: 'file' } })
        ]);
        return [
            ...COMMON_ASSETS,
            asset('tools/archives/ripgrep-x64-darwin.tar.gz', ripgrepX64Darwin),
            asset('tools/tunwg/tunwg', tunwgX64Darwin)
        ];
    }

    if (feature('HAPI_TARGET_LINUX_ARM64')) {
        const [
            { default: ripgrepArm64Linux },
            { default: tunwgArm64Linux }
        ] = await Promise.all([
            import('../../tools/archives/ripgrep-arm64-linux.tar.gz', { assert: { type: 'file' } }),
            import('../../../shared/tools/tunwg/tunwg-arm64-linux', { assert: { type: 'file' } })
        ]);
        return [
            ...COMMON_ASSETS,
            asset('tools/archives/ripgrep-arm64-linux.tar.gz', ripgrepArm64Linux),
            asset('tools/tunwg/tunwg', tunwgArm64Linux)
        ];
    }

    if (feature('HAPI_TARGET_LINUX_X64')) {
        const [
            { default: ripgrepX64Linux },
            { default: tunwgX64Linux }
        ] = await Promise.all([
            import('../../tools/archives/ripgrep-x64-linux.tar.gz', { assert: { type: 'file' } }),
            import('../../../shared/tools/tunwg/tunwg-x64-linux', { assert: { type: 'file' } })
        ]);
        return [
            ...COMMON_ASSETS,
            asset('tools/archives/ripgrep-x64-linux.tar.gz', ripgrepX64Linux),
            asset('tools/tunwg/tunwg', tunwgX64Linux)
        ];
    }

    if (feature('HAPI_TARGET_WIN32_X64')) {
        const [
            { default: ripgrepX64Win32 },
            { default: tunwgX64Win32 }
        ] = await Promise.all([
            import('../../tools/archives/ripgrep-x64-win32.tar.gz', { assert: { type: 'file' } }),
            import('../../../shared/tools/tunwg/tunwg-x64-win32.exe', { assert: { type: 'file' } })
        ]);
        return [
            ...COMMON_ASSETS,
            asset('tools/archives/ripgrep-x64-win32.tar.gz', ripgrepX64Win32),
            asset('tools/tunwg/tunwg.exe', tunwgX64Win32)
        ];
    }

    throw new Error('No build target feature flag set. Build with --feature=HAPI_TARGET_*.');
}

export async function loadEmbeddedAssets(): Promise<EmbeddedAsset[]> {
    return selectEmbeddedAssets();
}
