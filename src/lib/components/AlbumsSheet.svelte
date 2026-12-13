<script lang="ts">
    import { createEventDispatcher, tick } from 'svelte';
    import { fade } from 'svelte/transition';
    import type { AlbumModel, AlbumSuggestion } from '$api';
    import { unfold } from '$lib/transitions';

    /** null while loading */
    export let albums: AlbumModel[] | null = null;
    /** browse: open an album; pick: choose the album to add the selection to */
    export let mode: 'browse' | 'pick' = 'browse';
    /** Number of selected photos (pick mode) */
    export let pickCount: number = 0;
    export let busy: boolean = false;
    /** Folders offered as albums (browse mode); null while loading */
    export let suggestions: AlbumSuggestion[] | null = null;

    const dispatch = createEventDispatcher<{
        choose: AlbumModel; create: string; close: void;
        acceptSuggestions: string[]; dismissSuggestion: string;
    }>();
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
            else if (page === 'suggestions') page = 'albums';
            else dispatch('close');
        }
    };
    // Adding photos and no albums yet: go straight to naming the first one
    let autoStarted = false;
    $: if (mode === 'pick' && albums && albums.length === 0 && !autoStarted) { autoStarted = true; startCreating(); }

    // --- Suggestions from folders: nothing is created until the user picks them ---
    let page: 'albums' | 'suggestions' = 'albums';
    let chosen = new Set<string>();
    $: if (suggestions) chosen = new Set([...chosen].filter(f => suggestions!.some(s => s.folder === f)));
    $: if (page === 'suggestions' && suggestions && suggestions.length === 0) page = 'albums';
    const toggleChosen = (folder: string) => {
        const next = new Set(chosen);
        if (next.has(folder)) next.delete(folder); else next.add(folder);
        chosen = next;
    };
    $: allChosen = !!suggestions && suggestions.length > 0 && chosen.size === suggestions.length;
    const toggleAll = () => {
        chosen = allChosen || !suggestions ? new Set() : new Set(suggestions.map(s => s.folder));
    };
    const acceptChosen = () => {
        if (chosen.size && !busy) dispatch('acceptSuggestions', [...chosen]);
    };

    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthYear = (d: string) => `${MONTHS[Number(d.substring(5, 7)) - 1] ?? ''} ${d.substring(0, 4)}`;
    const dateRange = (from: string, to: string): string => {
        if (!from) return '';
        if (from.substring(0, 7) === to.substring(0, 7)) return monthYear(from);
        if (from.substring(0, 4) === to.substring(0, 4)) return `${MONTHS[Number(from.substring(5, 7)) - 1]} – ${monthYear(to)}`;
        return `${monthYear(from)} – ${monthYear(to)}`;
    };

    $: title = mode === 'pick'
        ? `Add ${fmt.format(pickCount)} ${pickCount === 1 ? 'photo' : 'photos'} to album`
        : page === 'suggestions' ? 'Albums from your folders' : 'Albums';
    const photosLabel = (n: number) => `${fmt.format(n)} ${n === 1 ? 'photo' : 'photos'}`;
</script>

<svelte:window on:keydown={onKey} />

<div class="backdrop" transition:fade={{ duration: 160 }} on:click={() => dispatch('close')} aria-hidden="true"></div>
<div class="sheet glass" role="dialog" aria-modal="true" aria-label={title}
    in:unfold out:unfold={{ out: true, duration: 220 }}>
    <header>
        {#if page === 'suggestions'}
            <button class="back" on:click={() => page = 'albums'} aria-label="Back to albums"></button>
        {/if}
        <h2>{title}</h2>
        <button class="close" on:click={() => dispatch('close')} aria-label="Close"></button>
    </header>

    {#if page === 'suggestions' && suggestions}
        <p class="intro">These folders look like events. Pick the ones you want as albums. Nothing is created until you tap Create, and your folders and files are not changed.</p>
        <div class="suggest-tools">
            <button class="text-btn" on:click={toggleAll}>{allChosen ? 'Select none' : 'Select all'}</button>
            <span class="count">{fmt.format(suggestions.length)} {suggestions.length === 1 ? 'folder' : 'folders'}</span>
        </div>
        <ul class="suggestions">
            {#each suggestions as s (s.folder)}
                <li class:chosen={chosen.has(s.folder)}>
                    <button class="suggestion" on:click={() => toggleChosen(s.folder)} disabled={busy}
                        role="checkbox" aria-checked={chosen.has(s.folder)}>
                        <span class="check" aria-hidden="true"></span>
                        <img class="mini" src="/api/photos/{s.coverGuid}/thumb?s=s" alt="" loading="lazy" draggable="false">
                        <span class="text">
                            <span class="name">{s.name}</span>
                            <span class="count">{photosLabel(s.count)}{s.from ? ` · ${dateRange(s.from, s.to)}` : ''}</span>
                            <span class="folder">{s.folder}</span>
                        </span>
                    </button>
                    <button class="dismiss" on:click={() => dispatch('dismissSuggestion', s.folder)} disabled={busy}
                        aria-label="Don't suggest {s.name} again" title="Don't suggest again"></button>
                </li>
            {/each}
        </ul>
        <div class="suggest-footer">
            <button class="text-btn" on:click={() => page = 'albums'}>Not now</button>
            <button class="text-btn primary" on:click={acceptChosen} disabled={chosen.size === 0 || busy}>
                {chosen.size === 0 ? 'Create albums' : `Create ${fmt.format(chosen.size)} ${chosen.size === 1 ? 'album' : 'albums'}`}
            </button>
        </div>
    {:else}
    {#if mode === 'browse' && suggestions && suggestions.length > 0}
        <button class="suggest-entry" on:click={() => page = 'suggestions'}>
            <span class="entry-icon glass-icon" style="--icon: url('/album-add.svg')"></span>
            <span class="text">
                <span class="name">Albums from your folders</span>
                <span class="count">{fmt.format(suggestions.length)} {suggestions.length === 1 ? 'folder looks' : 'folders look'} like events. Review them before anything is created.</span>
            </span>
            <span class="chevron" aria-hidden="true"></span>
        </button>
    {/if}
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
    .close:hover, .back:hover { background: var(--glass-hover); }
    .back {
        position: relative;
        width: 36px;
        height: 36px;
        margin: 0 2px 0 -10px;
        border: none;
        border-radius: 50%;
        background: none;
        flex: 0 0 auto;
    }
    .back::before {
        content: '';
        position: absolute;
        left: 15px;
        top: 13px;
        width: 10px;
        height: 10px;
        border: solid var(--glass-fg);
        border-width: 0 0 1.6px 1.6px;
        transform: rotate(45deg);
    }
    header h2 { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

    .suggest-entry {
        display: flex;
        align-items: center;
        gap: 12px;
        margin: 4px 14px 6px;
        padding: 12px 12px 12px 14px;
        border: 1px solid var(--glass-line);
        border-radius: 14px;
        background: var(--glass-hover);
        color: inherit;
        font: inherit;
        text-align: left;
    }
    .suggest-entry:hover { background: var(--glass-active); }
    .entry-icon {
        flex: 0 0 auto;
        width: 26px;
        height: 26px;
        background: var(--icon) no-repeat center / contain;
    }
    .suggest-entry .text, .suggestion .text {
        display: flex;
        flex-direction: column;
        min-width: 0;
        flex: 1 1 auto;
    }
    .chevron {
        flex: 0 0 auto;
        width: 8px;
        height: 8px;
        margin-right: 4px;
        border: solid var(--glass-muted);
        border-width: 1.6px 1.6px 0 0;
        transform: rotate(45deg);
    }

    .intro {
        margin: 0 18px 8px;
        font-size: 13px;
        line-height: 1.45;
        color: var(--glass-muted);
    }
    .suggest-tools {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 14px 4px 8px;
    }
    .suggestions {
        list-style: none;
        margin: 0;
        padding: 0 8px;
        overflow-y: auto;
        overscroll-behavior: contain;
        flex: 1 1 auto;
        min-height: 0;
    }
    .suggestions li {
        display: flex;
        align-items: center;
        border-radius: 12px;
    }
    .suggestions li.chosen { background: rgba(47, 124, 246, 0.16); }
    .suggestion {
        display: flex;
        align-items: center;
        gap: 12px;
        flex: 1 1 auto;
        min-width: 0;
        padding: 8px 6px 8px 8px;
        border: none;
        background: none;
        color: inherit;
        font: inherit;
        text-align: left;
    }
    .suggestion .check {
        flex: 0 0 auto;
        position: relative;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        border: 1.5px solid var(--glass-muted);
        transition: background-color 120ms var(--ease-out), border-color 120ms var(--ease-out);
    }
    .chosen .suggestion .check { background: #2f7cf6; border-color: #fff; }
    .chosen .suggestion .check::after {
        content: '';
        position: absolute;
        left: 6.5px;
        top: 3px;
        width: 5px;
        height: 10px;
        border: solid #fff;
        border-width: 0 2px 2px 0;
        transform: rotate(45deg);
    }
    .mini {
        flex: 0 0 auto;
        width: 52px;
        height: 52px;
        border-radius: 9px;
        object-fit: cover;
        background: rgba(127, 127, 127, 0.16);
    }
    .folder {
        font-size: 11px;
        color: var(--glass-muted);
        opacity: 0.8;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .dismiss {
        position: relative;
        flex: 0 0 auto;
        width: 40px;
        height: 40px;
        margin-right: 2px;
        border: none;
        border-radius: 50%;
        background: none;
    }
    .dismiss:hover { background: var(--glass-hover); }
    .dismiss::before, .dismiss::after {
        content: '';
        position: absolute;
        left: 50%;
        top: 50%;
        width: 11px;
        height: 1.5px;
        background: var(--glass-muted);
    }
    .dismiss::before { transform: translate(-50%, -50%) rotate(45deg); }
    .dismiss::after { transform: translate(-50%, -50%) rotate(-45deg); }
    .suggest-footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        padding: 10px 14px 14px;
        border-top: 1px solid var(--glass-line);
    }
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
