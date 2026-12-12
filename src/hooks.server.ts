import { promisify } from 'util';
import zlib from 'zlib';
import type { Handle } from '@sveltejs/kit';
import { startFileWatcher } from '$lib/server/filewatcher';

startFileWatcher().catch(console.error);

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

// Compress JSON API responses (metadata ranges, places, on this day). Static files
// are already precompressed by the adapter, and media is compressed by nature.
async function compressJson(request: Request, response: Response): Promise<Response> {
    const type = response.headers.get('content-type') || '';
    if (!type.includes('application/json') || response.headers.has('content-encoding') || response.status !== 200) {
        return response;
    }
    const accept = request.headers.get('accept-encoding') || '';
    const encoding = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
    if (!encoding) return response;

    const raw = Buffer.from(await response.arrayBuffer());
    if (raw.length < 1024) {
        return new Response(raw, { status: response.status, headers: response.headers });
    }
    const body = encoding === 'br'
        ? await brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
        : await gzip(raw, { level: 6 });
    const headers = new Headers(response.headers);
    headers.set('content-encoding', encoding);
    headers.set('content-length', body.length.toString());
    headers.append('vary', 'Accept-Encoding');
    return new Response(new Uint8Array(body), { status: response.status, headers });
}

export const handle: Handle = async ({ event, resolve }) => {
    const response = await resolve(event, {
        transformPageChunk: ({ html }) => {
            return html.replace(
                '<html lang="en">',
                `<html lang="en" class="bg-white">`
            );
        }
    });

    if (event.url.pathname.startsWith('/api/')) {
        return compressJson(event.request, response);
    }
    return response;
};
