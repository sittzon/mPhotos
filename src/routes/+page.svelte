<script lang="ts">
    import { onMount, onDestroy, tick } from "svelte";
    import { fade } from "svelte/transition";
    import type { DateIndexEntry, PhotoModel } from "$api";
	import VirtualList from 'svelte-tiny-virtual-list';
	import type { ItemsUpdatedEvent } from 'svelte-tiny-virtual-list';
    import PhotoSlider from '$components/PhotoSlider.svelte';
    import DatePicker from '$components/DatePicker.svelte';
    import Options from "$components/Options.svelte";
    import PhotoTile from '$components/PhotoTile.svelte';
    import BottomBar from '$components/BottomBar.svelte';
    import type { View } from '$components/BottomBar.svelte';
    import SelectionBar from '$components/SelectionBar.svelte';
    import TopChips from '$components/TopChips.svelte';
    import AlbumsSheet from '$components/AlbumsSheet.svelte';
    import type { AlbumModel, AlbumSuggestion } from '$api';
    import { getCookie, setCookie } from '$lib/client/cookies';
    import { LoopClipCache } from '$lib/client/loopCache';
    import { warmPlaceholders } from '$lib/client/placeholder';
    import { fetchRange, fetchOnThisDay, bulk, downloadMany, shareMany, canShareFiles, type RangeResult,
        fetchAlbums, createAlbum, renameAlbum, deleteAlbum, updateAlbumPhotos, downloadAlbum,
        fetchAlbumSuggestions, answerAlbumSuggestions } from '$lib/client/api';

    let virtualList: VirtualList;
    
    // Dense array of all photos (after current filters/sort order). Entries are
    // undefined until the range they belong to has been downloaded from the server.
    let photos : Array<PhotoModel | undefined> = [];
    let totalPhotos: number = 0;
    let rangeSize: number = 200;      // Photos per range, confirmed by the first server response
    let dateIndex: DateIndexEntry[] = [];   // Compact month index for the date picker
    let order: 'desc' | 'asc' = 'desc';

    // Range bookkeeping: which ranges are downloaded and which fetches are in flight
    const loadedRanges: Set<number> = new Set();
    const pendingRanges: Map<number, Promise<void>> = new Map();
    // Bumped on every filter/sort change so stale range responses are discarded
    let dataVersion: number = 0;
    
    // The actual array of photos used in the virtual list, divided into chunks/rows for display
    let chunkedPhotos : Array<Array<PhotoModel | undefined>> = [];
    let chunkSize: number =  5;
    let maxChunkSize: number = 12; // Varies based on window width
    const minChunkSize: number = 3; // No less than 3 columns
    
    let datepickerIndex: number = 0;
    let currentPhotoIndex: number = 0;
    let rowHeights: Array<number> = [];

    let currentStartPhotoIndex: number = 0;
    let currentEndPhotoIndex: number = 0;
    // Current scroll position, used to keep the view anchored when row heights change
    let currentScrollOffset: number = 0;
    let scrollOffset: number | undefined = undefined;   // Passed to the virtual list for scroll compensation
    
    let windowHeight: number = 1000;
    let scrollToIndex: number | undefined = undefined;

    let closeAllModalsFromParent = false;
    let isFingerDown: boolean = false;
    
    let isPhotoModalOpen: boolean = false;
    let isScrolling: boolean = false;
    let activePlayingVideoGuids: string[] = [];
    let scrollDebounceTimer: ReturnType<typeof setTimeout> | null = null;

    // Scroll activity. While a finger is down or the list moved in the last
    // SCROLL_IDLE_MS, heavy work (rebuilding every row, background downloads, moving
    // the scroll position) waits: moving the scroll position stops an iOS fling.
    const SCROLL_IDLE_MS = 160;
    let lastScrollAt = 0;
    let touchCount = 0;
    let rowsDirty = false;          // ranges arrived while scrolling; rebuild when idle
    let closeMenusOnScroll = false; // first scroll event of a gesture closes open menus
    let scrollIdleTimer: ReturnType<typeof setTimeout> | null = null;
    let savedScrollRow = -1;        // last row saved in the scroll-position cookie
    let rowTops: Float64Array = new Float64Array(1); // top of each row, for quick lookups
    let showSquareThumbs: boolean = false; // false = original aspect ratio, true = square
    let filterAll: boolean = true;
    let filterVideos: boolean = false;
    let filterPhotos: boolean = false;
    let filterFavorites: boolean = false;
    let filterShortVideos: boolean = false;
    let filterLivePhotos: boolean = false;
    let filterTrash: boolean = false;
    
    let prevAutoPlayStatus: boolean = false;
    let playLivePhotos: boolean = false;

    let allVideosPaused: boolean = false;

    // Live Photo loop clips of the rows on screen (bounded blob URL cache)
    let blobUrlCache: Record<string, string> = {};
    const loopClips = new LoopClipCache(60, urls => { blobUrlCache = urls; });

    // Extra filters set from the map and the camera menu (for this session only)
    let areaBbox: [number, number, number, number] | null = null;
    let cameraFilter: string | null = null;
    let mapOpen: boolean = false;
    let MapView: typeof import('$components/MapView.svelte').default | null = null;

    // Photos from this day in earlier years, and a second slider to browse them
    let onThisDay: PhotoModel[] = [];
    let onThisDayOpen: boolean = false;
    let onThisDayIndex: number = 0;

    // Multi-select
    let selecting: boolean = false;
    let selected: Set<string> = new Set();
    let lastToggledIndex: number = -1;
    let selectionBusy: boolean = false;

    // Albums: the sheet lists them (browse: open one; pick: add the selection to one)
    let albumsOpen = false;
    let albumsMode: 'browse' | 'pick' = 'browse';
    let albums: AlbumModel[] | null = null;
    let albumSuggestions: AlbumSuggestion[] | null = null;  // folders offered as albums
    let currentAlbum: AlbumModel | null = null;   // shown in the grid when currentView is 'album'
    let albumBusy = false;
    let toast = '';
    let toastTimer: ReturnType<typeof setTimeout> | null = null;
    let shareSupported: boolean = false;
    $: selectedPhotos = photos.filter((p): p is PhotoModel => !!p && selected.has(p.guid));
    $: allSelectedFavorites = selectedPhotos.length > 0 && selectedPhotos.every(p => p.isFavorite);

    // Keyboard navigation in the grid (-1: no keyboard focus shown)
    let focusedIndex: number = -1;
    // Photo the slider is showing, so the grid can follow it when the slider closes
    let sliderIndex: number = 0;

    // Grid thumbnail size for the current density: small for dense grids, large
    // for zoomed-in grids on big or high-density screens.
    let thumbSize: '' | 's' | 'l' = '';
    let cellWidth: number = 100;
    const updateThumbSize = () => {
        const px = (window.innerWidth / chunkSize) * (window.devicePixelRatio || 1);
        thumbSize = px <= 180 ? 's' : px > 420 ? 'l' : '';
        cellWidth = window.innerWidth / chunkSize;
    };

    let currentView: 'library' | 'favorites' | 'trash' | 'album' = 'library';
    // False until the first metadata response; the empty-state message waits for it
    let initialLoaded: boolean = false;

    const months = [ "January", "February", "March", "April", "May", "June", 
           "July", "August", "September", "October", "November", "December" ];

    onMount(async () =>
    {
        measureWindowHeight();
        window.addEventListener('resize', measureWindowHeight);
        window.addEventListener('orientationchange', measureWindowHeight);
        window.visualViewport?.addEventListener('resize', measureWindowHeight);
        document.addEventListener('visibilitychange', measureWindowHeight);

        // Read and set options from cookies
        const tempChunkSize = getCookie('mphotos-zoomLevel');
        const tempFilterPhotos = getCookie('mphotos-filterPhotos');
        const tempFilterVideos = getCookie('mphotos-filterVideos');
        const tempFilterFavorites = getCookie('mphotos-filterFavorites');
        const tempFilterShortVideos = getCookie('mphotos-filterShortVideos');
        const tempFilterLivePhotos = getCookie('mphotos-filterLivePhotos');
        const tempPlayLivePhotos = getCookie('mphotos-playLivePhotos');
        const tempSquareProportions = getCookie('mphotos-squareProportions');
        const tempScrollToIndex = getCookie('mphotos-scrollToIndex');
        chunkSize = tempChunkSize? +tempChunkSize : chunkSize;
        filterPhotos = tempFilterPhotos === 'true' ? true : false;
        filterVideos = tempFilterVideos === 'true' ? true : false;
        filterFavorites = tempFilterFavorites === 'true' ? true : false;
        filterShortVideos = tempFilterShortVideos === 'true' ? true : false;
        filterLivePhotos = tempFilterLivePhotos === 'true' ? true : false;
        playLivePhotos = tempPlayLivePhotos === 'true' ? true : false;
        filterAll = (!filterVideos && !filterFavorites && !filterShortVideos && !filterLivePhotos && !filterPhotos);
        showSquareThumbs = tempSquareProportions === 'true' ? true : false;
        updateThumbSize();
        shareSupported = canShareFiles();
        fetchOnThisDay().then(list => { onThisDay = list; });

        // Fetch the first range of metadata (includes total count + date index)
        await refreshMetadata('initial');
        initialLoaded = true;
        if (totalPhotos > 0) {
            // Restore previous scroll position (a row index stored in a cookie)
            const targetRow = tempScrollToIndex ? +tempScrollToIndex : -1;
            setTimeout(() => {
                scrollToIndex = targetRow;
                // Release scrollToIndex so later row height updates don't re-scroll the list
                setTimeout(() => { scrollToIndex = undefined; }, 300);
            }, 10);
        }

        // Add event listeners
        window.addEventListener("orientationchange", () => calcRowHeights(showSquareThumbs, true));
        window.addEventListener("resize", () => { updateThumbSize(); calcRowHeights(showSquareThumbs, true); });
        window.addEventListener("keydown", gridKeyDown);
        addGridListeners();
        window.addEventListener("scroll", handleScrollCapture, true);
        window.addEventListener("scroll", () => {isFingerDown = true; handleCloseAllModals()});
        window.addEventListener("touchstart", handleTouchStart, { passive: true });
        window.addEventListener("touchend", handleTouchEnd, { passive: true });
        window.addEventListener("touchcancel", handleTouchEnd, { passive: true });
        window.addEventListener("touchstart", trackTouches, { passive: true });
        window.addEventListener("touchend", trackTouches, { passive: true });
        window.addEventListener("touchcancel", trackTouches, { passive: true });
        window.addEventListener("keyup", keyPressUp);
        window.addEventListener("mousedown", () => { focusedIndex = -1; });
        
        // Events from FilterOptions
        window.addEventListener("showAll", () => {
            filterAll = !filterAll; 
            filterFavorites = filterAll? false : filterFavorites;
            filterVideos = filterAll? false : filterVideos;
            filterShortVideos = filterAll? false : filterShortVideos;
            filterLivePhotos = filterAll? false : filterLivePhotos;
            filterPhotos = filterAll? false : filterPhotos;
            setCookie('mphotos-filterPhotos', filterPhotos.toString());
            setCookie('mphotos-filterVideos', filterVideos.toString());
            setCookie('mphotos-filterFavorites', filterFavorites.toString());
            setCookie('mphotos-filterShortVideos', filterShortVideos.toString());
            setCookie('mphotos-filterLivePhotos', filterLivePhotos.toString());
            refreshMetadata('filters')});
        window.addEventListener("toggleVideos", () => {
            filterVideos = !filterVideos; 
            filterAll = (!filterVideos && !filterFavorites && !filterShortVideos && !filterLivePhotos && !filterPhotos);
            setCookie('mphotos-filterVideos', filterVideos.toString());
            refreshMetadata('filters')});
        window.addEventListener("togglePhotos", () => {
            filterPhotos = !filterPhotos; 
            filterAll = (!filterVideos && !filterFavorites && !filterShortVideos && !filterLivePhotos && !filterPhotos);
            setCookie('mphotos-filterPhotos', filterPhotos.toString());
            refreshMetadata('filters')});
        window.addEventListener("toggleFavorites", () => {
            filterFavorites = !filterFavorites; 
            filterAll = (!filterVideos && !filterFavorites && !filterShortVideos && !filterLivePhotos && !filterPhotos);
            setCookie('mphotos-filterFavorites', filterFavorites.toString());
            refreshMetadata('filters')});
        window.addEventListener("toggleShortVideos", () => {
            filterShortVideos = !filterShortVideos;
            filterAll = (!filterVideos && !filterFavorites && !filterShortVideos && !filterLivePhotos && !filterPhotos);
            setCookie('mphotos-filterShortVideos', filterShortVideos.toString());
            refreshMetadata('filters')});
        window.addEventListener("toggleLivePhotos", () => {
            filterLivePhotos = !filterLivePhotos;
            filterAll = (!filterVideos && !filterFavorites && !filterShortVideos && !filterLivePhotos && !filterPhotos);
            setCookie('mphotos-filterLivePhotos', filterLivePhotos.toString());
            refreshMetadata('filters')});

        // Show elements again immediately on user action
        ['click', 'touchstart', 'mousemove'].forEach(event => {
            document.addEventListener(event, () => {
                const els = document.getElementsByClassName('fadeout');
                Array.from(els).forEach((el: Element) => {
                    (el as HTMLElement).style.opacity = '1';     // instantly show
                    resetClass(el as HTMLElement, 'fadeout');  // restart fade timer
                });
            });
        });
        
        // Dark/Light mode based on system preference
        const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
        const v = document.getElementById('virtual-list-wrapper') as HTMLElement;
        v.classList.toggle("bg-black", prefersDark);
    });

    const keyPressUp = (key: KeyboardEvent) => {
        isFingerDown = true;
        if (key.key === 'Escape') {
            handleCloseAllModals();
        }
    }

    // Arrow keys move a focus ring through the grid, Enter opens the photo,
    // X selects it, Escape stops selecting. Inactive while a slider, the map or
    // a text field has the keyboard.
    const gridKeyDown = (e: KeyboardEvent) => {
        if (isPhotoModalOpen || onThisDayOpen || mapOpen || totalPhotos === 0) return;
        const target = e.target as HTMLElement | null;
        if (target && (target.closest('input, textarea, select, [role="menu"]'))) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;

        if (e.key === 'Escape') {
            if (selecting) { e.preventDefault(); stopSelecting(); }
            focusedIndex = -1;
            return;
        }
        const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -chunkSize, ArrowDown: chunkSize };
        if (e.key in moves) {
            e.preventDefault();
            if (focusedIndex < 0) {
                // Start on the first photo of the first row fully on screen
                focusedIndex = Math.min(totalPhotos - 1, Math.max(0, (firstVisibleRow() - 1) * chunkSize));
            } else {
                focusedIndex = Math.max(0, Math.min(totalPhotos - 1, focusedIndex + moves[e.key]));
            }
            revealPhoto(focusedIndex);
            return;
        }
        if (focusedIndex < 0) return;
        if (e.key === 'Enter') {
            e.preventDefault();
            const photo = photos[focusedIndex];
            if (photo && !selecting) openModal(photo, focusedIndex);
            else if (photo) toggleSelected(focusedIndex, false);
        } else if (e.key === 'x' || e.key === 'X') {
            e.preventDefault();
            if (!selecting) selecting = true;
            toggleSelected(focusedIndex, e.shiftKey);
        }
    };

    const firstVisibleRow = (): number => {
        const el = document.querySelector('.virtual-list-wrapper') as HTMLElement | null;
        if (!el) return 1;
        let y = 0;
        for (let i = 0; i < rowHeights.length; i++) {
            if (i > 0 && y >= el.scrollTop + 60) return i;
            y += rowHeights[i];
        }
        return Math.max(1, rowHeights.length - 1);
    };

    // Scroll a photo into view if its row is not (fully) on screen.
    const revealPhoto = (index: number) => {
        const row = Math.floor(index / chunkSize) + 1; // +1: spacer row
        const el = document.querySelector('.virtual-list-wrapper') as HTMLElement | null;
        if (!el) return;
        let top = 0;
        for (let i = 0; i < row; i++) top += rowHeights[i] ?? 0;
        const bottom = top + (rowHeights[row] ?? 0);
        const margin = 90; // keep clear of the floating controls
        if (top >= el.scrollTop + margin && bottom <= el.scrollTop + el.clientHeight - margin) return;
        jumpToPhotoIndex(index);
    };

    // --- Pinch to zoom the grid (touch), or pinch on a trackpad (ctrl + wheel) ---
    // While pinching, the grid scales live under the fingers (a CSS transform on the
    // list container). On release it settles on the nearest column count, keeping the
    // photo that was under the fingers at the same place on screen.
    let wheelZoom = 0;
    type Pinch = {
        startDistance: number;
        originX: number; originY: number;   // pinch midpoint at the start
        midX: number; midY: number;         // current midpoint
        scale: number;
        anchorIndex: number;                // photo under the starting midpoint
        anchorFraction: number;             // where in its row (0 top .. 1 bottom)
    };
    let pinch: Pinch | null = null;
    let settling = false;
    // Extra rows the list renders above and below the screen; raised while a pinch
    // shrinks the grid so the edges are not empty
    const OVERSCAN = 3;
    let overscan = OVERSCAN;
    const setOverscan = async (rows: number) => {
        if (rows === overscan) return;
        overscan = rows;
        await tick();
        virtualList?.recomputeSizes(0);
    };
    const touchDistance = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const touchMid = (t: TouchList) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    const listScroller = () => document.querySelector('.virtual-list-wrapper') as HTMLElement | null;
    const listContainer = () => document.getElementById('virtual-list-container');

    // Allowed column counts: minChunkSize, +2, +2 ... up to maxChunkSize
    const zoomLevels = (): number[] => {
        updateMaxChunkSize();
        const levels: number[] = [];
        for (let c = minChunkSize; c <= maxChunkSize; c += 2) levels.push(c);
        if (!levels.includes(chunkSize)) levels.push(chunkSize);
        return levels.sort((a, b) => a - b);
    };

    // Row at a position in the list's content (binary search over row tops)
    const rowAtContentY = (contentY: number): number => {
        const n = rowTops.length - 1;
        if (n <= 0) return 0;
        let lo = 0, hi = n - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (rowTops[mid] <= contentY) lo = mid; else hi = mid - 1;
        }
        return lo;
    };

    // --- Drag to select ------------------------------------------------------------
    // While selecting, a sideways drag that starts on a photo selects (or, if that
    // photo was selected, deselects) every photo between it and the finger, in grid
    // order. Vertical drags still scroll. After a long press the drag may go any
    // direction. With a mouse, any drag while selecting does the same. Near the
    // top or bottom edge the grid scrolls along.
    type DragSelect = { startIndex: number; lastIndex: number; add: boolean; base: Set<string>; x: number; y: number };
    let dragSel: DragSelect | null = null;
    // anyDirection: armed by a long press (or a mouse); forceAdd: the long press already
    // selected the start photo, so the drag selects rather than deselects
    let dragCandidate: { x: number; y: number; index: number; anyDirection: boolean; forceAdd?: boolean } | null = null;
    let dragTopEdge = 90;
    let dragScrollFrame = 0;
    let suppressNextClick = false;
    const DRAG_START_PX = 10;
    const EDGE_PX = 90;

    // The status bar / notch height (env() cannot be read directly from script)
    let safeTopCache = -1;
    const safeAreaTop = (): number => {
        if (safeTopCache >= 0) return safeTopCache;
        const probe = document.createElement('div');
        probe.style.cssText = 'position:fixed;top:0;visibility:hidden;padding-top:env(safe-area-inset-top, 0px)';
        document.body.appendChild(probe);
        safeTopCache = parseFloat(getComputedStyle(probe).paddingTop) || 0;
        probe.remove();
        return safeTopCache;
    };

    const beginDragSelect = (index: number, x: number, y: number, forceAdd = false) => {
        const photo = photos[index];
        if (!photo) return;
        // Starting on a selected photo deselects; otherwise selects
        const add = forceAdd || !selected.has(photo.guid);
        dragTopEdge = EDGE_PX + safeAreaTop();
        dragSel = { startIndex: index, lastIndex: -1, add, base: new Set(selected), x, y };
        dragCandidate = null;
        updateDragSelect(index);
        if (!dragScrollFrame) dragScrollFrame = requestAnimationFrame(dragAutoScroll);
    };

    const updateDragSelect = (index: number) => {
        const d = dragSel;
        if (!d || index === d.lastIndex) return;
        d.lastIndex = index;
        const next = new Set(d.base);
        const from = Math.min(d.startIndex, index), to = Math.max(d.startIndex, index);
        for (let i = from; i <= to; i++) {
            const p = photos[i];
            if (!p) continue;
            if (d.add) next.add(p.guid); else next.delete(p.guid);
        }
        selected = next;
        lastToggledIndex = index;
    };

    const moveDragSelect = (x: number, y: number) => {
        if (!dragSel) return;
        dragSel.x = x;
        dragSel.y = y;
        updateDragSelect(photoAtPoint(x, y).index);
    };

    // Scroll while the pointer is near the top or bottom edge, faster nearer the edge
    const dragAutoScroll = () => {
        dragScrollFrame = 0;
        const d = dragSel;
        if (!d) return;
        const scroller = listScroller();
        if (scroller) {
            const topEdge = dragTopEdge;
            const bottomEdge = windowHeight - EDGE_PX - 60;
            let speed = 0;
            if (d.y < topEdge) speed = -Math.min(1, (topEdge - d.y) / EDGE_PX);
            else if (d.y > bottomEdge) speed = Math.min(1, (d.y - bottomEdge) / EDGE_PX);
            if (speed !== 0) {
                scroller.scrollTop += speed * speed * Math.sign(speed) * 22;
                updateDragSelect(photoAtPoint(d.x, d.y).index);
            }
        }
        dragScrollFrame = requestAnimationFrame(dragAutoScroll);
    };

    const endDragSelect = () => {
        if (dragScrollFrame) cancelAnimationFrame(dragScrollFrame);
        dragScrollFrame = 0;
        dragSel = null;
        dragCandidate = null;
    };

    // A long press on a photo (PhotoTile) arms a drag in any direction
    const armDragAfterLongPress = (index: number) => {
        if (dragCandidate) dragCandidate = { ...dragCandidate, index, anyDirection: true, forceAdd: true };
    };

    const onMouseDownSelect = (e: MouseEvent) => {
        if (!selecting || e.button !== 0 || isPhotoModalOpen) return;
        if (!(e.target as HTMLElement).closest?.('.tile')) return;
        e.preventDefault(); // no native link/image drag or text selection
        dragCandidate = { x: e.clientX, y: e.clientY, index: photoAtPoint(e.clientX, e.clientY).index, anyDirection: true };
        window.addEventListener('mousemove', onMouseMoveSelect);
        window.addEventListener('mouseup', onMouseUpSelect, { once: true });
    };
    const onMouseMoveSelect = (e: MouseEvent) => {
        if (dragSel) { moveDragSelect(e.clientX, e.clientY); return; }
        const c = dragCandidate;
        if (c && Math.hypot(e.clientX - c.x, e.clientY - c.y) > 6) beginDragSelect(c.index, e.clientX, e.clientY);
    };
    const onMouseUpSelect = () => {
        window.removeEventListener('mousemove', onMouseMoveSelect);
        if (dragSel) suppressNextClick = true; // the click after a drag is not a toggle
        endDragSelect();
    };
    const onClickCapture = (e: MouseEvent) => {
        if (!suppressNextClick) return;
        suppressNextClick = false;
        e.stopPropagation();
        e.preventDefault();
    };

    // Photo index and position within its row at a screen point
    const photoAtPoint = (x: number, y: number): { index: number; fraction: number } => {
        const scroller = listScroller();
        const contentY = (scroller?.scrollTop ?? 0) + y;
        let row = rowAtContentY(contentY);
        row = Math.max(1, row);
        const top = rowTops[row] ?? 0;
        const fraction = rowHeights[row] ? Math.min(1, Math.max(0, (contentY - top) / rowHeights[row])) : 0.5;
        const column = Math.min(chunkSize - 1, Math.max(0, Math.floor(x / (window.innerWidth / chunkSize))));
        const index = Math.min(totalPhotos - 1, Math.max(0, (row - 1) * chunkSize + column));
        return { index, fraction };
    };

    // The transform goes on the list's inner (content) element, so rows rendered
    // above and below the screen shrink into view. It is set through CSS variables
    // on the container because the list rewrites the inner element's style.
    const setPinchStyle = (el: HTMLElement, originX: number, originY: number, dx: number, dy: number, scale: number) => {
        const scrollTop = listScroller()?.scrollTop ?? 0;
        el.style.setProperty('--pinch-origin', `${originX}px ${originY + scrollTop}px`);
        el.style.setProperty('--pinch-transform', `translate(${dx}px, ${dy}px) scale(${scale})`);
    };
    const clearPinchStyle = (el: HTMLElement) => {
        el.style.removeProperty('--pinch-transform');
    };
    const setPinchTransition = (el: HTMLElement, on: boolean) => {
        el.classList.toggle('pinch-settle', on);
    };
    const applyPinchTransform = (el: HTMLElement, p: Pinch) =>
        setPinchStyle(el, p.originX, p.originY, p.midX - p.originX, p.midY - p.originY, p.scale);

    const onGridTouchStart = (e: TouchEvent) => {
        if (e.touches.length === 1 && !isPhotoModalOpen && totalPhotos > 0
            && (e.target as HTMLElement).closest?.('.tile')) {
            const t = e.touches[0];
            dragCandidate = { x: t.clientX, y: t.clientY, index: photoAtPoint(t.clientX, t.clientY).index, anyDirection: false };
        } else {
            if (dragSel) endDragSelect();
            dragCandidate = null;
        }
        if (e.touches.length !== 2 || isPhotoModalOpen || settling || totalPhotos === 0) return;
        const mid = touchMid(e.touches);
        const anchor = photoAtPoint(mid.x, mid.y);
        pinch = {
            startDistance: touchDistance(e.touches),
            originX: mid.x, originY: mid.y, midX: mid.x, midY: mid.y,
            scale: 1,
            anchorIndex: anchor.index, anchorFraction: anchor.fraction,
        };
        const el = listContainer();
        if (el) { setPinchTransition(el, false); el.classList.add('pinching'); }
    };

    const onGridTouchMove = (e: TouchEvent) => {
        if (e.touches.length === 1 && (dragSel || dragCandidate)) {
            const t = e.touches[0];
            if (dragSel) {
                e.preventDefault();
                moveDragSelect(t.clientX, t.clientY);
                return;
            }
            const c = dragCandidate!;
            const dx = Math.abs(t.clientX - c.x), dy = Math.abs(t.clientY - c.y);
            if (Math.max(dx, dy) >= DRAG_START_PX) {
                // Sideways (or anything after a long press) while selecting: drag-select;
                // otherwise let the grid scroll
                if (selecting && (c.anyDirection || dx > dy * 1.2)) {
                    e.preventDefault();
                    beginDragSelect(c.index, t.clientX, t.clientY, !!c.forceAdd);
                    moveDragSelect(t.clientX, t.clientY);
                } else {
                    dragCandidate = null;
                }
            } else if (c.anyDirection) {
                e.preventDefault(); // hold the grid still until the drag starts
            }
            return;
        }
        if (!pinch || e.touches.length !== 2) return;
        e.preventDefault();
        const levels = zoomLevels();
        // How far the scale may go before it resists: down to the densest grid,
        // up to the most zoomed-in one (with a little rubber band past both)
        const minScale = chunkSize / levels[levels.length - 1];
        const maxScale = chunkSize / levels[0];
        let scale = touchDistance(e.touches) / pinch.startDistance;
        if (scale > maxScale) scale = maxScale * Math.pow(scale / maxScale, 0.3);
        if (scale < minScale) scale = minScale * Math.pow(scale / minScale, 0.3);
        const mid = touchMid(e.touches);
        pinch = { ...pinch, scale, midX: mid.x, midY: mid.y };
        const el = listContainer();
        if (el) applyPinchTransform(el, pinch);
        if (scale < 0.95) {
            // Rows needed to cover the screen at this scale (rounded up in steps of 4)
            const avgRow = rowHeights.length > 1 ? rowHeights.slice(1).reduce((a, b) => a + b, 0) / (rowHeights.length - 1) : 100;
            const extra = Math.ceil(((windowHeight / scale - windowHeight) / 2) / avgRow) + OVERSCAN;
            const rows = Math.ceil(extra / 4) * 4;
            if (rows > overscan) setOverscan(rows);
        }
    };

    const onGridTouchEnd = async (e: TouchEvent) => {
        if (e.touches.length === 0 && (dragSel || dragCandidate)) endDragSelect();
        if (!pinch || e.touches.length >= 2) return;
        const p = pinch;
        pinch = null;
        const el = listContainer();
        if (!el) return;

        // Nearest column count to what the fingers asked for; a clear pinch always
        // moves at least one step
        const levels = zoomLevels();
        const wanted = chunkSize / p.scale;
        let target = levels.reduce((best, c) => Math.abs(c - wanted) < Math.abs(best - wanted) ? c : best, chunkSize);
        const i = levels.indexOf(chunkSize);
        if (target === chunkSize && p.scale > 1.15 && i > 0) target = levels[i - 1];
        if (target === chunkSize && p.scale < 0.87 && i < levels.length - 1) target = levels[i + 1];

        if (target === chunkSize) {
            // Spring back
            setPinchTransition(el, true);
            clearPinchStyle(el);
            setTimeout(() => { setPinchTransition(el, false); el.classList.remove('pinching'); setOverscan(OVERSCAN); }, 240);
            return;
        }

        settling = true;
        const oldChunk = chunkSize;
        chunkSize = target;
        setCookie('mphotos-zoomLevel', chunkSize.toString());
        updateThumbSize();
        rebuildRows();
        await tick();

        // Put the anchor photo's row where the fingers ended
        const row = Math.floor(p.anchorIndex / chunkSize) + 1;
        let top = 0;
        for (let r = 0; r < row; r++) top += rowHeights[r] ?? 0;
        const scroller = listScroller();
        if (scroller) {
            const anchorY = top + (rowHeights[row] ?? 0) * p.anchorFraction;
            scroller.scrollTop = Math.max(0, anchorY - p.midY);
        }
        ensureRangesForPhotos(p.anchorIndex, p.anchorIndex, 1);

        // Start from the size the photos had under the fingers and ease to the new grid
        const column = p.anchorIndex % chunkSize;
        const cell = window.innerWidth / chunkSize;
        const anchorX = column * cell + cell / 2;
        const startScale = p.scale * chunkSize / oldChunk;
        setPinchTransition(el, false);
        setPinchStyle(el, anchorX, p.midY, p.midX - anchorX, 0, startScale);
        el.getBoundingClientRect(); // commit the start state before animating
        setPinchTransition(el, true);
        clearPinchStyle(el);
        setTimeout(() => {
            setPinchTransition(el, false);
            el.classList.remove('pinching');
            settling = false;
            setOverscan(OVERSCAN);
        }, 280);
    };

    // iOS Safari ignores user-scalable=no; stop its page zoom gestures
    const preventGesture = (e: Event) => e.preventDefault();
    const onGridWheel = (e: WheelEvent) => {
        if (!e.ctrlKey || isPhotoModalOpen) return;
        e.preventDefault();
        wheelZoom += e.deltaY;
        if (wheelZoom < -40) { zoomIn(); wheelZoom = 0; }
        else if (wheelZoom > 40) { zoomOut(); wheelZoom = 0; }
    };
    let gridListenerTarget: HTMLElement | null = null;
    const addGridListeners = () => {
        const el = document.getElementById('virtual-list-wrapper');
        if (!el) return;
        gridListenerTarget = el;
        el.addEventListener('touchstart', onGridTouchStart, { passive: true });
        el.addEventListener('touchmove', onGridTouchMove, { passive: false });
        el.addEventListener('touchend', onGridTouchEnd);
        el.addEventListener('touchcancel', onGridTouchEnd);
        el.addEventListener('wheel', onGridWheel, { passive: false });
        el.addEventListener('mousedown', onMouseDownSelect);
        el.addEventListener('click', onClickCapture, true);
        document.addEventListener('gesturestart', preventGesture);
        document.addEventListener('gesturechange', preventGesture);
    };
    const removeGridListeners = () => {
        const el = gridListenerTarget;
        if (!el) return;
        el.removeEventListener('touchstart', onGridTouchStart);
        el.removeEventListener('touchmove', onGridTouchMove);
        el.removeEventListener('touchend', onGridTouchEnd);
        el.removeEventListener('touchcancel', onGridTouchEnd);
        el.removeEventListener('wheel', onGridWheel);
        el.removeEventListener('mousedown', onMouseDownSelect);
        el.removeEventListener('click', onClickCapture, true);
        window.removeEventListener('mousemove', onMouseMoveSelect);
        endDragSelect();
        document.removeEventListener('gesturestart', preventGesture);
        document.removeEventListener('gesturechange', preventGesture);
    };

    // --- Selection ---------------------------------------------------------------
    const toggleSelected = (index: number, range: boolean) => {
        const photo = photos[index];
        if (!photo) return;
        const next = new Set(selected);
        if (range && lastToggledIndex >= 0) {
            // Shift: select everything between the last toggled photo and this one
            const [from, to] = [Math.min(lastToggledIndex, index), Math.max(lastToggledIndex, index)];
            for (let i = from; i <= to; i++) {
                const p = photos[i];
                if (p) next.add(p.guid);
            }
        } else if (next.has(photo.guid)) {
            next.delete(photo.guid);
        } else {
            next.add(photo.guid);
        }
        selected = next;
        lastToggledIndex = index;
    };

    const startSelecting = (index: number = -1) => {
        selecting = true;
        handleCloseAllModalsNow();
        if (index >= 0) toggleSelected(index, false);
    };

    const stopSelecting = () => {
        selecting = false;
        selected = new Set();
        lastToggledIndex = -1;
    };

    const runSelectionAction = async (action: () => Promise<void>, exitAfter: boolean) => {
        if (selectionBusy) return;
        selectionBusy = true;
        try {
            await action();
            if (exitAfter) stopSelecting();
        } catch (e) {
            console.error(e);
            alert((e as Error).message || 'Something went wrong');
        } finally {
            selectionBusy = false;
        }
    };

    const favoriteSelected = () => runSelectionAction(async () => {
        const makeFavorite = !allSelectedFavorites;
        const guids = selectedPhotos.map(p => p.guid);
        await bulk(makeFavorite ? 'favorite' : 'unfavorite', guids);
        const set = new Set(guids);
        photos = photos.map(p => p && set.has(p.guid) ? { ...p, isFavorite: makeFavorite } : p);
        chunkedPhotos = chunkArray(photos, chunkSize);
        // Unfavorited photos leave the Favorites view
        if (currentView === 'favorites' && !makeFavorite) await refreshMetadata('keep');
    }, currentView === 'favorites' && allSelectedFavorites);

    const trashSelected = () => runSelectionAction(async () => {
        await bulk(currentView === 'trash' ? 'restore' : 'trash', selectedPhotos.map(p => p.guid));
        await refreshMetadata('keep');
    }, true);

    const downloadSelected = () => runSelectionAction(async () => {
        await downloadMany(selectedPhotos.map(p => p.guid));
    }, true);

    const shareSelected = () => runSelectionAction(async () => {
        await shareMany(selectedPhotos);
    }, true);

    // Resets fadeout animation on element
    const resetClass = (el: HTMLElement, className: string) => {
        // Reset the animation by removing and re-adding the class
        el.classList.remove(className);
        void el.offsetWidth; // forces reflow so the animation can restart
        el.classList.add(className);
    }

    // Split any array into groups of n size
    const chunkArray = (array: Array<PhotoModel | undefined>, size: number) => {
        const chunked: Array<Array<PhotoModel | undefined>> = [];
        // Push empty row at top
        chunked.push([]);
        for (let i = 0; i < array.length; i += size) {
            chunked.push(array.slice(i, i + size));
        }
        return chunked;
    }

    // Rebuild the rows (chunked photos) from the dense photo array and recalculate row heights.
    // To be run when photo contents, chunk size or sort order changed.
    // When `compensate` is true the scroll offset is adjusted for height changes
    // above the viewport, so loading a range does not shift the current view.
    const rebuildRows = (compensate: boolean = false, freezeAbove: boolean = false) => {
        if (totalPhotos === 0) {
            chunkedPhotos = [];
            rowHeights = [80];
            rowTops = new Float64Array(1);
            activePlayingVideoGuids = [];
            cancelScrollDebounce();
            return;
        }
        chunkedPhotos = chunkArray(photos, chunkSize);
        calcRowHeights(showSquareThumbs, compensate, freezeAbove);
        activePlayingVideoGuids = [];
        // The rows changed under a pending settle: run it again for the new rows
        if (scrollDebounceTimer) {
            cancelScrollDebounce();
            scrollDebounceTimer = setTimeout(() => onScrollSettled(currentStartPhotoIndex, currentEndPhotoIndex), 100);
        }
    }

    // Height of the grid. iOS 26 Home Screen apps with viewport-fit=cover can report a
    // window shorter than the screen at launch (WebKit bug), which left a black strip at
    // the bottom; so take the largest value any API reports, use the screen size when
    // running standalone, and measure again whenever the viewport changes.
    const measureWindowHeight = () => {
        // outerHeight can be 0 while a tab loads in the background
        let h = Math.max(window.innerHeight, window.outerHeight || 0, document.documentElement.clientHeight);
        const standalone = window.matchMedia('(display-mode: standalone)').matches
            || (navigator as Navigator & { standalone?: boolean }).standalone === true;
        if (standalone && screen.width && screen.height) {
            const landscape = window.matchMedia('(orientation: landscape)').matches;
            h = Math.max(h, landscape ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height));
        }
        if (h > 0 && h !== windowHeight) windowHeight = h;
    };

    // Update max chunk size based on window width
    // To be run when window is resized, orientation changed or zooming in/out
    const updateMaxChunkSize = () => {
        maxChunkSize = window.innerWidth > 1200 ? 12 : 9;
    }

    // Sets new zoom level and updates chunked photos
    const zoomIn = () => {
        updateMaxChunkSize();
        if (chunkSize - minChunkSize > 0) {
            // Keep the photo in the middle of the screen in view across the zoom
            const anchor = datepickerIndex;
            chunkSize -= 2;
            setCookie('mphotos-zoomLevel', chunkSize.toString());
            updateThumbSize();
            rebuildRows();
            jumpToPhotoIndex(anchor);
        }
    }
    
    // Sets new zoom level and updates chunked photos
    const zoomOut = () => {
        updateMaxChunkSize();
        if (chunkSize < maxChunkSize) {
            // Keep the photo in the middle of the screen in view across the zoom
            const anchor = datepickerIndex;
            chunkSize += 2;
            setCookie('mphotos-zoomLevel', chunkSize.toString());
            updateThumbSize();
            rebuildRows();
            jumpToPhotoIndex(anchor);
        }
    }

    // Calculate row heights based on current chunk size, window width and thumbnail proportions.
    // Rows whose photos have not been downloaded yet are given an estimated height
    // (the average of the loaded rows), which is replaced with the real height as
    // soon as the range containing them arrives.
    const calcRowHeights = (useSquareThumbs: boolean = false, compensate: boolean = false, freezeAbove: boolean = false) => {
        updateMaxChunkSize();
        const windowInnerWidth = window.innerWidth;
        const maxImgWidth = windowInnerWidth / chunkSize;
        const oldHeights = rowHeights;
        const newHeights: number[] = [];

        // Row height 80px at the top
        newHeights.push(80);

        if (useSquareThumbs) {
            for (let i = 1; i < chunkedPhotos.length; ++i) {
                newHeights.push(maxImgWidth); // fixed size for square thumbs
            }
        } else {
            let heightSum = 0;
            let heightCount = 0;
            const unloadedRows: number[] = [];

            for (let i = 1; i < chunkedPhotos.length; ++i) {
                const chunk = chunkedPhotos[i];
                let maxHeight = 0;
                let hasLoadedPhotos = false;

                // Calculate the tallest thumbnail aspect ratio for current row/chunk
                for (let n = 0; n < chunk.length; ++n) {
                    const photo = chunk[n];
                    if (photo && photo.height && photo.width) {
                        hasLoadedPhotos = true;
                        const aspectRatio = photo.width / photo.height;
                        const h = maxImgWidth / aspectRatio;
                        maxHeight = h > maxHeight ? h : maxHeight;
                    }
                }

                if (hasLoadedPhotos) {
                    const height = +maxHeight.toFixed(0);
                    newHeights.push(height);
                    heightSum += height;
                    heightCount++;
                } else {
                    // No information about this range yet, assume a height for now
                    unloadedRows.push(i);
                    newHeights.push(0);
                }
            }

            const estimatedHeight = heightCount > 0
                ? Math.round(heightSum / heightCount)
                : Math.round(maxImgWidth);
            for (const row of unloadedRows) {
                newHeights[row] = estimatedHeight;
            }
        }

        // While scrolling, rows above the screen keep their height so the scroll
        // position does not have to move; the idle rebuild settles them
        if (freezeAbove) {
            for (let i = 1; i < currentStartPhotoIndex && i < newHeights.length; i++) {
                if (oldHeights[i] !== undefined) newHeights[i] = oldHeights[i];
            }
        }

        // Keep the first visible row anchored when heights above the viewport changed
        // (skipped while a scroll target is pending, the scroll target handles it)
        if (compensate && scrollToIndex === undefined && currentStartPhotoIndex > 1) {
            let delta = 0;
            for (let i = 1; i < currentStartPhotoIndex && i < newHeights.length; i++) {
                delta += newHeights[i] - (oldHeights[i] ?? newHeights[i]);
            }
            if (delta !== 0) {
                scrollOffset = currentScrollOffset + delta;
            }
        }

        rowHeights = newHeights;
        const tops = new Float64Array(newHeights.length + 1);
        for (let i = 0; i < newHeights.length; i++) tops[i + 1] = tops[i] + newHeights[i];
        rowTops = tops;
        if (totalPhotos > 0) virtualList?.recomputeSizes(0);
    }

    // Opens photo modal
    const openModal = (photo: PhotoModel, index: number) => {
        console.log("Opening photo modal for index:", index);
        currentPhotoIndex = index;
        isPhotoModalOpen = true;
    }

    // Handles touch start event
    const handleTouchStart = () => {
        isFingerDown = true;
    }

    // Handles touch end event
    const handleTouchEnd = () => {
        isFingerDown = false;
    }

    // Handles closing all modals
    const handleCloseAllModals = () => {
        if (isFingerDown && closeAllModalsFromParent == false) {
            closeAllModalsFromParent = true;
            // Reset after 10ms
            setTimeout(() => {
                closeAllModalsFromParent = false;
            }, 10);
        } else {
            closeAllModalsFromParent = false;
        }
    }

    // Close menus right away (not tied to a finger being down)
    const handleCloseAllModalsNow = () => {
        closeAllModalsFromParent = true;
        setTimeout(() => { closeAllModalsFromParent = false; }, 10);
    };

    // Slider closed: keep the grid on the photo that was shown last
    const handleSliderClosed = () => {
        isPhotoModalOpen = false;
        if (focusedIndex >= 0) focusedIndex = sliderIndex;
        if (sliderIndex >= 0 && sliderIndex < totalPhotos) revealPhoto(sliderIndex);
    };

    function cancelScrollDebounce() {
        if (scrollDebounceTimer) clearTimeout(scrollDebounceTimer);
        scrollDebounceTimer = null;
    }

    onDestroy(() => {
        cancelScrollDebounce();
        if (scrollIdleTimer) clearTimeout(scrollIdleTimer);
        loopClips.destroy();
        removeGridListeners();
        if (typeof window !== 'undefined') {
            window.removeEventListener('resize', measureWindowHeight);
            window.removeEventListener('orientationchange', measureWindowHeight);
            window.visualViewport?.removeEventListener('resize', measureWindowHeight);
            document.removeEventListener('visibilitychange', measureWindowHeight);
        }
    });

    function onScrollSettled(start: number, end: number) {
        isScrolling = false;
        const visible: string[] = [];
        const visibleSidecars: string[] = [];
        for (let i = start; i < end; i++) {
            const row = chunkedPhotos[i];
            if (row) {
                for (const photo of row) {
                    if (photo?.sidecarGuid) {
                        visible.push(photo.guid);
                        visibleSidecars.push(photo.sidecarGuid);
                    }
                }
            }
        }
        loopClips.visible = new Set(visibleSidecars);
        visibleSidecars.forEach(guid => loopClips.preload(guid));
        const oldPlaying = activePlayingVideoGuids;
        const newPlaying = visible.slice(0, 5);
        activePlayingVideoGuids = newPlaying;
        if (prevAutoPlayStatus) {
            const videos = document.getElementsByTagName('video');
            for (const video of Array.from(videos)) {
                video.play();
            }
            allVideosPaused = false;
            playLivePhotos = true;
            prevAutoPlayStatus = true;
        }
    }

    // Handles list item updates (for scroll position, setting datepicker index)
    const handleListItemUpdate = (e: ItemsUpdatedEvent) => {
        const { start, end } = e.detail;
        currentStartPhotoIndex = start;
        currentEndPhotoIndex = end;

        isScrolling = true;
        if (!allVideosPaused) pauseAllVideos();
        activePlayingVideoGuids = [];
        cancelScrollDebounce();
        scrollDebounceTimer = setTimeout(() => onScrollSettled(start, end), 100);

        updateDatePickerIndex(start + Math.floor((end - start) / 2));
        // The scroll position is saved in a cookie once scrolling stops (onScrollIdle)
        scheduleScrollIdle();

        // Download the metadata ranges that are visible (or about to be visible)
        fetchVisibleRanges(start, end);
    }

    // Ensure the ranges covering the given visible row span are downloaded
    const fetchVisibleRanges = (startRow: number, endRow: number) => {
        if (totalPhotos === 0) return;
        const firstPhoto = Math.max(0, (startRow - 1) * chunkSize);
        const lastPhoto = Math.min(totalPhotos - 1, (endRow - 1) * chunkSize + chunkSize - 1);
        if (lastPhoto >= firstPhoto) {
            ensureRangesForPhotos(firstPhoto, lastPhoto);
        }
    }

    // The row at the vertical middle of the screen. The rendered range from the
    // virtual list includes off-screen rows, so its middle is not the visual middle.
    const rowAtViewportMiddle = (fallback: number, scrollTop?: number): number => {
        const n = rowTops.length - 1;
        if (n <= 0) return fallback;
        if (scrollTop === undefined) {
            const el = listScroller();
            if (!el) return fallback;
            scrollTop = el.scrollTop;
        }
        const target = scrollTop + windowHeight / 2;
        // Last row whose top is at or above the target
        let lo = 0, hi = n - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (rowTops[mid] <= target) lo = mid; else hi = mid - 1;
        }
        return lo;
    };

    // Point the date picker at the middle row. Row 0 is the empty spacer row at the
    // top, photos start at row 1. Uses the row's last photo: after jumping to a
    // month, its first photo can share a row with the end of the previous month.
    const updateDatePickerIndex = (fallbackRow: number, scrollTop?: number): number => {
        const middleRow = rowAtViewportMiddle(fallbackRow, scrollTop);
        datepickerIndex = Math.max(0, Math.min(totalPhotos - 1, Math.max(0, middleRow - 1) * chunkSize + chunkSize - 1));
        return middleRow;
    };

    // Tracks the actual scroll position of the virtual list. Uses the capture phase
    // because the library does not emit its afterScroll event for programmatic scrolls,
    // and scroll events themselves do not bubble.
    const handleScrollCapture = (e: Event) => {
        const target = e.target as HTMLElement | null;
        if (target && target.classList && target.classList.contains('virtual-list-wrapper')) {
            currentScrollOffset = target.scrollTop;
            updateDatePickerIndex(currentStartPhotoIndex, currentScrollOffset);
            noteScroll();
        }
    };

    // A scroll event of the grid: the first one of a gesture closes open menus
    const noteScroll = () => {
        const now = performance.now();
        if (now - lastScrollAt > SCROLL_IDLE_MS) closeMenusOnScroll = true;
        lastScrollAt = now;
        scheduleScrollIdle();
    };

    const userScrolling = () => touchCount > 0 || performance.now() - lastScrollAt < SCROLL_IDLE_MS;

    const scheduleScrollIdle = () => {
        if (!scrollIdleTimer) scrollIdleTimer = setTimeout(onScrollIdle, SCROLL_IDLE_MS);
    };

    // Scrolling has stopped and no finger is down: catch up on deferred work
    const onScrollIdle = () => {
        scrollIdleTimer = null;
        if (userScrolling()) { scheduleScrollIdle(); return; }
        if (rowsDirty) {
            rowsDirty = false;
            rebuildRows(true);
        }
        const middleRow = rowAtViewportMiddle(currentStartPhotoIndex);
        if (middleRow !== savedScrollRow) {
            savedScrollRow = middleRow;
            setCookie('mphotos-scrollToIndex', middleRow.toString());
        }
        warmPlaceholdersNear();
    };

    // Decode the colour placeholders around the current position in the background,
    // so tiles that scroll into view have them ready
    const PLACEHOLDER_WARM_SPAN = 1000;
    const warmPlaceholdersNear = () => {
        if (totalPhotos === 0) return;
        const from = Math.max(0, datepickerIndex - PLACEHOLDER_WARM_SPAN);
        const to = Math.min(totalPhotos - 1, datepickerIndex + PLACEHOLDER_WARM_SPAN);
        const hashes: string[] = [];
        // Nearest first
        for (let d = 0; d <= PLACEHOLDER_WARM_SPAN; d++) {
            const a = photos[datepickerIndex + d], b = d > 0 ? photos[datepickerIndex - d] : undefined;
            if (datepickerIndex + d <= to && a?.thumbhash) hashes.push(a.thumbhash);
            if (datepickerIndex - d >= from && b?.thumbhash) hashes.push(b.thumbhash);
        }
        warmPlaceholders(hashes);
    };

    const trackTouches = (e: TouchEvent) => {
        touchCount = e.touches.length;
        if (touchCount === 0) scheduleScrollIdle();
    };

    // Tracks the actual scroll position, used as base for scroll compensation
    const handleAfterScroll = (e: CustomEvent<{ offset: number }>) => {
        currentScrollOffset = e.detail.offset;
        if (closeMenusOnScroll) {
            closeMenusOnScroll = false;
            handleCloseAllModals();
        }
    };
    
    // Format seconds as mm:ss
    function formatDuration(seconds: number): string {
        const m = Math.floor(seconds / 60);
        const s = Math.floor(seconds % 60);
        return `${m}:${s.toString().padStart(2, '0')}`;
    }

    const pauseAllVideos = () => 
    {
        const videos = document.getElementsByTagName('video');
        for (const video of Array.from(videos)) {
            video.pause();
        }
        allVideosPaused = true;
        prevAutoPlayStatus = playLivePhotos;
        playLivePhotos = false;
    }

    // Build query params reflecting the current filter and sort options
    const metadataParams = (): URLSearchParams => {
        const params = new URLSearchParams();
        if (filterTrash) params.set('trash', 'only');
        if (currentView === 'album' && currentAlbum) params.set('album', String(currentAlbum.id));
        if (filterFavorites) params.set('fav', '1');
        if (!filterAll) {
            const types: string[] = [];
            if (filterPhotos) types.push('photo');
            if (filterLivePhotos) types.push('live');
            if (filterVideos) types.push('video');
            if (filterShortVideos) types.push('short-video');
            if (types.length > 0) params.set('types', types.join(','));
        }
        if (order === 'asc') params.set('order', 'asc');
        if (cameraFilter) params.set('camera', cameraFilter);
        if (areaBbox) params.set('bbox', areaBbox.map(n => n.toFixed(5)).join(','));
        return params;
    }

    // Fetch a single metadata range from the server.
    // Returns null if the response is stale (filters/order changed while in flight).
    const requestRange = async (rangeIndex: number, version: number): Promise<RangeResult | null> => {
        const params = metadataParams();
        params.set('range', rangeIndex.toString());
        params.set('size', rangeSize.toString());
        const data = await fetchRange(params);
        if (!data || version !== dataVersion) return null;   // Failed, or superseded by a filter/sort change
        return data;
    };

    // Replace all client-side state with a fresh snapshot from the server
    const applySnapshot = (data: RangeResult) => {
        totalPhotos = data.total;
        rangeSize = data.rangeSize;
        dateIndex = data.dateIndex;
        photos = new Array<PhotoModel | undefined>(totalPhotos).fill(undefined);
        loadedRanges.clear();
        applyRangeData(data);
        rebuildRows(false);
    };

    // Store the photos of a fetched range in the dense photo array
    const applyRangeData = (data: RangeResult) => {
        const start = data.rangeIndex * data.rangeSize;
        for (let i = 0; i < data.photos.length; i++) {
            photos[start + i] = data.photos[i];
        }
        loadedRanges.add(data.rangeIndex);
    };

    // Apply a range that was fetched while scrolling. If the library size changed
    // in the meantime (e.g. new photos were indexed), fall back to a full snapshot.
    const applyRange = (data: RangeResult) => {
        if (data.total !== totalPhotos || data.rangeSize !== rangeSize) {
            applySnapshot(data);
            return;
        }
        applyRangeData(data);
        if (!userScrolling()) {
            rebuildRows(true);
            if (Math.abs(data.rangeIndex * rangeSize - datepickerIndex) <= PLACEHOLDER_WARM_SPAN + rangeSize) warmPlaceholdersNear();
            return;
        }
        // Scrolling: redraw now only if this range is on screen, keeping rows above
        // the screen as they are; everything else waits for the idle rebuild
        const first = data.rangeIndex * rangeSize;
        const last = first + data.photos.length - 1;
        const firstVisible = Math.max(0, (currentStartPhotoIndex - 1) * chunkSize);
        const lastVisible = currentEndPhotoIndex * chunkSize + chunkSize - 1;
        if (last >= firstVisible && first <= lastVisible) rebuildRows(false, true);
        rowsDirty = true;
        scheduleScrollIdle();
    };

    // Make sure the given range is downloaded; fetches it if needed
    const ensureRange = (rangeIndex: number): Promise<void> => {
        if (rangeIndex < 0 || rangeIndex * rangeSize >= totalPhotos) return Promise.resolve();
        if (loadedRanges.has(rangeIndex)) return Promise.resolve();
        const pending = pendingRanges.get(rangeIndex);
        if (pending) return pending;

        const version = dataVersion;
        const promise = requestRange(rangeIndex, version)
            .then(data => { if (data) applyRange(data); })
            .finally(() => { pendingRanges.delete(rangeIndex); });
        pendingRanges.set(rangeIndex, promise);
        return promise;
    };

    // Make sure all ranges covering photos [fromIndex, toIndex] are downloaded,
    // with one extra range of margin on each side
    const ensureRangesForPhotos = (fromIndex: number, toIndex: number, marginRanges: number = 1): Promise<void> => {
        if (totalPhotos === 0) return Promise.resolve();
        const from = Math.max(0, Math.min(fromIndex, toIndex));
        const to = Math.min(totalPhotos - 1, Math.max(fromIndex, toIndex));
        const firstRange = Math.max(0, Math.floor(from / rangeSize) - marginRanges);
        const lastRange = Math.min(
            Math.ceil(totalPhotos / rangeSize) - 1,
            Math.floor(to / rangeSize) + marginRanges
        );
        const promises: Promise<void>[] = [];
        for (let r = firstRange; r <= lastRange; r++) {
            promises.push(ensureRange(r));
        }
        return Promise.all(promises).then(() => undefined);
    };

    // After the first screen has loaded, quietly download the rest of the photo list
    // (about 12 KB compressed per 200 photos), nearest to the current position first.
    // Every photo then has its size and colour placeholder before it scrolls into
    // view, so fast scrolling shows placeholders instead of empty space, and the row
    // heights are exact. Stops when the filters or sort order change.
    const PREFETCH_WORKERS = 2;
    const prefetchAllRanges = (version: number) => {
        const nextRange = (): number => {
            const rangeCount = Math.ceil(totalPhotos / rangeSize);
            const here = Math.floor(Math.max(0, (currentStartPhotoIndex - 1) * chunkSize) / rangeSize);
            // Below the current position first (the usual scroll direction), then above
            for (let r = Math.max(0, here); r < rangeCount; r++) {
                if (!loadedRanges.has(r) && !pendingRanges.has(r)) return r;
            }
            for (let r = Math.min(here, rangeCount) - 1; r >= 0; r--) {
                if (!loadedRanges.has(r) && !pendingRanges.has(r)) return r;
            }
            return -1;
        };
        const worker = async () => {
            // Let the visible ranges and thumbnails go first
            await new Promise(r => setTimeout(r, 1500));
            while (version === dataVersion) {
                // Parsing and storing a range costs main-thread time: not during a scroll
                if (userScrolling()) { await new Promise(res => setTimeout(res, 200)); continue; }
                const r = nextRange();
                if (r < 0) return;
                await ensureRange(r);
                // A failed request: leave the rest to the normal on-scroll loading
                if (!loadedRanges.has(r)) return;
                await new Promise(res => setTimeout(res, 30));
            }
        };
        for (let i = 0; i < PREFETCH_WORKERS; i++) worker();
    };

    // Reload metadata from scratch; used on initial load and when filters or sort order change
    // 'keep' reloads in place (after trashing/restoring photos) without jumping to the top.
    const refreshMetadata = async (mode: 'initial' | 'filters' | 'sort' | 'keep'): Promise<void> => {
        const version = ++dataVersion;
        pendingRanges.clear();
        loadedRanges.clear();
        const data = await requestRange(0, version);
        if (!data || version !== dataVersion) return;
        applySnapshot(data);
        focusedIndex = Math.min(focusedIndex, totalPhotos - 1);
        prefetchAllRanges(version);

        if (mode === 'keep') {
            fetchVisibleRanges(currentStartPhotoIndex, currentEndPhotoIndex);
        } else if (mode !== 'initial' && totalPhotos > 0) {
            // Jump to the top of the (new) list
            setTimeout(() => {
                scrollToIndex = 0;
                setTimeout(() => { scrollToIndex = undefined; }, 300);
            }, 10);
        }
    };

    // Scroll to a photo index (used by the date picker). The range containing the
    // photo is downloaded (if not already) and the heights are updated along the way.
    const jumpToPhotoIndex = (photoIndex: number) => {
        const row = Math.floor(Math.max(0, photoIndex) / chunkSize) + 1; // +1: spacer row
        scrollToIndex = row;
        ensureRangesForPhotos(photoIndex, photoIndex, 1).finally(() => {
            setTimeout(() => { scrollToIndex = undefined; }, 300);
        });
    };

    // Change sort order; ranges are re-fetched from the server in the new order
    const setOrder = (latestFirst: boolean) => {
        order = latestFirst ? 'desc' : 'asc';
        refreshMetadata('sort');
    };

    const setFilters = (photos: boolean, videos: boolean, favorites: boolean, shortVideos: boolean, livePhotos: boolean, trash: boolean) => {
        filterPhotos = photos;
        filterVideos = videos;
        filterFavorites = favorites;
        filterShortVideos = shortVideos;
        filterLivePhotos = livePhotos;
        filterTrash = trash;
        filterAll = (!filterVideos && !filterFavorites && !filterShortVideos && !filterLivePhotos && !filterPhotos);
        setCookie('mphotos-filterPhotos', filterPhotos.toString());
        setCookie('mphotos-filterVideos', filterVideos.toString());
        setCookie('mphotos-filterFavorites', filterFavorites.toString());
        setCookie('mphotos-filterShortVideos', filterShortVideos.toString());
        setCookie('mphotos-filterLivePhotos', filterLivePhotos.toString());
    }

    const selectView = (view: View) => {
        if (view === 'places') {
            openMap();
            return;
        }
        if (view === 'albums') {
            openAlbums('browse');
            return;
        }
        mapOpen = false;
        currentAlbum = null;
        if (selecting) stopSelecting();
        currentView = view;
        if (view === 'library') setFilters(true, true, false, false, true, false);
        if (view === 'favorites') setFilters(true, true, true, false, true, false);
        if (view === 'trash') {
            // Area and camera filters do not apply to the trash
            areaBbox = null;
            cameraFilter = null;
            setFilters(false, false, false, false, false, true);
        }
        refreshMetadata('filters');
    };

    // --- Albums ------------------------------------------------------------------
    const showToast = (text: string) => {
        toast = text;
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { toast = ''; }, 2600);
    };

    const photosLabel = (n: number) => `${n} ${n === 1 ? 'photo' : 'photos'}`;

    const openAlbums = async (mode: 'browse' | 'pick') => {
        handleCloseAllModalsNow();
        mapOpen = false;
        albumsMode = mode;
        albumsOpen = true;
        albums = null;
        if (mode === 'browse') {
            albumSuggestions = null;
            // Suggestions are optional: a failure just shows none
            fetchAlbumSuggestions().then(list => { albumSuggestions = list; }).catch(() => { albumSuggestions = []; });
        }
        try {
            albums = await fetchAlbums();
        } catch (e) {
            albumsOpen = false;
            alert((e as Error).message);
        }
    };

    // The user picked folders to turn into albums
    const acceptAlbumSuggestions = (folders: string[]) => runAlbumAction(async () => {
        const { created } = await answerAlbumSuggestions(folders);
        [albums, albumSuggestions] = await Promise.all([fetchAlbums(), fetchAlbumSuggestions()]);
        showToast(`Created ${created} ${created === 1 ? 'album' : 'albums'}`);
    });

    const dismissAlbumSuggestion = (folder: string) => runAlbumAction(async () => {
        await answerAlbumSuggestions([], [folder]);
        albumSuggestions = (albumSuggestions ?? []).filter(s => s.folder !== folder);
    });

    const runAlbumAction = async (action: () => Promise<void>) => {
        if (albumBusy) return;
        albumBusy = true;
        try {
            await action();
        } catch (e) {
            console.error(e);
            alert((e as Error).message || 'Something went wrong');
        } finally {
            albumBusy = false;
        }
    };

    // Show an album in the grid (like a view, with every photo type)
    const showAlbum = (album: AlbumModel) => {
        if (selecting) stopSelecting();
        albumsOpen = false;
        mapOpen = false;
        areaBbox = null;
        cameraFilter = null;
        currentAlbum = album;
        currentView = 'album';
        setFilters(true, true, false, false, true, false);
        refreshMetadata('filters');
    };

    const addSelectionTo = (album: AlbumModel) => runAlbumAction(async () => {
        const guids = selectedPhotos.map(p => p.guid);
        await updateAlbumPhotos(album.id, guids);
        albumsOpen = false;
        stopSelecting();
        showToast(`Added ${photosLabel(guids.length)} to ${album.name}`);
    });

    const onAlbumChosen = (album: AlbumModel) => {
        if (albumsMode === 'pick') addSelectionTo(album);
        else showAlbum(album);
    };

    const onAlbumCreate = (name: string) => runAlbumAction(async () => {
        const guids = albumsMode === 'pick' ? selectedPhotos.map(p => p.guid) : [];
        const album = await createAlbum(name, guids);
        albumsOpen = false;
        if (albumsMode === 'pick') {
            stopSelecting();
            showToast(`Added ${photosLabel(guids.length)} to ${album.name}`);
        } else {
            showAlbum(album);
        }
    });

    const removeSelectedFromAlbum = () => runSelectionAction(async () => {
        if (!currentAlbum) return;
        const guids = selectedPhotos.map(p => p.guid);
        await updateAlbumPhotos(currentAlbum.id, [], guids);
        await refreshMetadata('keep');
        showToast(`Removed ${photosLabel(guids.length)} from ${currentAlbum.name}`);
    }, true);

    const downloadCurrentAlbum = () => runAlbumAction(async () => {
        if (currentAlbum) await downloadAlbum(currentAlbum.id);
    });

    const renameCurrentAlbum = () => runAlbumAction(async () => {
        if (!currentAlbum) return;
        const name = prompt('Album name', currentAlbum.name)?.trim();
        if (!name || name === currentAlbum.name) return;
        currentAlbum = await renameAlbum(currentAlbum.id, name);
    });

    const deleteCurrentAlbum = () => runAlbumAction(async () => {
        if (!currentAlbum) return;
        const ok = confirm(`Delete the album “${currentAlbum.name}”? The photos stay in your library.`);
        if (!ok) return;
        const name = currentAlbum.name;
        await deleteAlbum(currentAlbum.id);
        selectView('library');
        showToast(`Deleted the album ${name}`);
    });

    // The grid's type/favorite filters (not area/camera/trash), for the map counts
    $: mapFilters = (() => {
        const p = new URLSearchParams();
        if (currentView === 'favorites' || filterFavorites) p.set('fav', '1');
        if (!filterAll) {
            const types: string[] = [];
            if (filterPhotos) types.push('photo');
            if (filterLivePhotos) types.push('live');
            if (filterVideos) types.push('video');
            if (filterShortVideos) types.push('short-video');
            if (types.length > 0) p.set('types', types.join(','));
        }
        return p.toString();
    })();

    const openMap = async () => {
        if (selecting) stopSelecting();
        handleCloseAllModalsNow();
        if (!MapView) MapView = (await import('$components/MapView.svelte')).default;
        mapOpen = true;
    };

    const showArea = (bbox: [number, number, number, number]) => {
        areaBbox = bbox;
        mapOpen = false;
        if (currentView === 'trash') {
            selectView('library');
        } else {
            refreshMetadata('filters');
        }
    };

    const setCameraFilter = (camera: string | null) => {
        cameraFilter = camera;
        if (camera && currentView === 'trash') selectView('library');
        else refreshMetadata('filters');
    };

    const togglePlayLivePhotos = () => {
        playLivePhotos = !playLivePhotos;
        if (!playLivePhotos) {
            if (!allVideosPaused) pauseAllVideos();
            activePlayingVideoGuids = [];
        }
        else
        {
            onScrollSettled(currentStartPhotoIndex, currentEndPhotoIndex);
        }
        setCookie('mphotos-playLivePhotos', playLivePhotos.toString());
    }
</script>

{#if isPhotoModalOpen}
    <PhotoSlider 
        photos={photos} 
        photoIndex={currentPhotoIndex} 
        closeModal={handleSliderClosed} 
        onIndexChange={(i) => sliderIndex = i}
        shareSupported={shareSupported}
        nrToPreload={2}
        ensurePhotoLoaded={(index) => ensureRangesForPhotos(index, index)} />
{/if}
{#if onThisDayOpen}
    <PhotoSlider
        photos={onThisDay}
        photoIndex={onThisDayIndex}
        closeModal={() => onThisDayOpen = false}
        shareSupported={shareSupported}
        nrToPreload={2} />
{/if}
{#if mapOpen && MapView}
    <svelte:component this={MapView}
        initialBbox={areaBbox}
        filters={mapFilters}
        on:close={() => mapOpen = false}
        on:showArea={(e) => showArea(e.detail)} />
{/if}
<Options
    currentChunkSize={chunkSize}
    maxChunkSize={maxChunkSize}
    minChunkSize={minChunkSize}
    orderCallback={(latestFirst) => {
        setOrder(latestFirst);
    }}
    zoomInCallback={() => {
        zoomIn();
    }}
    zoomOutCallback={() => {
        zoomOut();
    }}
    toggleSquareProportionsCallback={() => {
        showSquareThumbs = !showSquareThumbs;
        calcRowHeights(showSquareThumbs, true);
        setCookie('mphotos-squareProportions', showSquareThumbs.toString());
    }}
    closeFromParent={closeAllModalsFromParent}
    isVideoFiltered={filterVideos}
    isFavoriteFiltered={filterFavorites}
    isShowingAll={filterAll}
    arePhotosSquare={showSquareThumbs}
    isShortVideosFiltered={filterShortVideos}
    isPhotosFiltered={filterPhotos}
    isLivePhotosFiltered={filterLivePhotos}
    playLivePhotos={playLivePhotos}
    togglePlayLivePhotosCallback={() => {
        togglePlayLivePhotos();
    }}
    camera={cameraFilter}
    cameraCallback={setCameraFilter}
    selectCallback={() => startSelecting()}
/>
{#if initialLoaded}
<DatePicker 
    dateIndex={dateIndex} 
    photoIndex={datepickerIndex} 
    total={totalPhotos}
    on:setScroll={(e) => {jumpToPhotoIndex(e.detail)}}
    closeFromParent={closeAllModalsFromParent}
/>
{/if}
<TopChips
    onThisDay={currentView === 'library' && !areaBbox && !cameraFilter ? onThisDay : []}
    areaActive={!!areaBbox}
    camera={cameraFilter}
    albumName={currentView === 'album' ? currentAlbum?.name ?? null : null}
    closeFromParent={closeAllModalsFromParent}
    on:leaveAlbum={() => selectView('library')}
    on:downloadAlbum={downloadCurrentAlbum}
    on:renameAlbum={renameCurrentAlbum}
    on:deleteAlbum={deleteCurrentAlbum}
    on:open={(e) => { onThisDayIndex = e.detail.index; onThisDayOpen = true; }}
    on:clearArea={() => { areaBbox = null; refreshMetadata('filters'); }}
    on:clearCamera={() => setCameraFilter(null)}
    on:editArea={openMap}
/>

<div id="virtual-list-wrapper" style="height: {windowHeight}px">
    {#if !initialLoaded}
        <div class="loading" aria-label="Loading photos"></div>
    {:else if chunkedPhotos.length === 0}
        <div class="no-photos-available glass">
            <p>{areaBbox || cameraFilter ? 'No photos match this filter'
                : currentView === 'trash' ? 'Trash is empty'
                : currentView === 'album' ? 'This album is empty. Select photos in the library and add them with the album button.'
                : currentView === 'favorites' ? 'No favorites yet' : 'No photos match this filter'}</p>
        </div>
    {:else}
    <div id="virtual-list-container">
        <VirtualList 
            bind:this={virtualList}
            width="100%" 
            height={windowHeight}
            itemCount={chunkedPhotos.length} 
            itemSize={rowHeights}
            scrollToAlignment='center'
            scrollToBehaviour='instant'
            overscanCount={overscan}
            on:itemsUpdated={handleListItemUpdate}
            on:afterScroll={handleAfterScroll}
            {scrollToIndex}
            {scrollOffset}
            >

        <div slot="item" let:index let:style {style}>
            <div class="grid-row" style="--columns: {chunkSize}">
                {#each chunkedPhotos[index] as currentPhotoMeta, itemIndex}
                    {@const photoIndex = (index-1)*chunkSize + itemIndex}
                    <div class="cell">
                        {#if currentPhotoMeta}
                            <PhotoTile
                                photo={currentPhotoMeta}
                                rowHeight={rowHeights[index] ?? 80}
                                cellWidth={cellWidth}
                                square={showSquareThumbs}
                                size={thumbSize}
                                loopUrl={currentPhotoMeta.sidecarGuid && chunkSize <= 5 ? blobUrlCache[currentPhotoMeta.sidecarGuid] : undefined}
                                autoplay={playLivePhotos}
                                selecting={selecting}
                                selected={selected.has(currentPhotoMeta.guid)}
                                focused={focusedIndex === photoIndex}
                                on:open={() => openModal(currentPhotoMeta, photoIndex)}
                                on:toggle={(e) => { if (!selecting) startSelecting(); toggleSelected(photoIndex, e.detail.shift); }}
                                on:longpress={() => { if (!selecting) startSelecting(photoIndex); else toggleSelected(photoIndex, true); armDragAfterLongPress(photoIndex); }}
                            />
                        {/if}
                    </div>
                {/each}
            </div>
        </div>

        </VirtualList>
    </div>
    {/if}
</div>

{#if selecting}
    <SelectionBar
        count={selectedPhotos.length}
        allFavorites={allSelectedFavorites}
        inTrash={currentView === 'trash'}
        inAlbum={currentView === 'album'}
        canShare={shareSupported}
        busy={selectionBusy || albumBusy}
        on:addToAlbum={() => openAlbums('pick')}
        on:removeFromAlbum={removeSelectedFromAlbum}
        on:favorite={favoriteSelected}
        on:trash={trashSelected}
        on:download={downloadSelected}
        on:share={shareSelected}
        on:cancel={stopSelecting} />
{:else}
    <BottomBar active={mapOpen ? 'places' : albumsOpen || currentView === 'album' ? 'albums' : currentView}
        raised={mapOpen} on:select={(e) => selectView(e.detail)} />
{/if}

{#if albumsOpen}
    <AlbumsSheet {albums} mode={albumsMode} pickCount={selectedPhotos.length} busy={albumBusy}
        suggestions={albumsMode === 'browse' ? albumSuggestions : null}
        on:acceptSuggestions={(e) => acceptAlbumSuggestions(e.detail)}
        on:dismissSuggestion={(e) => dismissAlbumSuggestion(e.detail)}
        on:choose={(e) => onAlbumChosen(e.detail)}
        on:create={(e) => onAlbumCreate(e.detail)}
        on:close={() => albumsOpen = false} />
{/if}

{#if toast}
    <div class="toast glass" role="status" transition:fade={{ duration: 180 }}>{toast}</div>
{/if}

<style>
    .bg-black {
        background-color: #121212;
        color: #e0e0e0;
    }

    #virtual-list-wrapper {
        position: absolute;
        width: 100%;
        min-height: 100lvh;
        z-index: -1000;
    }

    /* Live pinch: see setPinchStyle */
    #virtual-list-container :global(.virtual-list-inner) {
        transform: var(--pinch-transform, none);
        transform-origin: var(--pinch-origin, 50% 0);
    }
    #virtual-list-container:global(.pinching) :global(.virtual-list-inner) { will-change: transform; }
    #virtual-list-container:global(.pinch-settle) :global(.virtual-list-inner) {
        transition: transform 260ms cubic-bezier(0.2, 0.9, 0.3, 1);
    }

    #virtual-list-container {
        overflow-x: hidden;
        touch-action: pan-y;
        /* background-color: black; */
        z-index: -1;
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
    }

    /* One row of the grid: equal columns, photos centered in each */
    .grid-row {
        display: grid;
        grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
        height: 100%;
        width: 100%;
    }
    .cell {
        display: flex;
        justify-content: center;
        align-items: flex-start;
        min-width: 0;
    }

    /* Small spinner while the library loads (the first load after a restart rescans it) */
    .loading {
        position: absolute;
        top: 50%;
        left: 50%;
        width: 28px;
        height: 28px;
        margin: -14px 0 0 -14px;
        border-radius: 50%;
        border: 2.5px solid rgba(127, 127, 127, 0.25);
        border-top-color: rgba(127, 127, 127, 0.8);
        animation: spin 0.9s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }

    .toast {
        position: fixed;
        left: 50%;
        bottom: max(84px, calc(env(safe-area-inset-bottom, 0px) + 76px));
        transform: translateX(-50%);
        z-index: 50;
        max-width: calc(100vw - 32px);
        padding: 10px 16px;
        border-radius: 18px;
        font-size: 14px;
        font-weight: 500;
        text-align: center;
        pointer-events: none;
    }

    .no-photos-available {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        padding: 10px 18px;
        border-radius: 14px;
        font-size: 15px;
        text-align: center;
    }
    .no-photos-available p { margin: 0; }

</style>