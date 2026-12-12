// Live Photo loop clips kept as blob URLs so they replay without refetching.
// Bounded (least recently used first out) so a long scroll session does not keep
// every clip in memory; clips of the rows on screen are never evicted.
export class LoopClipCache {
    urls: Record<string, string> = {};
    private order: string[] = [];          // least recently used first
    private loading = new Set<string>();
    visible = new Set<string>();

    constructor(private max: number, private onChange: (urls: Record<string, string>) => void) { }

    private touch(guid: string) {
        this.order = this.order.filter(g => g !== guid);
        this.order.push(guid);
    }

    private trim() {
        if (this.order.length <= this.max) return;
        const next = { ...this.urls };
        const keep: string[] = [];
        let excess = this.order.length - this.max;
        for (const guid of this.order) {
            if (excess > 0 && !this.visible.has(guid)) {
                URL.revokeObjectURL(next[guid]);
                delete next[guid];
                excess--;
            } else {
                keep.push(guid);
            }
        }
        this.order = keep;
        this.urls = next;
    }

    async preload(guid: string): Promise<void> {
        if (this.urls[guid]) {
            this.touch(guid);
            return;
        }
        if (this.loading.has(guid)) return;
        this.loading.add(guid);
        try {
            const resp = await fetch(`/api/video/${guid}/loop`);
            if (!resp.ok) return;
            const blob = await resp.blob();
            this.urls = { ...this.urls, [guid]: URL.createObjectURL(blob) };
            this.touch(guid);
            this.trim();
            this.onChange(this.urls);
        } catch {
            // preload failed, the still image is shown instead
        } finally {
            this.loading.delete(guid);
        }
    }

    destroy() {
        Object.values(this.urls).forEach(url => URL.revokeObjectURL(url));
        this.urls = {};
        this.order = [];
    }
}
