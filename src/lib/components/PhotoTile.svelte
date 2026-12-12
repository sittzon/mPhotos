<script lang="ts">
    import { createEventDispatcher } from 'svelte';
    import type { PhotoModel } from '$api';
    import { placeholderUrl, placeholderColor, placeholderVersion } from '$lib/client/placeholder';
    import { thumbUrl, sameOriginThumb } from '$lib/client/thumbs';

    export let photo: PhotoModel;
    export let rowHeight: number;
    export let cellWidth: number;
    export let square: boolean = false;
    /** '' = regular thumbnail, 's' = small, 'l' = large */
    export let size: '' | 's' | 'l' = '';
    export let loopUrl: string | undefined = undefined;
    export let autoplay: boolean = false;
    export let selecting: boolean = false;
    export let selected: boolean = false;
    export let focused: boolean = false;

    const dispatch = createEventDispatcher<{ open: void; toggle: { shift: boolean }; longpress: void }>();

    $: thumbGuid = photo.type === 'live-photo-video' ? photo.referenceGuid : photo.guid;
    // Thumbnails may come from an extra port (see thumbs.ts); one that fails is
    // tried once more from the page's own address
    let failedSrc = '';
    $: baseSrc = thumbUrl(thumbGuid ?? undefined, size);
    $: src = failedSrc === baseSrc ? sameOriginThumb(baseSrc) : baseSrc;
    function onImgError() {
        if (src !== sameOriginThumb(src)) failedSrc = baseSrc;
        else loaded = true;
    }
    // Blurred placeholder from a worker (re-read when one arrives); the average
    // colour shows in the meantime
    $: placeholder = placeholderUrl(photo.thumbhash, $placeholderVersion);
    $: placeholderBg = placeholderColor(photo.thumbhash);
    // Size of the box the thumbnail will fill, so the placeholder has the right shape
    // before the image arrives.
    $: aspect = photo.width && photo.height ? photo.width / photo.height : 1;
    $: maxHeight = Math.max(0, rowHeight - 2);
    $: boxWidth = square ? maxHeight : Math.min(cellWidth, maxHeight * aspect);
    $: boxHeight = square ? maxHeight : boxWidth / aspect;

    let loaded = false;
    let lastSrc = '';
    $: if (src !== lastSrc) { lastSrc = src; loaded = false; }

    function formatDuration(seconds: number): string {
        const m = Math.floor(seconds / 60);
        const s = Math.floor(seconds % 60);
        return `${m}:${s.toString().padStart(2, '0')}`;
    }

    // Long press (touch) starts selecting; a press that moved is a scroll, not a press.
    let pressTimer: ReturnType<typeof setTimeout> | null = null;
    let pressStart: { x: number; y: number } | null = null;
    let longPressed = false;
    function onTouchStart(e: TouchEvent) {
        if (e.touches.length !== 1) return cancelPress();
        longPressed = false;
        pressStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        pressTimer = setTimeout(() => {
            longPressed = true;
            navigator.vibrate?.(10);
            dispatch('longpress');
        }, 450);
    }
    function onTouchMove(e: TouchEvent) {
        if (!pressStart) return;
        const dx = e.touches[0].clientX - pressStart.x;
        const dy = e.touches[0].clientY - pressStart.y;
        if (Math.hypot(dx, dy) > 10) cancelPress();
    }
    function cancelPress() {
        if (pressTimer) clearTimeout(pressTimer);
        pressTimer = null;
        pressStart = null;
    }

    function onClick(e: MouseEvent) {
        e.preventDefault();
        if (longPressed) { longPressed = false; return; }
        if (selecting || e.shiftKey || e.metaKey || e.ctrlKey) {
            dispatch('toggle', { shift: e.shiftKey });
        } else {
            dispatch('open');
        }
    }
</script>

<a href="/" class="tile" class:selecting class:selected class:focused
    aria-label={photo.dateTaken} aria-pressed={selecting ? selected : undefined}
    on:click={onClick}
    on:contextmenu={(e) => { if (selecting || longPressed) e.preventDefault(); }}
    on:touchstart|passive={onTouchStart} on:touchmove|passive={onTouchMove} on:touchend={cancelPress} on:touchcancel={cancelPress}>
    <div class="frame" class:square style="width: {boxWidth}px; height: {boxHeight}px;
        {placeholderBg ? `background-color: ${placeholderBg};` : ''}{placeholder ? `background-image: url(${placeholder});` : ''}">
        {#if loopUrl}
            <video muted autoplay={autoplay} loop playsinline preload="none"
                poster={src} src={loopUrl}></video>
        {:else}
            <img {src} alt="" decoding="async" class:loaded on:load={() => loaded = true} on:error={onImgError} draggable="false">
        {/if}
        {#if (photo.type === 'video' || photo.type === 'short-video') && photo.lengthSeconds}
            <span class="badge duration">{formatDuration(photo.lengthSeconds)}</span>
        {/if}
        {#if photo.isFavorite}
            <span class="badge favorite" aria-label="Favorite"></span>
        {/if}
        {#if selecting}
            <span class="check" aria-hidden="true"></span>
        {/if}
    </div>
</a>

<style>
    .tile {
        display: inline-block;
        position: relative;
        vertical-align: top;
        -webkit-touch-callout: none;
        user-select: none;
        outline: none;
        max-width: 100%;
    }

    .frame {
        position: relative;
        border-radius: 5px;
        overflow: hidden;
        background-size: cover;
        background-position: center;
        background-color: rgba(127, 127, 127, 0.12);
        transition: transform 160ms var(--ease-out), border-radius 160ms var(--ease-out);
    }

    img, video {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: contain;
    }
    .square img, .square video { object-fit: cover; }

    /* Placeholder shows until the thumbnail has loaded, then the image fades in */
    img { opacity: 0; transition: opacity 220ms var(--ease-out); }
    img.loaded { opacity: 1; }

    .badge {
        position: absolute;
        line-height: 1;
        white-space: nowrap;
        z-index: 3;
        pointer-events: none;
    }
    .duration {
        right: 2px;
        bottom: 2px;
        background: rgba(0,0,0,0.45);
        color: #fff;
        font-family: var(--font-ui);
        font-size: 11px;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        padding: 1px 5px;
        border-radius: 6px;
    }
    .favorite {
        top: 2px;
        left: 2px;
        width: 20px;
        height: 20px;
        background: url('/favorite-checked.svg') no-repeat center / contain;
    }

    /* Selection: the photo shrinks a little and gets a filled check */
    .selected .frame { transform: scale(0.9); border-radius: 9px; }
    .check {
        position: absolute;
        top: 5px;
        right: 5px;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        border: 1.5px solid rgba(255,255,255,0.9);
        background: rgba(0,0,0,0.25);
        box-shadow: 0 1px 3px rgba(0,0,0,0.3);
        z-index: 4;
        transition: background-color 140ms var(--ease-out), border-color 140ms var(--ease-out);
    }
    .selected .check {
        background: #2f7cf6;
        border-color: #fff;
    }
    .selected .check::after {
        content: '';
        position: absolute;
        left: 7px;
        top: 3px;
        width: 5px;
        height: 10px;
        border: solid #fff;
        border-width: 0 2px 2px 0;
        transform: rotate(45deg);
        animation: check-in 160ms var(--ease-out);
    }
    @keyframes check-in {
        from { transform: rotate(45deg) scale(0.4); opacity: 0; }
        to { transform: rotate(45deg) scale(1); opacity: 1; }
    }

    /* Keyboard focus ring for arrow-key navigation */
    .focused .frame { box-shadow: 0 0 0 2px #fff, 0 0 0 4px #2f7cf6; }
</style>
