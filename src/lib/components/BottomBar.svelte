<script context="module" lang="ts">
    export type View = 'library' | 'favorites' | 'albums' | 'places' | 'trash';
</script>

<script lang="ts">
    import { createEventDispatcher } from 'svelte';
    export let active: View = 'library';
    /** Above full-screen overlays (the map) */
    export let raised: boolean = false;

    const views: { id: View; label: string; icon: string }[] = [
        { id: 'library', label: 'Library', icon: '/library.svg' },
        { id: 'favorites', label: 'Favorites', icon: '/favorite.svg' },
        { id: 'albums', label: 'Albums', icon: '/album.svg' },
        { id: 'places', label: 'Places', icon: '/map.svg' },
        { id: 'trash', label: 'Trash', icon: '/deleted.svg' }
    ];
    const dispatch = createEventDispatcher<{ select: View }>();
    $: activeIndex = Math.max(0, views.findIndex(v => v.id === active));
</script>

<!-- Views in one pill; the highlight slides to the active one -->
<nav class="bottom-bar glass" class:raised aria-label="Views" style="--active: {activeIndex}; --count: {views.length}">
    <span class="indicator" aria-hidden="true"></span>
    {#each views as view}
        <button class="view-button" class:active={active === view.id} aria-pressed={active === view.id}
            aria-label={view.label} title={view.label}
            on:click={() => dispatch('select', view.id)}>
            <span class="view-icon glass-icon" style="--icon: url('{view.icon}')"></span>
        </button>
    {/each}
</nav>

<style>
    .bottom-bar {
        position: fixed;
        left: 50%;
        bottom: max(16px, calc(env(safe-area-inset-bottom, 0px) + 6px));
        transform: translateX(-50%);
        display: grid;
        grid-template-columns: repeat(var(--count), 56px);
        padding: 4px;
        border-radius: 26px;
        z-index: 2;
    }
    .raised { z-index: 1100; }

    .indicator {
        position: absolute;
        top: 4px;
        left: 4px;
        width: 56px;
        height: 44px;
        border-radius: 22px;
        background: var(--glass-active);
        transform: translateX(calc(var(--active) * 56px));
        transition: transform 220ms var(--ease-out);
    }

    .view-button {
        position: relative;
        height: 44px;
        border: none;
        border-radius: 22px;
        background: none;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
    }

    .view-icon {
        width: 24px;
        height: 24px;
        background: var(--icon) no-repeat center / contain;
        opacity: 0.6;
        transition: opacity 160ms var(--ease-out), transform 160ms var(--ease-out);
    }
    .view-button:hover .view-icon { opacity: 0.85; }
    .view-button.active .view-icon { opacity: 1; }
    .view-button:active .view-icon { transform: scale(0.9); }
</style>
