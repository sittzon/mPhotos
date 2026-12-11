<script lang="ts">
    import { onMount, onDestroy, tick, createEventDispatcher } from 'svelte';
    import type { DateIndexEntry } from "$api";
    import { unfold } from '$lib/transitions';

    export let dateIndex: Array<DateIndexEntry> = [];
    export let photoIndex: number = 0;
    export let total: number = 0;
    export let closeFromParent: boolean = false;

    const dispatch = createEventDispatcher();
    const errorNoDateFound = 'error-no-date-found';
    const months = [ "January", "February", "March", "April", "May", "June",
           "July", "August", "September", "October", "November", "December" ];
    const countFormat = new Intl.NumberFormat('sv-SE');

    let container: HTMLElement;
    let list: HTMLElement;
    let isOpen: boolean = false;

    $: if (closeFromParent) isOpen = false;

    interface MonthEntry { index: number; key: string; label: string; }
    interface YearGroup { year: string; months: MonthEntry[]; }

    const monthKey = (dateTaken: string | null | undefined): string =>
        !dateTaken || dateTaken === errorNoDateFound ? errorNoDateFound : dateTaken.substring(0, 7);

    const monthLabel = (dateTaken: string | null | undefined): string => {
        if (!dateTaken || dateTaken === errorNoDateFound) return 'No date';
        return `${months[+dateTaken.split('-')[1] - 1]} ${dateTaken.split('-')[0]}`;
    };

    // Months grouped under their year, in the order the list is sorted in
    $: groups = dateIndex.reduce((acc: YearGroup[], entry) => {
        const key = monthKey(entry.dateTaken);
        const year = key === errorNoDateFound ? 'No date' : key.substring(0, 4);
        const label = key === errorNoDateFound ? 'No date' : months[+key.substring(5, 7) - 1];
        let group = acc[acc.length - 1];
        if (!group || group.year !== year) {
            group = { year, months: [] };
            acc.push(group);
        }
        group.months.push({ index: entry.index, key, label });
        return acc;
    }, []);

    // The month entry covering the photo in the middle of the screen.
    // Takes its inputs as arguments so the reactive statement tracks them.
    const findCurrent = (photoIdx: number, idx: DateIndexEntry[]): DateIndexEntry | null => {
        if (idx.length === 0) return null;
        let entry = idx[0];
        for (let i = 1; i < idx.length; i++) {
            if (idx[i].index > photoIdx) break;
            entry = idx[i];
        }
        return entry;
    };
    $: current = findCurrent(photoIndex, dateIndex);
    $: currentKey = monthKey(current?.dateTaken);
    $: currentLabel = current ? monthLabel(current.dateTaken) : '';

    const toggle = async () => {
        isOpen = !isOpen;
        if (isOpen) {
            await tick();
            centerSelected();
        }
    };

    // Center the current month in the list. Computed from the list's final
    // height, since it is still unfolding (and has no height yet) at this point.
    const centerSelected = () => {
        const selected = list?.querySelector('.selected') as HTMLElement | null;
        if (!list || !selected) return;
        const finalHeight = Math.min(list.scrollHeight, parseFloat(getComputedStyle(list).maxHeight) || list.scrollHeight);
        const top = selected.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
        list.scrollTop = Math.max(0, top - finalHeight / 2 + selected.offsetHeight / 2);
    };

    const choose = (index: number) => {
        dispatch('setScroll', index);
        isOpen = false;
    };

    const handleDocumentClick = (e: Event) => {
        if (isOpen && container && !container.contains(e.target as Node)) isOpen = false;
    };
    const handleKeydown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') isOpen = false;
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
</script>

<div id="datepicker" bind:this={container}>
    <button class="current glass" on:click={toggle} aria-expanded={isOpen} aria-label="Jump to month">
        <span class="label">
            <span class="month">{currentLabel || 'No photos'}</span>
            <span class="count">{countFormat.format(total)}</span>
        </span>
    </button>

    {#if isOpen}
        <div class="list glass" bind:this={list} in:unfold out:unfold={{ out: true, duration: 220 }}>
            {#each groups as group (group.year)}
                <!-- One container per year, so its sticky heading is pushed away by the next one -->
                <div class="year-group">
                    <div class="year">{group.year}</div>
                    {#each group.months as m (m.index)}
                        <button class="month-item" class:selected={m.key === currentKey} on:click={() => choose(m.index)}>
                            {m.label}
                        </button>
                    {/each}
                </div>
            {/each}
        </div>
    {/if}
</div>

<style>
    #datepicker {
        position: fixed;
        top: max(16px, calc(var(--safe-top) + 10px));
        left: 12px;
        z-index: 3;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 8px;
    }

    /* Centered in the pill; the inner label keeps month and count on one baseline */
    .current {
        display: flex;
        align-items: center;
        height: 40px;
        padding: 0 16px;
        border-radius: 20px;
        cursor: pointer;
        transition: background-color 140ms var(--ease-out);
    }
    .current:hover { background: var(--glass-bg-strong); }

    .label {
        display: inline-flex;
        align-items: baseline;
        gap: 10px;
        line-height: 1.2;
    }

    .month {
        font-size: 15px;
        font-weight: 600;
        letter-spacing: -0.01em;
    }

    .count {
        font-size: 13px;
        color: var(--glass-muted);
        font-variant-numeric: tabular-nums;
    }

    .list {
        width: 200px;
        max-height: min(60dvh, 520px);
        overflow-y: auto;
        border-radius: 16px;
        padding: 0 4px 6px;
        background: var(--glass-bg-strong);
        overscroll-behavior: contain;
    }

    /* Year headings stay visible while scrolling through their months */
    .year {
        position: sticky;
        top: 0;
        padding: 10px 12px 4px;
        font-size: 13px;
        font-weight: 600;
        color: var(--glass-muted);
        font-variant-numeric: tabular-nums;
        z-index: 1;
        background: rgb(36, 36, 40);
    }

    .month-item {
        display: block;
        width: 100%;
        padding: 7px 12px;
        border: none;
        border-radius: 10px;
        background: none;
        color: var(--glass-fg);
        font-size: 15px;
        text-align: left;
        cursor: pointer;
        transition: background-color 120ms var(--ease-out);
    }
    .month-item:hover { background: var(--glass-hover); }
    .month-item.selected {
        background: var(--glass-active);
        font-weight: 600;
    }
</style>
