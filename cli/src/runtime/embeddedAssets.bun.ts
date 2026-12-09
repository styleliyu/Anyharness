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

    throw new Error('Unsupported build target. Build with --feature=HAPI_TARGET_WIN32_X64.');
}

export async function loadEmbeddedAssets(): Promise<EmbeddedAsset[]> {
    return selectEmbeddedAssets();
}
