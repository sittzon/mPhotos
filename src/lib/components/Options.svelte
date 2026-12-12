<script lang="ts">
    import { onMount, onDestroy } from 'svelte';
    import { slide } from 'svelte/transition';
    import { cubicOut } from 'svelte/easing';
    import FilterOptions from './FilterOptions.svelte';
    import { unfold } from '$lib/transitions';
    import { fetchCameras } from '$lib/client/api';

    export let currentChunkSize: number = 5;
    export let minChunkSize: number = 3;
    export let maxChunkSize: number = 12;
    export let orderCallback: (latestFirst: boolean) => void = () => {};
    export let zoomInCallback: () => void = () => {};
    export let zoomOutCallback: () => void = () => {};
    export let toggleSquareProportionsCallback: () => void = () => {};
    export let playLivePhotos: boolean = true;
    export let togglePlayLivePhotosCallback: () => void = () => {};
    export let isVideoFiltered: boolean = false;
    export let isFavoriteFiltered: boolean = false;
    export let isShowingAll: boolean = false;
    export let closeFromParent: boolean = false;
    export let arePhotosSquare: boolean = false;
    export let isShortVideosFiltered: boolean = false;
    export let isLivePhotosFiltered: boolean = false;
    export let isPhotosFiltered: boolean = false;
    export let camera: string | null = null;
    export let cameraCallback: (camera: string | null) => void = () => {};
    export let selectCallback: () => void = () => {};

    let container: HTMLElement;
    let isOpen: boolean = false;
    let isFilterOpen: boolean = false;
    let isCameraOpen: boolean = false;
    let cameras: { camera: string; count: number }[] | null = null;
    const fmt = new Intl.NumberFormat('sv-SE');

    const toggleCameras = async () => {
        isCameraOpen = !isCameraOpen;
        // Cameras are read in the background after indexing, so refresh each time
        if (isCameraOpen) cameras = await fetchCameras();
    };
    let isSortedByLatest: boolean = true;
    $: isMaxChunkSize = currentChunkSize >= maxChunkSize;
    $: isMinChunkSize = currentChunkSize <= minChunkSize;
    $: activeFilterCount = [isPhotosFiltered, isLivePhotosFiltered, isVideoFiltered, isShortVideosFiltered, isFavoriteFiltered]
        .filter(Boolean).length;
    $: filterSummary = isShowingAll ? 'All' : `${activeFilterCount} on`;

    $: if (closeFromParent) close();

    const close = () => {
        isOpen = false;
        isFilterOpen = false;
        isCameraOpen = false;
    };

    const toggle = () => {
        isOpen = !isOpen;
        if (!isOpen) { isFilterOpen = false; isCameraOpen = false; }
    };

    // Close on a click outside the menu, or on Escape
    const handleDocumentClick = (e: Event) => {
        if (isOpen && container && !container.contains(e.target as Node)) close();
    };
    const handleKeydown = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && isOpen) close();
    };

    onMount(() => {
        document.addEventListener('click', handleDocumentClick);
        document.addEventListener('keydown', handleKeydown);
    });
    onDestroy(() => {
        if (typeof document === 'undefined') return;
        document.removeEventListener('click', handleDocumentClick);
        document.removeEventListener('keydown', handleKeydown);
    });

    const sort = (latestFirst: boolean) => {
        if (isSortedByLatest === latestFirst) return;
        isSortedByLatest = latestFirst;
        // The actual sorting happens on the server (ranges are served in this order)
        orderCallback(latestFirst);
    };
</script>

<div id="options" bind:this={container}>
    <button class="toggle glass" class:open={isOpen} on:click={toggle}
        aria-label={isOpen ? 'Close menu' : 'Open menu'} aria-expanded={isOpen}>
        <span class="bar"></span>
        <span class="bar"></span>
        <span class="bar"></span>
    </button>

    {#if isOpen}
        <div class="menu glass" in:unfold out:unfold={{ out: true, duration: 220 }} role="menu">
            <div class="group">
                <button class="item" role="menuitem" on:click={() => { close(); selectCallback(); }}>
                    <span class="icon glass-icon" style="--icon: url('/select.svg')"></span>Select photos
                </button>
            </div>
            <div class="group">
                <button class="item" role="menuitem" disabled={isMinChunkSize} on:click={zoomInCallback}>
                    <span class="icon glass-icon" style="--icon: url('/zoom-in.svg')"></span>Zoom in
                </button>
                <button class="item" role="menuitem" disabled={isMaxChunkSize} on:click={zoomOutCallback}>
                    <span class="icon glass-icon" style="--icon: url('/zoom-out.svg')"></span>Zoom out
                </button>
            </div>
            <div class="group">
                <button class="item" role="menuitemradio" aria-checked={isSortedByLatest} on:click={() => sort(true)}>
                    <span class="icon glass-icon" style="--icon: url('/sort-latest.svg')"></span>Newest first
                    {#if isSortedByLatest}<span class="check" aria-hidden="true"></span>{/if}
                </button>
                <button class="item" role="menuitemradio" aria-checked={!isSortedByLatest} on:click={() => sort(false)}>
                    <span class="icon glass-icon" style="--icon: url('/sort-earliest.svg')"></span>Oldest first
                    {#if !isSortedByLatest}<span class="check" aria-hidden="true"></span>{/if}
                </button>
            </div>
            <div class="group">
                <button class="item" role="menuitemcheckbox" aria-checked={arePhotosSquare} on:click={toggleSquareProportionsCallback}>
                    <span class="icon glass-icon" style="--icon: url('/aspect-ratio.svg')"></span>Square thumbnails
                    {#if arePhotosSquare}<span class="check" aria-hidden="true"></span>{/if}
                </button>
                <button class="item" role="menuitemcheckbox" aria-checked={playLivePhotos} on:click={togglePlayLivePhotosCallback}>
                    <span class="icon glass-icon" style="--icon: url('/{playLivePhotos ? 'video' : 'video-off'}.svg')"></span>Play live photos
                    {#if playLivePhotos}<span class="check" aria-hidden="true"></span>{/if}
                </button>
            </div>
            <div class="group">
                <button class="item" aria-expanded={isFilterOpen} on:click={() => isFilterOpen = !isFilterOpen}>
                    <span class="icon glass-icon" style="--icon: url('/filter.svg')"></span>Filter
                    <span class="summary">{filterSummary}</span>
                    <span class="chevron" class:turned={isFilterOpen} aria-hidden="true"></span>
                </button>
                {#if isFilterOpen}
                    <div transition:slide={{ duration: 160, easing: cubicOut }}>
                        <FilterOptions
                            isVideoFiltered={isVideoFiltered}
                            isFavoriteFiltered={isFavoriteFiltered}
                            isShowingAll={isShowingAll}
                            isShortVideosFiltered={isShortVideosFiltered}
                            isLivePhotosFiltered={isLivePhotosFiltered}
                            isPhotosFiltered={isPhotosFiltered}
                        />
                    </div>
                {/if}
                <button class="item" aria-expanded={isCameraOpen} on:click={toggleCameras}>
                    <span class="icon glass-icon" style="--icon: url('/camera.svg')"></span>Camera
                    <span class="summary">{camera ?? 'Any'}</span>
                    <span class="chevron" class:turned={isCameraOpen} aria-hidden="true"></span>
                </button>
                {#if isCameraOpen}
                    <div class="camera-list" transition:slide={{ duration: 160, easing: cubicOut }}>
                        <button class="item sub" role="menuitemradio" aria-checked={camera === null} on:click={() => cameraCallback(null)}>
                            Any camera
                            {#if camera === null}<span class="check" aria-hidden="true"></span>{/if}
                        </button>
                        {#if cameras === null}
                            <div class="item sub muted">Loading…</div>
                        {:else if cameras.length === 0}
                            <div class="item sub muted">No camera information yet</div>
                        {:else}
                            {#each cameras as c}
                                <button class="item sub" role="menuitemradio" aria-checked={camera === c.camera} on:click={() => cameraCallback(c.camera)}>
                                    <span class="name">{c.camera}</span>
                                    <span class="summary">{fmt.format(c.count)}</span>
                                    {#if camera === c.camera}<span class="check" aria-hidden="true"></span>{/if}
                                </button>
                            {/each}
                        {/if}
                    </div>
                {/if}
            </div>
        </div>
    {/if}
</div>

<style>
    #options {
        position: fixed;
        top: max(16px, calc(var(--safe-top) + 10px));
        right: 12px;
        z-index: 3;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 8px;
    }

    .toggle {
        width: 40px;
        height: 40px;
        border-radius: 50%;
        padding: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 4px;
        cursor: pointer;
        transition: background-color 140ms var(--ease-out);
    }
    .toggle:hover { background: var(--glass-bg-strong); }

    /* Three bars that fold into a cross when the menu is open */
    .bar {
        display: block;
        width: 16px;
        height: 1.5px;
        border-radius: 1px;
        background: var(--glass-fg);
        transition: transform 180ms var(--ease-out), opacity 120ms var(--ease-out);
    }
    .open .bar:nth-child(1) { transform: translateY(5.5px) rotate(45deg); }
    .open .bar:nth-child(2) { opacity: 0; }
    .open .bar:nth-child(3) { transform: translateY(-5.5px) rotate(-45deg); }

    .menu {
        width: 232px;
        max-height: calc(100dvh - 140px);
        overflow-y: auto;
        border-radius: 16px;
        padding: 4px 0;
        background: var(--glass-bg-strong);
    }

    .group + .group {
        border-top: 1px solid var(--glass-line);
        margin-top: 4px;
        padding-top: 4px;
    }

    .item {
        display: flex;
        align-items: center;
        gap: 12px;
        width: calc(100% - 8px);
        margin: 0 4px;
        padding: 8px 10px;
        border: none;
        border-radius: 10px;
        background: none;
        color: var(--glass-fg);
        font-size: 15px;
        text-align: left;
        cursor: pointer;
        transition: background-color 120ms var(--ease-out);
    }
    .item:hover:not(:disabled) { background: var(--glass-hover); }
    .item:active:not(:disabled) { background: var(--glass-active); }
    .item:disabled { opacity: 0.35; cursor: default; }

    .icon {
        flex: none;
        width: 20px;
        height: 20px;
        background: var(--icon) no-repeat center / contain;
    }

    .check {
        margin-left: auto;
        width: 12px;
        height: 7px;
        border-left: 2px solid var(--glass-fg);
        border-bottom: 2px solid var(--glass-fg);
        transform: translateY(-2px) rotate(-45deg);
    }

    .summary {
        margin-left: auto;
        color: var(--glass-muted);
        font-size: 13px;
        max-width: 110px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
    }
    .summary + .check { margin-left: 10px; }

    /* Camera choices, indented under their heading */
    .camera-list { max-height: 240px; overflow-y: auto; }
    .item.sub { padding-left: 42px; font-size: 14px; }
    .item.sub .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
    .item.sub .summary { flex: none; max-width: none; }
    .item.muted { color: var(--glass-muted); cursor: default; }
    .item.muted:hover { background: none; }

    .chevron {
        width: 7px;
        height: 7px;
        border-right: 1.5px solid var(--glass-muted);
        border-bottom: 1.5px solid var(--glass-muted);
        transform: rotate(-45deg);
        transition: transform 160ms var(--ease-out);
    }
    .chevron.turned { transform: rotate(45deg); }
</style>
