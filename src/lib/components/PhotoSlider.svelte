<script lang="ts">
  import { onMount, onDestroy  } from "svelte";
  import type { PhotoInfo, PhotoModel }from "$api";
  import { slide } from 'svelte/transition';
  import { toggle, downloadOne, shareMany, fetchInfo } from '$lib/client/api';

  export let photos: Array<PhotoModel | undefined> = [];
  export let closeModal = () => {}; // Feedback close to parent
  export let photoIndex: number = 0; // Start index in photos array
  export let nrToPreload: number = 1; // Number of photos to preload on each side
  export let ensurePhotoLoaded: ((index: number) => void) | undefined = undefined; // Ask parent to fetch metadata for a photo index not loaded yet
  export let onIndexChange: ((index: number) => void) | undefined = undefined; // Tell the parent which photo is shown
  export let shareSupported: boolean = false;

  let currentIndex = photoIndex;
  // Clamp preload count so wrapped indexes never collide (keyed each blocks require unique keys)
  $: preloadCount = Math.min(nrToPreload, Math.max(0, Math.floor((photos.length - 1) / 2)));
  $: preloadIndexes = Array.from({ length: preloadCount * 2 + 1 }, (_, i) => wrap(currentIndex - preloadCount + i));
  $: preloadPhotos = preloadIndexes.map(i => photos[i]);
  $: currentPhoto = photos[currentIndex] ?? null;
  $: onIndexChange?.(currentIndex);

  // The original photo, loaded in the background as soon as the photo is zoomed in
  // (the slider shows the 1200px medium image otherwise) and swapped in once it is
  // decoded. HEIC is converted to a full-size JPEG by the server.
  let fullSrc: Record<string, string> = {};
  let loadingFull = new Set<string>();
  $: if (scale > 1.05 && currentPhoto && currentPhoto.type === 'photo') loadFull(currentPhoto.guid);
  function loadFull(guid: string) {
    if (fullSrc[guid] || loadingFull.has(guid)) return;
    loadingFull.add(guid);
    const img = new Image();
    img.src = `/api/photos/${guid}/full`;
    // Decode off the main thread before swapping it in, and wait for a running zoom
    // animation to finish, so the swap never stalls a frame mid-animation
    img.decode()
      .then(async () => {
        while (zooming) await new Promise(r => setTimeout(r, 50));
        fullSrc = { ...fullSrc, [guid]: img.src };
      })
      .catch(() => {})
      .finally(() => loadingFull.delete(guid));
  }

  // Camera, lens and position for the details panel
  let info: PhotoInfo | null = null;
  let infoGuid: string | null = null;
  $: if (isDetailsShown && currentPhoto && infoGuid !== currentPhoto.guid) loadInfo(currentPhoto.guid);
  async function loadInfo(guid: string) {
    infoGuid = guid;
    info = null;
    const result = await fetchInfo(guid);
    if (infoGuid === guid) info = result;
  }

  // Double-click (mouse) or double-tap (touch) zooms in on that spot, and back out
  const ZOOM_SCALE = 2.5;
  const ZOOM_MS = 320;      // keep in step with .zooming in the styles
  let zooming = false;      // a double-tap/double-click zoom is animating
  let zoomingTimer: ReturnType<typeof setTimeout> | undefined;
  let mouseDrag: { x: number; y: number; tx: number; ty: number } | null = null;
  let lastDoubleTapAt = 0;
  // Keeps a pan offset inside the zoomed photo, so its edges stop at the screen
  // edges (a wide photo cannot be dragged up into the black bars above it)
  let sliderEl: HTMLElement;
  const shownPhotoSize = (): { w: number; h: number } => {
    const vw = viewportWidth, vh = window.innerHeight;
    const img = sliderEl?.querySelector('img.slide.current') as HTMLImageElement | null;
    if (!img || !img.naturalWidth || !img.naturalHeight) return { w: vw, h: vh };
    const fit = Math.min(vw / img.naturalWidth, vh / img.naturalHeight);
    return { w: img.naturalWidth * fit, h: img.naturalHeight * fit };
  };
  const clampPan = (tx: number, ty: number, s: number) => {
    const { w, h } = shownPhotoSize();
    const limitX = Math.max(0, (w * s - viewportWidth) / (2 * s));
    const limitY = Math.max(0, (h * s - window.innerHeight) / (2 * s));
    return { x: Math.max(-limitX, Math.min(limitX, tx)), y: Math.max(-limitY, Math.min(limitY, ty)) };
  };
  function toggleZoomAt(clientX: number, clientY: number) {
    if (isVideoPlaying) return;
    if (scale > 1) {
      scale = 1; translateX = 0; translateY = 0;
    } else {
      // Keep the tapped point under the finger: the transform is scale(s) translate(t),
      // so a point d from the centre lands at s * (d + t)
      const dx = clientX - viewportWidth / 2;
      const dy = clientY - window.innerHeight / 2;
      const t = clampPan(dx * (1 - ZOOM_SCALE) / ZOOM_SCALE, dy * (1 - ZOOM_SCALE) / ZOOM_SCALE, ZOOM_SCALE);
      scale = ZOOM_SCALE; translateX = t.x; translateY = t.y;
    }
    lastScale = scale;
    lastTranslateX = translateX;
    lastTranslateY = translateY;
    animating = true;
    zooming = true;
    clearTimeout(zoomingTimer);
    zoomingTimer = setTimeout(() => { zooming = false; }, ZOOM_MS + 50);
  }
  function onDoubleClick(e: MouseEvent) {
    // Touch browsers may also send a dblclick after a double tap, already handled
    if (Date.now() - lastDoubleTapAt < 800) return;
    toggleZoomAt(e.clientX, e.clientY);
  }

  // Touch double tap: two short taps close together in time and place
  let tapStart: { x: number; y: number; at: number } | null = null;
  let lastTap: { x: number; y: number; at: number } | null = null;
  const isControl = (target: EventTarget | null) =>
    target instanceof Element && !!target.closest('button, a, input, .details, .controls, video');
  function trackTapStart(e: TouchEvent) {
    tapStart = e.touches.length === 1 && !isControl(e.target)
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY, at: Date.now() }
      : null;
  }
  function trackTapMove(e: TouchEvent) {
    if (!tapStart) return;
    if (e.touches.length !== 1 || Math.hypot(e.touches[0].clientX - tapStart.x, e.touches[0].clientY - tapStart.y) > 10) tapStart = null;
  }
  // Returns true when this touch end completed a double tap
  function trackTapEnd(e: TouchEvent): boolean {
    const start = tapStart;
    tapStart = null;
    if (!start || e.touches.length > 0 || Date.now() - start.at > 300) { lastTap = null; return false; }
    const now = Date.now();
    if (lastTap && now - lastTap.at < 320 && Math.hypot(start.x - lastTap.x, start.y - lastTap.y) < 40) {
      lastTap = null;
      lastDoubleTapAt = now;
      return true;
    }
    lastTap = { x: start.x, y: start.y, at: now };
    return false;
  }
  function onMouseDown(e: MouseEvent) {
    if (scale <= 1 || e.button !== 0) return;
    e.preventDefault();
    animating = false;
    mouseDrag = { x: e.clientX, y: e.clientY, tx: translateX, ty: translateY };
  }
  function onMouseMove(e: MouseEvent) {
    if (!mouseDrag) return;
    const t = clampPan(mouseDrag.tx + (e.clientX - mouseDrag.x) / scale, mouseDrag.ty + (e.clientY - mouseDrag.y) / scale, scale);
    translateX = t.x;
    translateY = t.y;
  }
  function onMouseUp() {
    if (!mouseDrag) return;
    mouseDrag = null;
    lastTranslateX = translateX;
    lastTranslateY = translateY;
  }

  let sharing = false;
  async function shareCurrent() {
    if (!currentPhoto || sharing) return;
    sharing = true;
    try { await shareMany([currentPhoto]); } catch (e) { console.error(e); } finally { sharing = false; }
  }

  const coordinate = (n: number, pos: string, neg: string) => `${Math.abs(n).toFixed(4)}° ${n >= 0 ? pos : neg}`;

  // Request the metadata of the current and surrounding photos when their range is not loaded yet
  $: ensureLoaded(currentIndex, preloadIndexes);
  const ensureLoaded = (index: number, preload: number[]) => {
    if (!ensurePhotoLoaded) return;
    for (const i of [index, ...preload]) {
      if (i >= 0 && i < photos.length && photos[i] === undefined) {
        ensurePhotoLoaded(i);
      }
    }
  };

  // Reactive array of transform strings — recalculated when any dependency changes
  $: transforms = preloadPhotos.map((photo, i) => {
    const relIndex = i - preloadCount; // 0 for current, negative = left, positive = right
    const offset = relIndex * (viewportWidth + 10); // px offset from center

    if (i === preloadCount) {
      // current slide uses scale / translateX / translateY / rotate and diffX/diffY
      // ensure px units are present
      // The offset is written in screen pixels before the scale (same result as
      // scale() then translate()), so when a zoom animates, scale and offset move
      // in step and the zoomed spot stays put instead of swinging in an arc
      return `translate(${(-diffX + translateX) * scale}px, ${(-diffY + translateY) * scale}px) scale(${scale}) rotate(${rotate}deg)`;
    } else {
      // other slides: keep them at scale 1 and only offset horizontally
      return `translate(${-diffX + offset}px, 0px) scale(1) rotate(0deg)`;
    }
  });

  let isVideoPlaying: boolean = false;
  let videoRef: HTMLVideoElement | undefined;
  let videoPaused = true;
  let videoCurrentTime = 0;
  let videoDuration = 0;
  let controlsVisible = true;
  let controlsHideTimeout: ReturnType<typeof setTimeout>;

  function showControls() {
    controlsVisible = true;
    clearTimeout(controlsHideTimeout);
    controlsHideTimeout = setTimeout(() => { controlsVisible = false; }, 3000);
  }

  function togglePlay() {
    if (!videoRef) return;
    if (videoRef.paused) {
      videoRef.play();
    } else {
      videoRef.pause();
    }
  }

  function skip(seconds: number) {
    if (!videoRef) return;
    videoRef.currentTime = Math.max(0, Math.min(videoDuration, videoRef.currentTime + seconds));
  }

  function seek(e: MouseEvent) {
    if (!videoRef) return;
    const bar = e.currentTarget as HTMLElement;
    const rect = bar.getBoundingClientRect();
    const pos = (e.clientX - rect.left) / rect.width;
    videoRef.currentTime = pos * videoDuration;
  }

  function onVideoEnded() {
    isVideoPlaying = false;
    videoPaused = true;
  }

  function onVideoTimeUpdate(e: Event) {
    const video = e.target as HTMLVideoElement;
    videoCurrentTime = video.currentTime;
    videoPaused = video.paused;
  }

  function onVideoLoadedMetadata(e: Event) {
    const video = e.target as HTMLVideoElement;
    videoDuration = video.duration || 0;
  }

  $: videoProgressPct = videoDuration ? (videoCurrentTime / videoDuration) * 100 : 0;

  $: viewportWidth = Math.max(document.documentElement.clientWidth || 0, window.innerWidth || 0);
  $: if (isVideoPlaying) showControls();
  let isDetailsShown: boolean = false;
  let slideshowOpacity = 1; // Opacity of entire slideshow, used when dragging up/down to close
  const amountOfPixelsToClose = 100; // Pixels to drag before closing
  const amountOfPixelsForFadeout = 150; // Pixels to drag until opacity 100%
  const amountOfPixelsToActivateFade = 20; // Pixels to drag before begin fading
  const amountOfPixelsToSwitchPhoto = 50; // Pixels to drag before switching photo

  onMount(() => {
    currentIndex = photoIndex;
    document.addEventListener("keyup", keyPressUp);
    window.addEventListener("resize", handleResize);
    
    // Show elements again immediately on user action
    ['click', 'touchstart', 'mousemove'].forEach(event => {
      document.addEventListener(event, () => {
        const els = document.getElementsByClassName('fadeout') as HTMLCollectionOf<HTMLElement>;
        const els5s = document.getElementsByClassName('fadeout5s') as HTMLCollectionOf<HTMLElement>;
        Array.from(els).forEach(el => {
          el.style.opacity = '1';  // instantly show
          resetFade(el);           // restart fade timer
        });
        Array.from(els5s).forEach(el => {
          el.style.opacity = '1';  // instantly show
          resetFade5s(el);         // restart fade timer
        });
      });
    });
  });

  onDestroy(() => {
    clearTimeout(controlsHideTimeout);
    cancelSlide();
    window.removeEventListener("resize", handleResize);
    document.removeEventListener("keyup", keyPressUp);
  });

  // Helper to wrap index around
  const wrap = (i: number) => (i + photos.length) % photos.length;
  
  const resetFade = (el: HTMLElement) => {
    // Reset the animation by removing and re-adding the class
    el.classList.remove('fadeout');
    void el.offsetWidth; // forces reflow so the animation can restart
    el.classList.add('fadeout');
  }
  
  const resetFade5s = (el: HTMLElement) => {
    // Reset the animation by removing and re-adding the class
    el.classList.remove('fadeout5s');
    void el.offsetWidth; // forces reflow so the animation can restart
    el.classList.add('fadeout5s');
  }
  
  const keyPressUp = (key: KeyboardEvent) => {
    // console.log(key.code)
    // Reset fade for fadeout5s
    const els5s = document.getElementsByClassName('fadeout5s') as HTMLCollectionOf<HTMLElement>;
    Array.from(els5s).forEach(el => {
      el.style.opacity = '1';  // instantly show
      resetFade5s(el);         // restart fade timer
    });
    
    if (isVideoPlaying) {
      showControls();
      if (key.code=='Space' || key.code=='KeyK') {
        key.preventDefault();
        togglePlay();
        return;
      }
      if (key.code=='KeyJ') {
        skip(-5);
        return;
      }
      if (key.code=='KeyL') {
        skip(5);
        return;
      }
      if (key.code=='Escape') {
        isVideoPlaying = false;
        return;
      }
      if (key.code=='ArrowLeft') {
        slideTo(-1);
        return;
      }
      if (key.code=='ArrowRight') {
        slideTo(1);
        return;
      }
      return;
    }

    if (key.code=='KeyK' && currentPhoto && (currentPhoto.type === 'video' || currentPhoto.type === 'short-video')) {
      isVideoPlaying = true;
      return;
    }

    if (key.code=='ArrowRight') {
      slideTo(1);
    }
    if (key.code=='ArrowLeft') {
      slideTo(-1);
    }
    if (key.code=='Escape') {
      resetSlider();
      closeModal();
    }
    if (key.code=='Space') {
      resetSlider();
      closeModal();
    }
    if (key.code=='KeyI') {
      isDetailsShown = !isDetailsShown;
    }
    if (key.code=='KeyF') {
      setCurrentAsFavorite();
    }
    if (key.code=='KeyD') {
      setCurrentToTrash();
    }
  }
  
  const getDateFormattedLong = (photo: PhotoModel | null | undefined) => {
    if (photo == null || photo.dateTaken == null) {
      return "";
    }
    // error-no-date-found
    if (photo.dateTaken.split(' ')[1] == null) {
      return photo.dateTaken.split(' ')[0];
    }
    
    return photo.dateTaken;
  }
  
  const next = () => {
    isVideoPlaying = false;
    scale = 1; // Reset scale on photo change
    translateX = 0;
    translateY = 0;
    lastTranslateX = 0;
    lastTranslateY = 0;
    currentIndex = wrap(currentIndex + 1);
  }
  
  const prev = () => {
    isVideoPlaying = false;
    scale = 1; // Reset scale on photo change
    translateX = 0;
    translateY = 0;
    lastTranslateX = 0;
    lastTranslateY = 0;
    currentIndex = wrap(currentIndex - 1);
  }
  
  // Arrow buttons: switch at once. A tap on a button ends as a touch on the slider,
  // which turns the slide transition on, so turn it off before moving.
  const nextInstant = () => { cancelSlide(); animating = false; diffX = 0; next(); };
  const prevInstant = () => { cancelSlide(); animating = false; diffX = 0; prev(); };

  // Arrow keys: slide the neighbouring photo in, like a swipe
  let slideTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelSlide = () => {
    if (slideTimer) { clearTimeout(slideTimer); slideTimer = null; }
  };
  const slideTo = (dir: 1 | -1) => {
    if (slideTimer) return; // one slide at a time while a key is held
    scale = 1; lastScale = 1;
    translateX = 0; translateY = 0; lastTranslateX = 0; lastTranslateY = 0;
    animating = true;
    diffX = dir * (viewportWidth + 10);
    slideTimer = setTimeout(() => {
      slideTimer = null;
      animating = false;
      diffX = 0;
      dir === 1 ? next() : prev();
    }, 200);
  };

  // Touch handling
  let startX = 0;
  let startY = 0;
  let diffX = 0; // For swiping between photos
  let diffY = 0; // For swiping between photos
  let rotate = 0; // For rotating when dragging up/down
  let startDistance = 0; // For pinch to zoom
  let pinchAnchor: { x: number; y: number } | null = null; // Photo point held under the pinch
  let scale = 1; // For pinch to zoom
  let lastScale = 1; // For pinch to zoom
  let translateX = 0; // For panning when zoomed
  let translateY = 0; // For panning when zoomed
  let lastTranslateX = 0; // For panning when zoomed
  let lastTranslateY = 0; // For panning when zoomed
  let animating = false; // Whether an animation is in progress
  let changingSlide = false; // Whether we are in the process of changing slide
  let closingSlide = false; // Whether we are in the process of closing slide
  let closeOnTouchEnd = false; // Whether to close modal on touch end
  let nextOnTouchEnd = false; // Whether to go to next photo on touch end
  let prevOnTouchEnd = false; // Whether to go to previous photo on touch end
  let hasSwitchedDetailsInfo = false; // To prevent multiple toggles of info on single swipe

  const getDistance = (touches: TouchList) => {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.hypot(dx, dy);
  }

  const onTouchStart = (e: TouchEvent) => {
    animating = false;
    trackTapStart(e);

    // Enable pinch to zoom on current photo
    if (e.touches.length === 2)
    {
      startDistance = getDistance(e.touches);
      lastScale = scale;
      // The photo point under the pinch midpoint, in unscaled photo coordinates
      // relative to the centre (a point d lands on screen at centre + s * (d + t))
      const mx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - viewportWidth / 2;
      const my = (e.touches[0].clientY + e.touches[1].clientY) / 2 - window.innerHeight / 2;
      pinchAnchor = { x: mx / scale - translateX, y: my / scale - translateY };
    }
    else if (e.touches.length === 1) {
      startX = e.touches[0].clientX - lastTranslateX;
      startY = e.touches[0].clientY - lastTranslateY;
    }
  }

  const onTouchMove = (e: TouchEvent) => {
    trackTapMove(e);
    // Disable video playing on touch move
    isVideoPlaying = false;

    // Pinch-to-zoom on current photo
    if (e.touches.length === 2) {
      const distance = getDistance(e.touches);
      scale = Math.min(Math.max(lastScale * (distance / startDistance), 1), 4);
      // Keep the anchored photo point under the (moving) midpoint
      if (pinchAnchor && scale > 1) {
        const mx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - viewportWidth / 2;
        const my = (e.touches[0].clientY + e.touches[1].clientY) / 2 - window.innerHeight / 2;
        translateX = mx / scale - pinchAnchor.x;
        translateY = my / scale - pinchAnchor.y;
      }
      // Replace current photo src with fullsize img
      // currentPhoto.src = photos[currentIndex].full?? photos[currentIndex].medium;
    }
    // One finger, drag to pan
    else if (e.touches.length === 1 && scale > 1.05)
    {
      // Follow the finger from where the pan started (startX/Y include the last offset)
      const dx = e.touches[0].clientX - (startX + lastTranslateX);
      const dy = e.touches[0].clientY - (startY + lastTranslateY);
      const t = clampPan(lastTranslateX + dx / scale, lastTranslateY + dy / scale, scale);
      translateX = t.x;
      translateY = t.y;
    }
    // One finger, swipe to change photo, down to close, up to show info
    else
    {
      diffX = startX + lastTranslateX - e.touches[0].clientX;
      diffY = startY + lastTranslateY - e.touches[0].clientY;

      nextOnTouchEnd = false;
      prevOnTouchEnd = false;
      if (changingSlide) {
        diffY = 0; // No vertical movement when changing slide
      }
      else if (closingSlide) {
        diffX = 0; // No horizontal movement when closing slide
      }
      // Go to next/prev photo if beyond threshold
      if (!closingSlide && diffX > amountOfPixelsToSwitchPhoto) {
        changingSlide = true;
        nextOnTouchEnd = true;
      } else if (!closingSlide && diffX < -amountOfPixelsToSwitchPhoto) {
        changingSlide = true;
        prevOnTouchEnd = true;
      }
      // Drag down to close
      if(!changingSlide && Math.abs(diffY) > amountOfPixelsToActivateFade && diffY < amountOfPixelsToActivateFade) {
        isDetailsShown = false;
        // Start dragging photo up to close
        closingSlide = true;
        scale = 1 - Math.abs(diffY)/1000;
        rotate = diffY/20;
        const scaleFactor = 1.5; // above 1 to make fade slower
        slideshowOpacity = scaleFactor * (amountOfPixelsForFadeout - Math.abs(diffY)) / amountOfPixelsForFadeout;
        if(Math.abs(diffY) > amountOfPixelsToClose) {
          closeOnTouchEnd = true;
        }
        else {
          closeOnTouchEnd = false;
        }
      }
      // Drag up to show info
      if (!changingSlide && Math.abs(diffY) > amountOfPixelsToActivateFade && diffY > amountOfPixelsToActivateFade) {
        closingSlide = true;
        if (!hasSwitchedDetailsInfo) {
          isDetailsShown = !isDetailsShown;
          hasSwitchedDetailsInfo = true;
        }
      }
    }
  }

  const onTouchEnd = (e: TouchEvent) => {
    if (trackTapEnd(e)) {
      const t = e.changedTouches[0];
      hasSwitchedDetailsInfo = false;
      diffX = 0; diffY = 0;
      changingSlide = false; closingSlide = false;
      nextOnTouchEnd = false; prevOnTouchEnd = false; closeOnTouchEnd = false;
      toggleZoomAt(t.clientX, t.clientY);
      return;
    }
    pinchAnchor = null;
    if (e.touches.length > 0) {
      // A finger lifted mid-gesture (e.g. one of a pinch): keep the photo where it
      // is and let the remaining finger pan from here; settle when the last lifts
      animating = false;
      lastScale = scale;
      lastTranslateX = translateX;
      lastTranslateY = translateY;
      startX = e.touches[0].clientX - lastTranslateX;
      startY = e.touches[0].clientY - lastTranslateY;
      if (e.touches.length === 2) onTouchStart(e);
      return;
    }
    hasSwitchedDetailsInfo = false;
    diffX = 0;
    diffY = 0;
    animating = true;
    if (scale > 1 && !closingSlide) {
      // After a pinch, ease the photo back inside the screen edges
      const t = clampPan(translateX, translateY, scale);
      translateX = t.x;
      translateY = t.y;
    }
    lastTranslateX = translateX;
    lastTranslateY = translateY;
    changingSlide = false;
    closingSlide = false;
    // Main photo back to center
    if (scale <= 1) {
      scale = 1;
      rotate = 0;
      translateX = 0;
      translateY = 0;
    }
    if (closeOnTouchEnd) {
      closeOnTouchEnd = false;
      lastTranslateX = 0;
      lastTranslateY = 0;
      resetSlider();
      closeModal();
    }
    else
    {
      slideshowOpacity = 1; // Reset opacity of entire slider undoing close
    }

    if (nextOnTouchEnd) {
      nextOnTouchEnd = false;
      scale = 1;
      startDistance = 0;
      lastTranslateX = 0;
      lastTranslateY = 0;
      diffX = viewportWidth+10; // To move nextPhoto to center. 
      // Switch to next photo after animation ends
      setTimeout(() => { diffX = 0; animating = false; next();}, 200);
    } else if (prevOnTouchEnd) {
      prevOnTouchEnd = false;
      scale = 1;
      startDistance = 0;
      lastTranslateX = 0;
      lastTranslateY = 0;
      diffX = -viewportWidth-10; // To move prevPhoto to center. 
      // Switch to prev photo after animation ends
      setTimeout(() => { diffX = 0; animating = false; prev();}, 200);
    }
  }

  const resetSlider = () => {
    currentIndex = 0;
    startX = 0;
    startY = 0;
    scale = 1;
    startDistance = 0;
  }

  const handleResize = () => {
    viewportWidth = Math.max(document.documentElement.clientWidth || 0, window.innerWidth || 0);
  };

    // Format seconds as mm:ss
  function formatDuration(seconds: number | null): string {
      if (seconds === null) {
          return "0:00";
      }
      const m = Math.floor(seconds / 60);
      const s = Math.floor(seconds % 60);
      return `${m}:${s.toString().padStart(2, '0')}`;
  }

  function toggleFullscreen() {
    if (!videoRef) return;
    const video = videoRef as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    if (video.webkitEnterFullscreen) {
      video.webkitEnterFullscreen();
    } else if (document.fullscreenElement) {
      document.exitFullscreen();
    } else {
      video.parentElement?.requestFullscreen();
    }
  }

  function onVideoPointerMove(e: PointerEvent) {
    if (e.pointerType !== 'mouse') return;
    showControls();
  }

  function toggleControls() {
    if (controlsVisible) {
      controlsVisible = false;
      clearTimeout(controlsHideTimeout);
    } else {
      showControls();
    }
  }

  // Optimistic toggle; the server answers with the actual new state.
  const setCurrentAsFavorite = async () => {
    const photo = photos[currentIndex];
    if (!photo) return;
    photo.isFavorite = !photo.isFavorite;
    photos = photos;
    try {
      photo.isFavorite = await toggle('favorites', photo.guid);
    } catch (e) {
      photo.isFavorite = !photo.isFavorite;
      console.error(e);
    }
    photos = photos;
  }

  const setCurrentToTrash = async () => {
    const photo = photos[currentIndex];
    if (!photo) return;
    photo.isTrash = !photo.isTrash;
    photos = photos;
    try {
      photo.isTrash = await toggle('trash', photo.guid);
    } catch (e) {
      photo.isTrash = !photo.isTrash;
      console.error(e);
    }
    photos = photos;
  }
</script>

<svelte:window on:mousemove={onMouseMove} on:mouseup={onMouseUp} />
<div id="slider" bind:this={sliderEl} on:touchstart={onTouchStart} on:touchmove={onTouchMove} on:touchend={onTouchEnd}
  on:dblclick={onDoubleClick} on:mousedown={onMouseDown} class:zoomed={scale > 1} class:dragging={!!mouseDrag} role="navigation">
  {#if scale <= 1 && !isVideoPlaying}
    <button class="arrow left glass fadeout" on:click={prevInstant} aria-label="Previous"><span class="arrow-glyph"></span></button>
    <button class="arrow right glass fadeout" on:click={nextInstant} aria-label="Next"><span class="arrow-glyph"></span></button>
    
    <div class="glass date fadeout5s" style="opacity:{slideshowOpacity};">
      <p>{getDateFormattedLong(currentPhoto)}</p>
    </div>
  {:else if scale <= 1}
    <button class="close-button glass fadeout" on:click={() => { resetSlider(); closeModal(); }} aria-label="Close"><span class="close-glyph"></span></button>
  {/if}
    <div class="slideshow" style="opacity:{slideshowOpacity};">
      {#each preloadIndexes as photoIdx, i (photoIdx)}
        {@const photo = photos[photoIdx]}
        {#if photo}
        {#if isVideoPlaying && (photo.type === 'video' || photo.type === 'short-video') && i === preloadCount}
          <div style="position: relative; width: 100%; height: 100%;" on:click|stopPropagation={toggleControls} on:pointermove|stopPropagation={onVideoPointerMove}>
            <video
              width="100%" height="100%"
              autoplay playsinline
              on:timeupdate={onVideoTimeUpdate}
              on:loadedmetadata={onVideoLoadedMetadata}
              on:ended={onVideoEnded}
              bind:this={videoRef}
            >
              <source src={"api/video/"+photo.guid} type="video/mp4" />
            </video>
            <div class="video-controls-overlay" class:visible={controlsVisible}>
              <div class="video-controls-center">
                <button class="ctrl-btn skip-btn" on:click|stopPropagation={() => skip(-5)} aria-label="Rewind 5s">
                  <img src="/rewind.svg" alt="Rewind 5s" class="ctrl-icon">
                </button>
                <button class="ctrl-btn play-btn" on:click|stopPropagation={togglePlay} aria-label={videoPaused ? 'Play' : 'Pause'}>
                  <img src={videoPaused ? '/play.svg' : '/pause.svg'} alt={videoPaused ? 'Play' : 'Pause'} class="ctrl-icon play-ctrl-icon">
                </button>
                <button class="ctrl-btn skip-btn" on:click|stopPropagation={() => skip(5)} aria-label="Forward 5s">
                  <img src="/forward.svg" alt="Forward 5s" class="ctrl-icon">
                </button>
              </div>
              <div class="progress-row" on:click|stopPropagation={seek}>
                <div class="progress-track"><div class="progress-fill" style="width: {videoProgressPct}%"></div></div>
                <span class="time-label">{formatDuration(videoCurrentTime)} / {formatDuration(videoDuration)}</span>
              </div>
              <button class="fullscreen-btn ctrl-btn" on:click|stopPropagation={toggleFullscreen} aria-label="Fullscreen">
                <img src="/fullscreen.svg" alt="Fullscreen" class="ctrl-icon">
              </button>
            </div>
          </div>
        {:else}
          <img
            src={fullSrc[photo.guid] ?? "/api/photos/"+photo.guid+"/medium"}
            draggable="false"
            class="slide 
              {i === preloadCount ? 'current' : i < preloadCount ? 'previous' : 'next'} 
              {animating ? 'animating' : ''}
              {zooming && i === preloadCount ? 'zooming' : ''}
              "
            alt={photo.dateTaken}
            style="transform: {transforms[i]};"
          />
          {#if (photo.type === 'video' || photo.type === 'short-video') && !isVideoPlaying && i === preloadCount}
            <div class="play-icon-container">
              <button 
              class="play-icon {animating ? 'animating' : ''}" 
                on:click={() => isVideoPlaying = true}
                style="transform: {transforms[i]}"
                aria-label="Play video">
              </button>
              <span 
                class="video-duration-overlay {animating ? 'animating' : ''}"
                style="transform: {transforms[i]}">
                {formatDuration(photo.lengthSeconds)}
              </span>
            </div>
          {/if}
        {/if}
        {/if}
      {/each}
    </div>
  {#if !isVideoPlaying}
    <div class="icon-row fadeout">
      <div class="icon-pill glass" class:zoomed-hidden={scale > 1.01} aria-hidden={scale > 1.01}>
        <button 
          class="icon-btn {currentPhoto?.isFavorite ? 'fav-on' : 'fav-off'}" 
          on:click={() => setCurrentAsFavorite()}
          aria-label={currentPhoto?.isFavorite ? "Unmark as favorite" : "Mark as favorite"}>
        </button>
        <button 
          class="icon-btn {currentPhoto?.isTrash ? 'trash-on' : 'trash-off'}" 
          on:click={() => setCurrentToTrash()}
          aria-label={currentPhoto?.isTrash ? "Restore from trash" : "Move to trash"}>
        </button>
        <button class="icon-btn download" on:click={() => currentPhoto && downloadOne(currentPhoto.guid)}
          aria-label="Download original" title="Download original"></button>
        {#if shareSupported}
          <button class="icon-btn share" disabled={sharing} on:click={shareCurrent} aria-label="Share" title="Share"></button>
        {/if}
      </div>
    </div>
  {/if}
  {#if isDetailsShown && !isVideoPlaying && currentPhoto}
    <div class="glass details" transition:slide={{duration: 160}}>
      <div>
        <b>Name:</b>
        <p>{currentPhoto.name}</p>
      </div>
      <div>
        <b>Resolution:</b>
        <p>{currentPhoto.width}x{currentPhoto.height} px</p>
      </div>
      <div>
        <b>Size:</b>
        <p>{currentPhoto.sizeKb >= 1024 ? (currentPhoto.sizeKb / 1024).toFixed(1) + ' MB' : currentPhoto.sizeKb + ' KB'}</p>
      </div>
      {#if info?.camera}
        <div>
          <b>Camera:</b>
          <p>{info.camera}</p>
        </div>
      {/if}
      {#if info?.lens}
        <div>
          <b>Lens:</b>
          <p title={info.lens}>{info.lens}</p>
        </div>
      {/if}
      {#if info?.lat != null && info?.lon != null}
        <div>
          <b>Place:</b>
          <p><a href="https://www.openstreetmap.org/?mlat={info.lat}&mlon={info.lon}#map=15/{info.lat}/{info.lon}"
            target="_blank" rel="noopener noreferrer">{coordinate(info.lat, 'N', 'S')}, {coordinate(info.lon, 'E', 'W')}</a></p>
        </div>
      {/if}
    </div>
  {/if}

</div>


<style>
  #slider {
    overflow: hidden;
    width: 100%;
    touch-action: pan-y;
    touch-action: pan-x;
    overflow-x: hidden;
    overflow-y: hidden;
    z-index: 10;
  }

  button {
      color: var(--glass-fg);
      background: none;
      padding: 0;
      border: none;
  }

  .slideshow {
    position: fixed;
    z-index: 10;
    width: 100%;
    height: 100dvh;
    overflow: hidden;
    background-color: black;
  }

  .slide {
    position: absolute;
    top: 0; 
    left: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .current {
    z-index: 12;
  }

  .previous,
  .next {
    z-index: 11;
  }

  .animating {
    transition: transform 0.2s cubic-bezier(0.22, 0.61, 0.36, 1);
  }
  /* Double-tap / double-click zoom: slower, ease in and out */
  .slide.zooming {
    transition: transform 320ms cubic-bezier(0.45, 0, 0.55, 1);
  }

  .arrow,
  .close-button {
    position: absolute;
    z-index: 20;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    user-select: none;
    transition: background-color 140ms var(--ease-out), transform 140ms var(--ease-out);
  }
  .arrow:hover,
  .close-button:hover { background: var(--glass-bg-strong); }
  .arrow:active,
  .close-button:active { transform: scale(0.92); }
  .arrow { top: 50%; margin-top: -20px; }
  .arrow.left { left: 12px; }
  .arrow.right { right: 12px; }
  .close-button {
    top: max(16px, calc(var(--safe-top) + 10px));
    right: 12px;
  }

  .arrow-glyph {
    width: 9px;
    height: 9px;
    border-left: 2px solid var(--glass-fg);
    border-bottom: 2px solid var(--glass-fg);
  }
  .arrow.left .arrow-glyph { transform: translateX(2px) rotate(45deg); }
  .arrow.right .arrow-glyph { transform: translateX(-2px) rotate(-135deg); }

  .close-glyph {
    position: relative;
    width: 14px;
    height: 14px;
  }
  .close-glyph::before,
  .close-glyph::after {
    content: '';
    position: absolute;
    top: 6px;
    left: 0;
    width: 14px;
    height: 2px;
    border-radius: 1px;
    background: var(--glass-fg);
    transform: rotate(45deg);
  }
  .close-glyph::after { transform: rotate(-45deg); }

  .fadeout {
      opacity: 1;
      animation: fadeout 1s ease forwards;
      animation-delay: 2s;
  }

  @keyframes fadeout {
      to {
          opacity: 0;
      }
  }

  .fadeout5s {
      opacity: 1;
      animation: fadeout 1s ease forwards;
      animation-delay: 5s;
  }

  @keyframes fadeout5s {
      to {
          opacity: 0;
      }
  }
  
  .video-duration-overlay {
      background: rgba(0,0,0,0.3);
      color: #fff;
      font-size: 0.7em;
      padding: 2px 2px;
      border-radius: 4px;
      z-index: 15;
      pointer-events: none;
  }

  .date {
      position: fixed; 
      z-index: 20; 
      top: max(16px, calc(var(--safe-top) + 10px));
      left: 50%;
      transform: translate(-50%, 0);
      padding: 0 14px;
      height: 32px;
      line-height: 30px;
      border-radius: 16px;
      font-size: 14px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      pointer-events: none;
  }
  .date p { margin: 0; }
  .play-icon-container {
      display: flex; 
      align-items: center; 
      flex-direction: column; 
      justify-content: center; 
      height: 100%;
  }

  .play-icon {
      border: none;
      filter: drop-shadow(1px 1px 5px rgba(0, 0, 0, 0.9));
      content: '';
      width: 64px;
      height: 64px;
      background: url('/play-icon.svg') no-repeat center;
      background-size: contain;
      z-index: 15;
  }

  .video-controls-overlay {
    position: absolute;
    inset: 0;
    z-index: 20;
    background: rgba(0,0,0,0.3);
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.2s ease;
  }

  .video-controls-overlay.visible {
    opacity: 1;
  }

  .video-controls-overlay .ctrl-btn,
  .video-controls-overlay .progress-row,
  .video-controls-overlay .fullscreen-btn {
    pointer-events: none;
  }

  .video-controls-overlay.visible .ctrl-btn,
  .video-controls-overlay.visible .progress-row,
  .video-controls-overlay.visible .fullscreen-btn {
    pointer-events: auto;
  }

  .video-controls-center {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 24px;
    margin-bottom: 8px;
  }

  .ctrl-btn {
    background: none;
    border: none;
    cursor: pointer;
    pointer-events: auto;
    padding: 12px;
    opacity: 0.85;
    transition: opacity 0.15s, transform 0.1s;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .ctrl-btn:hover { opacity: 1; transform: scale(1.1); }
  .ctrl-btn:active { transform: scale(0.95); }

  .ctrl-icon {
    width: 100%;
    height: 100%;
    display: block;
  }

  .skip-btn {
    width: 44px;
    height: 44px;
  }

  .play-btn {
    width: 64px;
    height: 64px;
    background: rgba(255,255,255,0.15);
    border-radius: 50%;
    padding: 16px;
  }

  .play-ctrl-icon {
    width: 100%;
    height: 100%;
  }

  .progress-row {
    display: flex;
    align-items: center;
    gap: 10px;
    pointer-events: auto;
    cursor: pointer;
    padding: 4px 0;
  }

  .progress-track {
    flex: 1;
    height: 6px;
    background: rgba(255,255,255,0.25);
    border-radius: 3px;
    overflow: hidden;
    box-shadow: inset 0 0 2px rgba(0,0,0,0.3);
  }

  .progress-fill {
    height: 100%;
    background: #eee;
    border-radius: 3px;
    box-shadow: 0 0 6px rgba(255,255,255,0.4);
    transition: width 0.1s linear;
  }

  .time-label {
    color: white;
    font-size: 12px;
    font-family: monospace;
    white-space: nowrap;
    pointer-events: none;
  }

  .fullscreen-btn {
    position: absolute;
    bottom: 52px;
    right: 20px;
    width: 44px;
    height: 44px;
    padding: 10px;
    pointer-events: auto;
    z-index: 5;
  }

  .details {
      position: absolute; 
      bottom: max(84px, calc(env(safe-area-inset-bottom, 0px) + 76px));
      left: 50%; 
      width: min(320px, calc(100vw - 32px)); 
      transform: translateX(-50%); 
      z-index: 20;
      padding: 10px 14px;
      border-radius: 14px;
      font-size: 14px;
  }
  .details > div {
    display: flex;
    justify-content: space-between;
    gap: 16px;
    padding: 3px 0;
  }
  .details b {
    font-weight: 500;
    color: var(--glass-muted);
  }
  .details p {
    margin: 0;
    text-align: right;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  /* Out of the way while the photo is zoomed in. On the pill, not the row: the
     row's opacity belongs to the fade-out animation */
  .icon-pill {
    transition: opacity 200ms var(--ease-out), transform 200ms var(--ease-out);
  }
  .icon-pill.zoomed-hidden {
    opacity: 0;
    transform: translateY(12px);
    pointer-events: none;
  }
  .icon-row {
    position: fixed;
    left: 0;
    right: 0;
    bottom: max(16px, calc(env(safe-area-inset-bottom, 0px) + 6px));
    display: flex;
    justify-content: center;
    z-index: 20;
  }
  .icon-pill {
    display: flex;
    gap: 4px;
    padding: 4px;
    border-radius: 26px;
  }
  .icon-btn {
    width: 56px;
    height: 44px;
    border-radius: 22px;
    cursor: pointer;
    background-size: 24px 24px;
    background-repeat: no-repeat;
    background-position: center;
    transition: background-color 120ms var(--ease-out);
  }
  .icon-btn:hover { background-color: var(--glass-hover); }
  .fav-on { background-image: url('/favorite-checked.svg'); animation: bump 260ms var(--ease-out); }
  .fav-off { background-image: url('/favorite-unchecked.svg'); filter: invert(1); }
  .trash-on { background-image: url('/deleted-filled.svg'); animation: bump 260ms var(--ease-out); }
  .trash-off { background-image: url('/deleted.svg'); filter: invert(1); }
  .download { background-image: url('/download.svg'); filter: invert(1); }
  .share { background-image: url('/share.svg'); filter: invert(1); }
  .icon-btn:disabled { opacity: 0.4; }
  .details a { color: inherit; text-decoration: underline; text-decoration-color: var(--glass-muted); }

  #slider.zoomed { cursor: grab; }
  #slider.dragging { cursor: grabbing; }

  /* Short confirmation when an item is marked */
  @keyframes bump {
    40% { transform: scale(1.18); }
    100% { transform: scale(1); }
  }
</style>
