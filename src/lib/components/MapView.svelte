<script lang="ts">
    import { onMount, onDestroy, createEventDispatcher } from 'svelte';
    import { fade } from 'svelte/transition';
    import type { PlaceCluster } from '$api';
    import { fetchPlaces } from '$lib/client/api';
    import 'leaflet/dist/leaflet.css';

    /** Area to open on (south, west, north, east); null fits all photos */
    export let initialBbox: [number, number, number, number] | null = null;
    /** The grid's type/favorite filters as query params (e.g. "types=photo,live&fav=1") */
    export let filters: string = '';

    const dispatch = createEventDispatcher<{ close: void; showArea: [number, number, number, number] }>();
    const fmt = new Intl.NumberFormat('sv-SE');

    let container: HTMLDivElement;
    let map: import('leaflet').Map | null = null;
    let L: typeof import('leaflet') | null = null;
    let markers: import('leaflet').LayerGroup | null = null;
    let total = 0;
    let loading = true;
    let failed = false;
    let requestId = 0;

    const bboxString = (b: import('leaflet').LatLngBounds) => {
        const sw = b.getSouthWest().wrap();
        const ne = b.getNorthEast().wrap();
        // A view wider than the world covers every longitude
        const wide = b.getEast() - b.getWest() >= 360;
        return [sw.lat, wide ? -180 : sw.lng, ne.lat, wide ? 180 : ne.lng].map(n => n.toFixed(5)).join(',');
    };

    async function refresh() {
        if (!map || !L || !markers) return;
        const id = ++requestId;
        loading = true;
        try {
            const data = await fetchPlaces(bboxString(map.getBounds()), map.getZoom(), filters);
            if (id !== requestId) return;
            failed = false;
            total = data.total;
            draw(data.clusters);
        } catch {
            if (id === requestId) failed = true;
        } finally {
            if (id === requestId) loading = false;
        }
    }

    function draw(clusters: PlaceCluster[]) {
        if (!map || !L || !markers) return;
        markers.clearLayers();
        for (const c of clusters) {
            const size = c.count > 999 ? 64 : c.count > 99 ? 58 : c.count > 1 ? 52 : 46;
            const icon = L.divIcon({
                className: 'place-marker',
                iconSize: [size, size],
                iconAnchor: [size / 2, size / 2],
                html: `<div class="place-photo" style="background-image:url('/api/photos/${c.guid}/thumb?s=s')"></div>`
                    + (c.count > 1 ? `<span class="place-count">${c.count > 9999 ? Math.round(c.count / 1000) + 'k' : c.count}</span>` : '')
            });
            const marker = L.marker([c.lat, c.lon], { icon, keyboard: true, title: `${c.count} photos` });
            marker.on('click', () => {
                if (!map) return;
                // Zoom in on a group; a single spot (or the closest zoom) shows its photos
                if (c.count > 1 && map.getZoom() < 16) {
                    map.flyTo([c.lat, c.lon], Math.min(map.getZoom() + 3, 17), { duration: 0.35 });
                } else {
                    const d = 0.0005;
                    dispatch('showArea', [c.lat - d, c.lon - d, c.lat + d, c.lon + d]);
                }
            });
            markers.addLayer(marker);
        }
    }

    function showThisArea() {
        if (!map) return;
        const b = map.getBounds();
        dispatch('showArea', [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()]);
    }

    let debounce: ReturnType<typeof setTimeout> | null = null;
    const onMove = () => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(refresh, 150);
    };

    const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') dispatch('close');
    };

    onMount(async () => {
        L = await import('leaflet');
        map = L.map(container, {
            zoomControl: false,
            attributionControl: true,
            worldCopyJump: true,
            minZoom: 2,
            maxZoom: 18
        });
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
        }).addTo(map);
        L.control.zoom({ position: 'bottomright' }).addTo(map);
        markers = L.layerGroup().addTo(map);
        map.on('moveend', onMove);

        if (initialBbox) {
            map.fitBounds([[initialBbox[0], initialBbox[1]], [initialBbox[2], initialBbox[3]]], { animate: false });
        } else {
            // Fit to where the photos are
            map.setView([30, 10], 2, { animate: false });
            try {
                const all = await fetchPlaces('-90,-180,90,180', 2, filters);
                total = all.total;
                if (all.bounds) {
                    const [s, w, n, e] = all.bounds;
                    map.fitBounds(L.latLngBounds([s, w], [n, e]).pad(0.1), { animate: false, maxZoom: 12 });
                }
            } catch {
                failed = true;
            }
        }
        refresh();
        window.addEventListener('keydown', onKey);
    });

    onDestroy(() => {
        if (debounce) clearTimeout(debounce);
        window.removeEventListener('keydown', onKey);
        map?.remove();
    });
</script>

<div class="map-view" transition:fade={{ duration: 180 }} role="dialog" aria-label="Photos on a map">
    <div class="map" bind:this={container}></div>

    <div class="top glass">
        <span class="title">Places</span>
        <span class="count">
            {#if failed}Could not load places{:else if loading && total === 0}Loading…{:else}{fmt.format(total)} {total === 1 ? 'photo' : 'photos'} here{/if}
        </span>
    </div>
    <button class="close glass" on:click={() => dispatch('close')} aria-label="Close map"><span class="close-glyph"></span></button>

    <button class="show glass" disabled={total === 0} on:click={showThisArea}>
        Show {fmt.format(total)} {total === 1 ? 'photo' : 'photos'}
    </button>
</div>

<style>
    .map-view {
        position: fixed;
        inset: 0;
        z-index: 20;
        background: #1b1b1e;
    }
    .map {
        position: absolute;
        inset: 0;
        background: #1b1b1e;
    }

    .top {
        position: absolute;
        top: max(14px, env(safe-area-inset-top, 0px));
        left: 50%;
        transform: translateX(-50%);
        z-index: 1000;
        display: inline-flex;
        align-items: baseline;
        gap: 8px;
        height: 40px;
        line-height: 38px;
        padding: 0 16px;
        border-radius: 20px;
        white-space: nowrap;
    }
    .title { font-weight: 600; font-size: 15px; }
    .count { color: var(--glass-muted); font-size: 13px; font-variant-numeric: tabular-nums; }

    .close {
        position: absolute;
        top: max(14px, env(safe-area-inset-top, 0px));
        right: 14px;
        z-index: 1000;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
    }
    .close-glyph { position: relative; width: 14px; height: 14px; }
    .close-glyph::before, .close-glyph::after {
        content: '';
        position: absolute;
        left: 50%;
        top: 50%;
        width: 16px;
        height: 1.75px;
        border-radius: 1px;
        background: var(--glass-fg);
    }
    .close-glyph::before { transform: translate(-50%, -50%) rotate(45deg); }
    .close-glyph::after { transform: translate(-50%, -50%) rotate(-45deg); }

    .show {
        position: absolute;
        left: 50%;
        bottom: max(84px, calc(env(safe-area-inset-bottom, 0px) + 74px));
        transform: translateX(-50%);
        z-index: 1000;
        height: 44px;
        padding: 0 20px;
        border-radius: 22px;
        font-size: 15px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
        transition: background-color 140ms var(--ease-out), opacity 140ms var(--ease-out);
    }
    .show:hover:not(:disabled) { background: var(--glass-bg-strong); }
    .show:disabled { opacity: 0.5; cursor: default; }

    /* Leaflet markers are created outside Svelte, so their styles are global */
    :global(.place-marker) {
        border-radius: 12px;
        box-shadow: 0 0 0 2px #fff, 0 4px 14px rgba(0, 0, 0, 0.35);
        background: #333;
        transition: transform 140ms var(--ease-out);
    }
    :global(.place-marker:hover) { transform: scale(1.06); z-index: 1000 !important; }
    :global(.place-photo) {
        width: 100%;
        height: 100%;
        border-radius: 12px;
        background-size: cover;
        background-position: center;
    }
    :global(.place-count) {
        position: absolute;
        top: -8px;
        right: -8px;
        min-width: 22px;
        height: 22px;
        padding: 0 6px;
        border-radius: 11px;
        background: #2f7cf6;
        color: #fff;
        font: 600 12px/22px var(--font-ui);
        text-align: center;
        font-variant-numeric: tabular-nums;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
    }
    :global(.map-view .leaflet-control-zoom) {
        margin-bottom: max(84px, calc(env(safe-area-inset-bottom, 0px) + 74px)) !important;
        border: none !important;
        border-radius: 12px !important;
        overflow: hidden;
        box-shadow: var(--glass-shadow) !important;
    }
    :global(.map-view .leaflet-control-zoom a) {
        background: var(--glass-bg-strong) !important;
        color: var(--glass-fg) !important;
        border-color: var(--glass-line) !important;
    }
    :global(.map-view .leaflet-control-attribution) {
        background: rgba(28, 28, 32, 0.6) !important;
        color: var(--glass-muted) !important;
        font-family: var(--font-ui);
    }
    :global(.map-view .leaflet-control-attribution a) { color: var(--glass-fg) !important; }
</style>
