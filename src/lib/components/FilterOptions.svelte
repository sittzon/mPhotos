<script lang="ts">
    export let isShowingAll: boolean = false;
    export let isVideoFiltered: boolean = false;
    export let isFavoriteFiltered: boolean = false;
    export let isShortVideosFiltered: boolean = false;
    export let isLivePhotosFiltered: boolean = false;
    export let isPhotosFiltered: boolean = false;

    // The page listens for these window events and refetches with the new filter
    const send = (name: string) => dispatchEvent(new CustomEvent(name));

    $: options = [
        { label: 'Show all', checked: isShowingAll, event: 'showAll', disabled: isShowingAll },
        { label: 'Photos', checked: isPhotosFiltered, event: 'togglePhotos' },
        { label: 'Live photos', checked: isLivePhotosFiltered, event: 'toggleLivePhotos' },
        { label: 'Videos', checked: isVideoFiltered, event: 'toggleVideos' },
        { label: 'Short videos', checked: isShortVideosFiltered, event: 'toggleShortVideos' },
        { label: 'Favorites', checked: isFavoriteFiltered, event: 'toggleFavorites' },
    ];
</script>

<div class="filters" role="group" aria-label="Filter">
    {#each options as { label, checked, event, disabled }}
        <button class="filter-row" role="menuitemcheckbox" aria-checked={checked} disabled={disabled}
            on:click={() => send(event)}>
            <span class="box" class:checked></span>
            {label}
        </button>
    {/each}
</div>

<style>
    .filters {
        padding: 2px 0 4px 32px;
    }

    .filter-row {
        display: flex;
        align-items: center;
        gap: 10px;
        width: calc(100% - 4px);
        padding: 6px 10px;
        border: none;
        border-radius: 10px;
        background: none;
        color: var(--glass-fg);
        font-size: 14px;
        text-align: left;
        cursor: pointer;
        transition: background-color 120ms var(--ease-out);
    }
    .filter-row:hover:not(:disabled) { background: var(--glass-hover); }
    .filter-row:disabled { cursor: default; }

    .box {
        position: relative;
        flex: none;
        width: 16px;
        height: 16px;
        border-radius: 5px;
        border: 1.5px solid var(--glass-muted);
        transition: background-color 140ms var(--ease-out), border-color 140ms var(--ease-out);
    }
    .box.checked {
        background: var(--glass-fg);
        border-color: var(--glass-fg);
    }
    /* Check mark drawn in the box, scales in when checked */
    .box::after {
        content: '';
        position: absolute;
        left: 4px;
        top: 1.5px;
        width: 5px;
        height: 8px;
        border-right: 2px solid #1c1c20;
        border-bottom: 2px solid #1c1c20;
        transform: rotate(45deg) scale(0);
        transition: transform 140ms var(--ease-out);
    }
    .box.checked::after { transform: rotate(45deg) scale(1); }
</style>
