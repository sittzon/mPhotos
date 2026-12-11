import { cubicOut } from 'svelte/easing';

// Short scale + fade from the corner a popover is anchored to. Used for every
// menu so they all open and close the same way.
export function pop(node: HTMLElement, { duration = 160, origin = 'top right' }: { duration?: number; origin?: string } = {}) {
    node.style.transformOrigin = origin;
    return {
        duration,
        easing: cubicOut,
        css: (t: number) => `opacity: ${t}; transform: scale(${0.94 + 0.06 * t}) translateY(${(1 - t) * -4}px);`
    };
}

// Unfold a panel: opening grows the width first, then the height; closing
// reverses it (height first, then width). Pass `out: true` for the closing side,
// since Svelte runs t from 1 to 0 for both and the order differs.
export function unfold(node: HTMLElement, { duration = 280, out = false }: { duration?: number; out?: boolean } = {}) {
    const style = getComputedStyle(node);
    const width = parseFloat(style.width);
    const height = parseFloat(style.height);
    return {
        duration,
        css: (t: number) => {
            let w: number;
            let h: number;
            if (!out) {
                w = cubicOut(Math.min(1, t * 2));
                h = t < 0.5 ? 0 : cubicOut((t - 0.5) * 2);
            } else {
                h = t > 0.5 ? cubicOut((t - 0.5) * 2) : 0;
                w = t > 0.5 ? 1 : cubicOut(t * 2);
            }
            return `overflow: hidden; opacity: ${Math.min(1, t * 3)}; width: ${w * width}px; height: ${h * height}px;`;
        }
    };
}
