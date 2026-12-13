<script lang="ts">
    import { createEventDispatcher, tick } from 'svelte';
    import { fade } from 'svelte/transition';
    import type { AlbumModel } from '$api';
    import { unfold } from '$lib/transitions';

    /** null while loading */
    export let albums: AlbumModel[] | null = null;
    /** browse: open an album; pick: choose the album to add the selection to */
    export let mode: 'browse' | 'pick' = 'browse';
    /** Number of selected photos (pick mode) */
    export let pickCount: number = 0;
    export let busy: boolean = false;

    const dispatch = createEventDispatcher<{ choose: AlbumModel; create: string; close: void }>();
    const fmt = new Intl.NumberFormat('sv-SE');

    let creating = false;
    let newName = '';
    let input: HTMLInputElement;

    const startCreating = async () => {
        creating = true;
        newName = '';
        await tick();
        input?.focus();
    };
    const submit = () => {
        const name = newName.trim();
        if (name && !busy) dispatch('create', name);
    };
    const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
            if (creating) creating = false;
            else dispatch('close');
        }
    };
    // No albums yet: go straight to naming the first one
    let autoStarted = false;
    $: if (albums && albums.length === 0 && !autoStarted) { autoStarted = true; startCreating(); }
    $: title = mode === 'pick'
        ? `Add ${fmt.format(pickCount)} ${pickCount === 1 ? 'photo' : 'photos'} to album`
        : 'Albums';
    const photosLabel = (n: number) => `${fmt.format(n)} ${n === 1 ? 'photo' : 'photos'}`;
</script>

<svelte:window on:keydown={onKey} />

<div class="backdrop" transition:fade={{ duration: 160 }} on:click={() => dispatch('close')} aria-hidden="true"></div>
<div class="sheet glass" role="dialog" aria-modal="true" aria-label={title}
    in:unfold out:unfold={{ out: true, duration: 220 }}>
    <header>
        <h2>{title}</h2>
        <button class="close" on:click={() => dispatch('close')} aria-label="Close"></button>
    </header>

    <div class="cards">
        {#if creating}
            <form class="card new editing" on:submit|preventDefault={submit}>
                <input bind:this={input} bind:value={newName} placeholder="Album name" maxlength="100"
                    aria-label="Album name" enterkeyhint="done" autocomplete="off">
                <div class="form-actions">
                    <button type="button" class="text-btn" on:click={() => creating = false}>Cancel</button>
                    <button type="submit" class="text-btn primary" disabled={!newName.trim() || busy}>
                        {mode === 'pick' ? 'Create and add' : 'Create'}
                    </button>
                </div>
            </form>
        {:else}
            <button class="card new" on:click={startCreating} disabled={busy}>
                <span class="cover plus" aria-hidden="true"></span>
                <span class="name">New album</span>
            </button>
        {/if}

        {#if albums === null}
            <div class="loading" aria-label="Loading albums"></div>
        {:else}
            {#each albums as album (album.id)}
                <button class="card" on:click={() => dispatch('choose', album)} disabled={busy}>
                    <span class="cover">
                        {#if album.coverGuid}
                            <img src="/api/photos/{album.coverGuid}/thumb" alt="" loading="lazy" draggable="false">
                        {:else}
                            <span class="empty-cover glass-icon" style="--icon: url('/album.svg')"></span>
                        {/if}
                    </span>
                    <span class="name">{album.name}</span>
                    <span class="count">{photosLabel(album.count)}</span>
                </button>
            {/each}
        {/if}
    </div>
    {#if albums && albums.length === 0 && !creating}
        <p class="hint">Albums group photos without moving or copying them. Select photos in the library and add them to an album.</p>
    {/if}
</div>

<style>
    .backdrop {
        position: fixed;
        inset: 0;
        z-index: 40;
        background: rgba(0, 0, 0, 0.45);
    }
    .sheet {
        position: fixed;
        z-index: 41;
        left: 50%;
        top: max(16px, calc(var(--safe-top, 0px) + 10px));
        transform: translateX(-50%);
        width: min(620px, calc(100vw - 24px));
        max-height: calc(100dvh - max(16px, calc(var(--safe-top, 0px) + 10px)) - max(96px, calc(env(safe-area-inset-bottom, 0px) + 86px)));
        display: flex;
        flex-direction: column;
        border-radius: 22px;
        overflow: hidden;
    }
    header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 10px 6px 18px;
    }
    h2 {
        margin: 0;
        font-size: 17px;
        font-weight: 600;
        line-height: 1.3;
    }
    .close {
        position: relative;
        width: 36px;
        height: 36px;
        border: none;
        border-radius: 50%;
        background: none;
    }
    .close:hover { background: var(--glass-hover); }
    .close::before, .close::after {
        content: '';
        position: absolute;
        left: 50%;
        top: 50%;
        width: 14px;
        height: 1.6px;
        background: var(--glass-fg);
    }
    .close::before { transform: translate(-50%, -50%) rotate(45deg); }
    .close::after { transform: translate(-50%, -50%) rotate(-45deg); }

    .cards {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
        gap: 14px 10px;
        padding: 8px 14px 18px;
        overflow-y: auto;
        overscroll-behavior: contain;
    }
    .card {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 2px;
        padding: 0;
        border: none;
        background: none;
        color: inherit;
        font: inherit;
        text-align: left;
        min-width: 0;
    }
    .card:disabled { opacity: 0.6; }
    .cover {
        position: relative;
        display: block;
        aspect-ratio: 1;
        border-radius: 12px;
        overflow: hidden;
        background: rgba(127, 127, 127, 0.16);
        margin-bottom: 6px;
        transition: transform 140ms var(--ease-out);
    }
    .card:not(:disabled):active .cover { transform: scale(0.96); }
    .cover img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
    }
    .empty-cover {
        position: absolute;
        inset: 32%;
    }
    .cover.plus::before, .cover.plus::after {
        content: '';
        position: absolute;
        left: 50%;
        top: 50%;
        width: 30%;
        height: 2px;
        border-radius: 1px;
        background: var(--glass-fg);
        transform: translate(-50%, -50%);
    }
    .cover.plus::after { transform: translate(-50%, -50%) rotate(90deg); }
    .card.new .cover { border: 1.5px dashed var(--glass-line); background: none; }
    .name {
        font-size: 14px;
        font-weight: 500;
        line-height: 1.25;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .count {
        font-size: 12px;
        color: var(--glass-muted);
        font-variant-numeric: tabular-nums;
    }

    .card.editing {
        grid-column: 1 / -1;
        gap: 10px;
        padding: 12px;
        border-radius: 14px;
        background: var(--glass-hover);
    }
    .card.editing input {
        width: 100%;
        height: 40px;
        padding: 0 12px;
        border: 1px solid var(--glass-line);
        border-radius: 10px;
        background: rgba(0, 0, 0, 0.25);
        color: var(--glass-fg);
        font-size: 16px; /* 16px keeps iOS from zooming in on focus */
        outline: none;
    }
    .card.editing input:focus { border-color: rgba(255, 255, 255, 0.4); }
    .form-actions {
        display: flex;
        justify-content: flex-end;
        gap: 6px;
    }
    .text-btn {
        height: 34px;
        padding: 0 14px;
        border: none;
        border-radius: 17px;
        background: none;
        color: var(--glass-fg);
        font-size: 14px;
        font-weight: 500;
    }
    .text-btn:hover { background: var(--glass-hover); }
    .text-btn.primary { background: #2f7cf6; color: #fff; }
    .text-btn.primary:disabled { opacity: 0.45; }

    .hint {
        margin: -6px 18px 18px;
        font-size: 13px;
        line-height: 1.45;
        color: var(--glass-muted);
    }
    .loading {
        grid-column: 1 / -1;
        justify-self: center;
        width: 24px;
        height: 24px;
        margin: 20px 0;
        border: 2px solid var(--glass-line);
        border-top-color: var(--glass-fg);
        border-radius: 50%;
        animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
</style>
