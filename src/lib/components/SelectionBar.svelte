<script lang="ts">
    import { createEventDispatcher } from 'svelte';
    import { unfold } from '$lib/transitions';

    export let count: number = 0;
    export let allFavorites: boolean = false;
    export let inTrash: boolean = false;
    export let canShare: boolean = false;
    export let busy: boolean = false;
    /** In an album: offer removing from it (instead of adding to an album) */
    export let inAlbum: boolean = false;

    const dispatch = createEventDispatcher<{ favorite: void; trash: void; download: void; share: void; cancel: void; addToAlbum: void; removeFromAlbum: void }>();
    const fmt = new Intl.NumberFormat('sv-SE');
</script>

<div class="selection-bar glass" role="toolbar" aria-label="Selected photos"
    in:unfold out:unfold={{ out: true, duration: 220 }}>
    <button class="icon-btn" on:click={() => dispatch('cancel')} aria-label="Stop selecting" title="Stop selecting (Esc)">
        <span class="close-glyph"></span>
    </button>
    <span class="count">{count === 0 ? 'Select photos' : `${fmt.format(count)} selected`}</span>
    <span class="divider" aria-hidden="true"></span>
    <button class="icon-btn" disabled={count === 0 || busy || inTrash} on:click={() => dispatch('favorite')}
        aria-label={allFavorites ? 'Remove from favorites' : 'Add to favorites'} title={allFavorites ? 'Remove from favorites' : 'Add to favorites'}>
        <span class="icon glass-icon" style="--icon: url('{allFavorites ? '/favorite-checked.svg' : '/favorite.svg'}')"
            class:keep-color={allFavorites}></span>
    </button>
    {#if inAlbum}
        <button class="icon-btn" disabled={count === 0 || busy} on:click={() => dispatch('removeFromAlbum')}
            aria-label="Remove from album" title="Remove from album">
            <span class="icon glass-icon" style="--icon: url('/album-remove.svg')"></span>
        </button>
    {:else if !inTrash}
        <button class="icon-btn" disabled={count === 0 || busy} on:click={() => dispatch('addToAlbum')}
            aria-label="Add to album" title="Add to album">
            <span class="icon glass-icon" style="--icon: url('/album-add.svg')"></span>
        </button>
    {/if}
    <button class="icon-btn" disabled={count === 0 || busy} on:click={() => dispatch('download')} aria-label="Download" title="Download">
        <span class="icon glass-icon" style="--icon: url('/download.svg')"></span>
    </button>
    {#if canShare}
        <button class="icon-btn" disabled={count === 0 || busy} on:click={() => dispatch('share')} aria-label="Share" title="Share">
            <span class="icon glass-icon" style="--icon: url('/share.svg')"></span>
        </button>
    {/if}
    <button class="icon-btn" disabled={count === 0 || busy} on:click={() => dispatch('trash')}
        aria-label={inTrash ? 'Restore from trash' : 'Move to trash'} title={inTrash ? 'Restore from trash' : 'Move to trash'}>
        <span class="icon glass-icon" style="--icon: url('{inTrash ? '/restore.svg' : '/deleted.svg'}')"></span>
    </button>
</div>

<style>
    .selection-bar {
        position: fixed;
        left: 50%;
        bottom: max(16px, calc(env(safe-area-inset-bottom, 0px) + 6px));
        transform: translateX(-50%);
        display: flex;
        align-items: center;
        gap: 2px;
        padding: 4px;
        border-radius: 26px;
        z-index: 3;
        white-space: nowrap;
    }

    .count {
        font-size: 15px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        padding: 0 10px 0 4px;
        min-width: 116px; /* fixed so the buttons do not move as the count changes */
        overflow: hidden;
        text-overflow: ellipsis;
    }
    /* Phones: room for the album button */
    @media (max-width: 420px) {
        .selection-bar { max-width: calc(100vw - 12px); }
        .count { min-width: 0; flex: 1 1 auto; font-size: 14px; padding-right: 6px; }
        .icon-btn { width: 42px; }
    }

    .divider {
        width: 1px;
        height: 24px;
        background: var(--glass-line);
        margin: 0 4px;
    }

    .icon-btn {
        width: 44px;
        height: 44px;
        border: none;
        border-radius: 22px;
        background: none;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background-color 140ms var(--ease-out), opacity 140ms var(--ease-out);
    }
    .icon-btn:hover:not(:disabled) { background: var(--glass-hover); }
    .icon-btn:active:not(:disabled) { background: var(--glass-active); }
    .icon-btn:disabled { opacity: 0.35; cursor: default; }

    .icon {
        width: 22px;
        height: 22px;
        background: var(--icon) no-repeat center / contain;
    }
    .icon.keep-color { filter: none; }

    .close-glyph {
        position: relative;
        width: 14px;
        height: 14px;
    }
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
</style>
