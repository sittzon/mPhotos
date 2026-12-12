import { thumbHashToDataURL } from 'thumbhash';

// Decoded ThumbHash placeholders (tiny blurred PNG data URLs), cached by hash.
const cache = new Map<string, string>();
const MAX = 2000;

export function placeholderUrl(hash: string | null | undefined): string | null {
    if (!hash) return null;
    let url = cache.get(hash);
    if (url) return url;
    try {
        const bytes = Uint8Array.from(atob(hash), c => c.charCodeAt(0));
        url = thumbHashToDataURL(bytes);
    } catch {
        return null;
    }
    if (cache.size >= MAX) cache.delete(cache.keys().next().value as string);
    cache.set(hash, url);
    return url;
}
