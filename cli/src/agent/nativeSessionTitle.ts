import type { ApiSessionClient } from '@/api/apiSession';
import type { Metadata } from '@/api/types';

type NativeSessionTitleMetadataClient = Pick<ApiSessionClient, 'getMetadata' | 'updateMetadata'>;

const ATTACHMENT_PATH_TOKEN_RE = /@(?:[A-Za-z]:\\[^\r\n]*?(?:hapi-blobs|AppData\\Local\\Temp)[^\s\r\n]*|\/[^\s\r\n]*hapi-blobs[^\s\r\n]*|[^\s\r\n]+\.(?:png|jpe?g|webp|gif|pdf|txt|md|log|json|zip))/gi

export function normalizeNativeSessionTitle(title: unknown): string | null {
    if (typeof title !== 'string') {
        return null;
    }
    const stripped = title
        .replace(ATTACHMENT_PATH_TOKEN_RE, ' ')
        .replace(/^@\S+\s*/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!stripped
        || /^@/.test(stripped)
        || /hapi-blobs/i.test(stripped)
        || /^[A-Za-z]:\\/.test(stripped)
        || /^(?:Untitled|New Session)$/i.test(stripped)
        || /^(?:New|Child) session - \d{4}-\d{2}-\d{2}T/i.test(stripped)) {
        return null;
    }
    return stripped.length > 60 ? `${stripped.slice(0, 59)}…` : stripped;
}

/** Syncs a native agent title into HAPI metadata without creating a chat row. */
export function createNativeSessionTitleMetadataSync(
    client: NativeSessionTitleMetadataClient
): (title: unknown) => void {
    let lastTitle: string | null = null;

    return (title) => {
        const normalizedTitle = normalizeNativeSessionTitle(title);
        if (!normalizedTitle || normalizedTitle === lastTitle) {
            return;
        }
        lastTitle = normalizedTitle;

        if (metadataHasTitle(client.getMetadata(), normalizedTitle)) {
            return;
        }
        client.updateMetadata((metadata) => {
            if (metadataHasTitle(metadata, normalizedTitle)) {
                return metadata;
            }
            return {
                ...metadata,
                summary: {
                    text: normalizedTitle,
                    updatedAt: Date.now()
                }
            };
        });
    };
}

function metadataHasTitle(metadata: Readonly<Metadata> | null, title: string): boolean {
    return metadata?.name?.trim() === title || metadata?.summary?.text.trim() === title;
}
