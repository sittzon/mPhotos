<script lang="ts">
    import { createEventDispatcher, onMount, onDestroy } from 'svelte';
    import type { PhotoModel } from '$api';
    import { unfold } from '$lib/transitions';
    import { placeholderUrl, placeholderColor, placeholderVersion } from '$lib/client/placeholder';

    /** Photos from this day in earlier years (empty hides the chip) */
    export let onThisDay: PhotoModel[] = [];
    /** Active extra filters, each shown as a removable chip */
    export let areaActive: boolean = false;
    export let camera: string | null = null;
    /** Name of the album being shown, with its actions in a menu */
    export let albumName: string | null = null;
    export let closeFromParent: boolean = false;

    const dispatch = createEventDispatcher<{
        open: { photos: PhotoModel[]; index: number };
        clearArea: void;
        clearCamera: void;
        editArea: void;
        leaveAlbum: void;
        downloadAlbum: void;
        renameAlbum: void;
        deleteAlbum: void;
    }>();

    let open = false;
    let albumMenu = false;
    let root: HTMLElement;
    $: if (closeFromParent) { open = false; albumMenu = false; }
    $: if (!albumName) albumMenu = false;
    const albumAction = (action: 'downloadAlbum' | 'renameAlbum' | 'deleteAlbum') => {
        albumMenu = false;
        dispatch(action);
    };

    // Group by year, newest first: "1 year ago", "2 years ago", ...
    $: thisYear = new Date().getFullYear();
    $: groups = Object.entries(
        onThisDay.reduce((acc, p, i) => {
            const year = Number(p.dateTaken.substring(0, 4));
            (acc[year] ??= []).push({ photo: p, index: i });
            return acc;
        }, {} as Record<number, { photo: PhotoModel; index: number }[]>)
    ).map(([year, items]) => ({ year: Number(year), items })).sort((a, b) => b.year - a.year);

    const yearsAgo = (year: number) => {
        const n = thisYear - year;
        return n === 1 ? '1 year ago' : `${n} years ago`;
    };

    const onDocClick = (e: MouseEvent) => {
        if ((open || albumMenu) && root && !root.contains(e.target as Node)) { open = false; albumMenu = false; }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { open = false; albumMenu = false; } };
    onMount(() => {
        document.addEventListener('click', onDocClick, true);
        window.addEventListener('keydown', onKey);
    });
    onDestroy(() => {
        if (typeof document === 'undefined') return;
        document.removeEventListener('click', onDocClick, true);
        window.removeEventListener('keydown', onKey);
    });
</script>

{#if onThisDay.length > 0 || areaActive || camera || albumName}
<div class="chips" bind:this={root}>
    <div class="chip-row">
        {#if albumName}
            <span class="chip glass removable" class:open={albumMenu}>
                <button class="chip-main album-name" aria-expanded={albumMenu} aria-haspopup="menu"
                    on:click={() => { albumMenu = !albumMenu; open = false; }} title="Album actions">
                    <span class="chip-icon glass-icon" style="--icon: url('/album.svg')"></span>
                    <span class="album-label">{albumName}</span>
                    <span class="caret" aria-hidden="true"></span>
                </button>
                <button class="chip-clear" on:click={() => dispatch('leaveAlbum')} aria-label="Close album"></button>
            </span>
        {/if}
        {#if onThisDay.length > 0}
            <button class="chip glass" class:open aria-expanded={open} on:click={() => open = !open}>
                <span class="chip-icon glass-icon" style="--icon: url('/calendar.svg')"></span>
                On this day
                <span class="muted">{onThisDay.length}</span>
            </button>
        {/if}
        {#if areaActive}
            <span class="chip glass removable">
                <button class="chip-main" on:click={() => dispatch('editArea')} title="Change area on the map">
                    <span class="chip-icon glass-icon" style="--icon: url('/map.svg')"></span>
                    Area on map
                </button>
                <button class="chip-clear" on:click={() => dispatch('clearArea')} aria-label="Remove area filter"></button>
            </span>
        {/if}
        {#if camera}
            <span class="chip glass removable">
                <span class="chip-main static">{camera}</span>
                <button class="chip-clear" on:click={() => dispatch('clearCamera')} aria-label="Remove camera filter"></button>
            </span>
        {/if}
    </div>

    {#if albumMenu}
        <div class="menu glass" role="menu" in:unfold out:unfold={{ out: true, duration: 200 }}>
            <button role="menuitem" on:click={() => albumAction('downloadAlbum')}>
                <span class="chip-icon glass-icon" style="--icon: url('/download.svg')"></span>Download album
            </button>
            <button role="menuitem" on:click={() => albumAction('renameAlbum')}>
                <span class="chip-icon glass-icon" style="--icon: url('/album.svg')"></span>Rename album
            </button>
            <button role="menuitem" class="danger" on:click={() => albumAction('deleteAlbum')}>
                <span class="chip-icon glass-icon" style="--icon: url('/deleted.svg')"></span>Delete album
            </button>
        </div>
    {/if}

    {#if open}
        <div class="panel glass" in:unfold out:unfold={{ out: true, duration: 220 }}>
            {#each groups as group}
                <div class="group">
                    <div class="group-title">{yearsAgo(group.year)} <span class="muted">{group.year}</span></div>
                    <div class="strip">
                        {#each group.items as { photo, index } (photo.guid)}
                            {@const ph = placeholderUrl(photo.thumbhash, $placeholderVersion)}
                            {@const bg = placeholderColor(photo.thumbhash)}
                            <button class="thumb" style="{bg ? `background-color: ${bg};` : ''}{ph ? `background-image: url(${ph});` : ''}"
                                on:click={() => { open = false; dispatch('open', { photos: onThisDay, index }); }}
                                aria-label={photo.dateTaken}>
                                <img src="/api/photos/{photo.type === 'live-photo-video' ? photo.referenceGuid : photo.guid}/thumb?s=s" alt="" loading="lazy">
                            </button>
                        {/each}
                    </div>
                </div>
            {/each}
        </div>
    {/if}
</div>
{/if}

<style>
    .chips {
        position: fixed;
        top: calc(max(16px, calc(var(--safe-top, 0px) + 10px)) + 48px);
        left: 12px;
        z-index: 2;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 8px;
        max-width: calc(100vw - 24px);
    }
    .chip-row {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
    }

    .chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 32px;
        padding: 0 12px 0 10px;
        border-radius: 16px;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
        transition: background-color 140ms var(--ease-out);
    }
    .chip:hover, .chip.open { background: var(--glass-bg-strong); }
    .chip.removable { padding: 0; gap: 0; cursor: default; }
    .chip-main {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 100%;
        padding: 0 4px 0 10px;
        border: none;
        background: none;
        color: inherit;
        font: inherit;
        cursor: pointer;
    }
    .chip-main.static { cursor: default; padding-left: 12px; }
    .chip-clear {
        position: relative;
        width: 30px;
        height: 100%;
        border: none;
        background: none;
        cursor: pointer;
        border-radius: 0 16px 16px 0;
    }
    .chip-clear:hover { background: var(--glass-hover); }
    .chip-clear::before, .chip-clear::after {
        content: '';
        position: absolute;
        left: 50%;
        top: 50%;
        width: 10px;
        height: 1.5px;
        background: var(--glass-muted);
    }
    .chip-clear::before { transform: translate(-60%, -50%) rotate(45deg); }
    .chip-clear::after { transform: translate(-60%, -50%) rotate(-45deg); }

    .chip-icon {
        width: 15px;
        height: 15px;
        background: var(--icon) no-repeat center / contain;
    }
    .muted { color: var(--glass-muted); font-variant-numeric: tabular-nums; }
    .album-label {
        max-width: min(46vw, 260px);
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .caret {
        width: 6px;
        height: 6px;
        margin: 0 2px 2px 2px;
        border: solid var(--glass-muted);
        border-width: 0 1.5px 1.5px 0;
        transform: rotate(45deg);
        transition: transform 160ms var(--ease-out);
    }
    .chip.open .caret { transform: translateY(2px) rotate(-135deg); }
    .menu {
        display: flex;
        flex-direction: column;
        min-width: 200px;
        padding: 6px;
        border-radius: 14px;
    }
    .menu button {
        display: flex;
        align-items: center;
        gap: 10px;
        height: 40px;
        padding: 0 12px;
        border: none;
        border-radius: 9px;
        background: none;
        color: inherit;
        font: inherit;
        font-size: 14px;
        text-align: left;
    }
    .menu button:hover { background: var(--glass-hover); }
    .menu .chip-icon { width: 17px; height: 17px; }
    .menu .danger { color: #ff6b6b; }

    .panel {
        width: min(440px, calc(100vw - 24px));
        max-height: min(60vh, 520px);
        overflow-y: auto;
        border-radius: 16px;
        padding: 10px 0 12px;
    }
    .group + .group { margin-top: 8px; }
    .group-title {
        font-size: 13px;
        font-weight: 600;
        padding: 2px 14px 6px;
    }
    .strip {
        display: flex;
        gap: 4px;
        overflow-x: auto;
        padding: 0 14px;
        scrollbar-width: none;
    }
    .strip::-webkit-scrollbar { display: none; }
    .thumb {
        flex: 0 0 auto;
        width: 84px;
        height: 84px;
        padding: 0;
        border: none;
        border-radius: 8px;
        overflow: hidden;
        background: rgba(127,127,127,0.2) center / cover;
        cursor: pointer;
        transition: transform 140ms var(--ease-out);
    }
    .thumb:active { transform: scale(0.95); }
    .thumb img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
    }
</style>
