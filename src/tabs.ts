// The panel's tabs, as Screen Recorder has them: a row of them at the top, one
// page under it. L1 and R1 go to the next one from anywhere in the panel, focus on
// one shows it, and the one last shown is kept. The row stays at the top as the
// panel scrolls, its names folded away. What the panel knows (its element, when it
// last showed, the group that scrolls it to the top) is handed in: this module
// imports nothing of the panel's.

import { Focusable, GamepadButton, NavEntryPositionPreferences } from "@decky/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { tabsFold } from "./pure";
import { h } from "./shared";
import { playTabSound, takeTabFocus } from "./steam-internals";

export const TABS = ["game", "convenience", "advanced"];
export const TAB_NAMES: Record<string, string> = { game: "게임", convenience: "설정", advanced: "고급" };

// Six teeth, the same from every side: at 10.3 from the middle, with 7.4 between them.
const GEAR = "M9.47 5.05L9.68 1.96L14.32 1.96L14.53 5.05A7.4 7.4 0 0 1 16.76 6.33L19.53 4.98L21.85 8.99L19.29 10.72A7.4 7.4 0 0 1 19.29 13.28L21.85 15.01L19.53 19.02L16.76 17.67"
    + "A7.4 7.4 0 0 1 14.53 18.95L14.32 22.04L9.68 22.04L9.47 18.95A7.4 7.4 0 0 1 7.24 17.67L4.47 19.02L2.15 15.01L4.71 13.28A7.4 7.4 0 0 1 4.71 10.72L2.15 8.99L4.47 4.98L7.24 6.33A7.4 7.4 0 0 1 9.47 5.05z";

// Line drawings on a 24 grid: a controller with its grips, a gear (the settings for
// every game), a pulse (how the input server and the games are doing). Each fills the
// grid as far as its shape goes, so that none looks small beside the gear; the
// controller is as wide as the grid and cannot be taller. The dots are lines too
// short to see as lines, with round ends.
const ICONS: Record<string, [string, Record<string, unknown>][]> = {
    game: [
        ["path", { d: "M7.2 4.4h9.6a4.8 4.8 0 0 1 4.7 3.9l1.2 7.3a2.9 2.9 0 0 1-5.2 2.3L15.4 15.6H8.6l-2.1 2.3a2.9 2.9 0 0 1-5.2-2.3l1.2-7.3A4.8 4.8 0 0 1 7.2 4.4Z" }],
        ["path", { d: "M6.4 10h3.6M8.2 8.2v3.6" }],
        ["path", { d: "M14.8 11.4h.01M17.7 8.9h.01" }],
    ],
    convenience: [["path", { d: GEAR }], ["circle", { cx: 12, cy: 12, r: 3 }]],
    advanced: [["path", { d: "M1.5 12.5H6L9.3 3.5L14.7 20.5L18 12.5H22.5" }]],
};

function LineIcon({ shapes }: { shapes: [string, Record<string, unknown>][] }) {
    return h("svg", { viewBox: "0 0 24 24", width: 20, height: 20, fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", style: { flex: "none" } },
        shapes.map(([shape, props], key) => h(shape, { key, ...props })));
}

// Steam's own pictures of L1 and R1: white shapes with the sign cut out, used as a
// mask so that they take the text's colour. By name where Steam has no such picture.
function BumperGlyph({ name }: { name: string }) {
    const [missing, setMissing] = useState(false);
    if (missing) return h("span", { style: { fontSize: "11px", fontWeight: "bold" } }, name.toUpperCase());
    const url = `https://steamloopback.host/steaminputglyphs/sd_${name}.svg`;
    return h("span", {
        role: "img",
        "aria-label": name.toUpperCase(),
        style: { display: "block", width: "20px", height: "20px", flexShrink: 0, background: "currentColor", WebkitMask: `url(${url}) center / 20px 20px no-repeat` },
    }, h("img", { src: url, alt: "", style: { display: "none" }, onError: () => setMissing(true) }));
}

// The Quick Access panel's own background.
const PANEL_BACKGROUND = "rgb(14, 20, 27)";

// No rounded corners: at Deck's 1.5 scale some of their half-clear pixels stayed on
// screen where the focus had been (Screen Recorder).
const STYLE = `
.hangul-ime-tabs { display: flex; gap: 2px; margin: 0 16px; border-bottom: 1px solid rgba(255, 255, 255, 0.12); }
.hangul-ime-tab { flex: 1 1 0; min-width: 0; box-sizing: border-box; padding: 7px 0 5px; display: flex; flex-direction: column; align-items: center;
    gap: calc(4px * (1 - var(--hangul-ime-fold, 0)));
    color: #8b929a; border-bottom: 2px solid transparent; cursor: pointer; }
.hangul-ime-tab-side { flex: 0 0 20px; align-self: center; color: #8b929a; }
.hangul-ime-tab-label { max-width: 100%; font-size: 12px; font-weight: bold; line-height: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    flex: none; height: calc(14px * (1 - var(--hangul-ime-fold, 0))); opacity: calc(1 - var(--hangul-ime-fold, 0)); }
.hangul-ime-tab.hangul-ime-tab-on { color: #fff; border-bottom-color: #1a9fff; }
.hangul-ime-tab.gpfocus { color: #0e141b; background: #fff; }
.hangul-ime-tab-icon { position: relative; display: flex; flex: none; }
.hangul-ime-tab-dot { position: absolute; left: 16.5px; top: 0; width: 6px; height: 6px; border-radius: 50%; background: #ffc107; box-shadow: 0 0 0 2px ${PANEL_BACKGROUND}; }
.hangul-ime-tab.gpfocus .hangul-ime-tab-dot { box-shadow: 0 0 0 2px #fff; }
.hangul-ime-tab-page { overflow-x: clip; }`;

// What Steam's own tabs do: the next one's contents come in from its side. Theirs
// also push the last one's out; here those are gone at once, so that focus never
// has both to go to.
const SLIDE_FROM = "40%";
const SLIDE = { duration: 320, easing: "cubic-bezier(0, 0, 0.1, 1)" };

// The tab last shown, across the panel's rebuilds (a picker over the Quick Access
// menu takes the panel down) and sessions.
export const TAB_KEY = "hangul-ime-tab";

export function loadTab(): string {
    try {
        const saved = window.localStorage.getItem(TAB_KEY) ?? "";
        return TABS.includes(saved) ? saved : TABS[0];
    }
    catch {
        return TABS[0];
    }
}

// As the panel shows, Steam puts focus somewhere by place before the button that
// opened a picker has it back: that is no choice of a tab.
export const FOCUS_GUARD_MS = 300;
const elements: Record<string, HTMLElement | null> = {};

// panel: the panel's element, once drawn. L1 and R1 anywhere in it are heard as
// Steam's DOM event on it, as B is (dropEchoedBack in panel.ts).
export function useTab(panel: () => HTMLElement | null): [string, (tab: string) => void] {
    const [tab, setTab] = useState(loadTab);
    const show = (next: string) => {
        setTab(next);
        try {
            window.localStorage.setItem(TAB_KEY, next);
        }
        catch {
            // Only a convenience; the first tab shows next time.
        }
    };
    useEffect(() => {
        const element = panel();
        if (!element) return undefined;
        const onButton = (event: any) => {
            const step = event.detail?.button === GamepadButton.BUMPER_LEFT ? -1
                : event.detail?.button === GamepadButton.BUMPER_RIGHT ? 1 : 0;
            if (!step) return;
            event.stopPropagation();
            event.preventDefault();
            const next = TABS[TABS.indexOf(tab) + step];
            playTabSound(Boolean(next));
            if (!next || !elements[next]) return;
            // First, as the row focused now goes with its tab.
            takeTabFocus(elements[next]);
            show(next);
        };
        element.addEventListener("vgp_onbuttondown", onButton);
        return () => element.removeEventListener("vgp_onbuttondown", onButton);
    }, [tab]);
    return [tab, show];
}

// The shown tab's contents, under the tabs. Only a change of tab moves them, not the
// panel coming up or back from a picker.
export function TabPage({ tab, children }: { tab: string; children?: unknown }) {
    const page = useRef<HTMLElement | null>(null);
    const last = useRef(tab);
    useLayoutEffect(() => {
        const step = TABS.indexOf(tab) - TABS.indexOf(last.current);
        last.current = tab;
        if (!step) return;
        page.current?.animate?.([
            { transform: `translateX(${step > 0 ? "" : "-"}${SLIDE_FROM})`, opacity: 0 },
            { transform: "none", opacity: 1 },
        ], SLIDE);
    }, [tab]);
    return h("div", { className: "hangul-ime-tab-page" }, h("div", { key: tab, ref: page }, children));
}

// The names and the gap over them, folded away as the panel scrolls (--hangul-ime-fold,
// 0 to 1, set as it scrolls). The row keeps its place in the panel with a margin as
// tall as what is folded, so nothing under it moves but with the scrolling.
export const TAB_FOLD_PX = 18;
const FOLD = "--hangul-ime-fold";
// The shadow of the row pinned over the panel.
const PINNED_SHADOW = "0 6px 8px -6px rgba(0, 0, 0, 0.6)";

// The box that scrolls the panel, also while all of it fits.
function scrollerOf(element: HTMLElement | null): HTMLElement | null {
    const view = element?.ownerDocument?.defaultView;
    for (let node = element?.parentElement; node && view; node = node.parentElement) {
        const overflow = view.getComputedStyle(node).overflowY;
        if (overflow === "auto" || overflow === "scroll") return node;
    }
    return null;
}

// The row pinned at the top of the panel. What TabRow needs for it:
// rowRef: for the row's element.
// stickAt: where the row rests under the scroller's top edge, under Decky's title;
// null until that is measured, once, while nothing is pinned yet.
// stuck: the panel is scrolled, with rows going up behind the row.
export function usePinnedTabs(tab: string): { rowRef: { current: HTMLElement | null }; stickAt: number | null; stuck: boolean } {
    const rowRef = useRef<HTMLElement | null>(null);
    const [stickAt, setStickAt] = useState<number | null>(null);
    const [stuck, setStuck] = useState(false);
    useEffect(() => {
        const row = rowRef.current;
        const scroller = scrollerOf(row);
        if (stickAt !== null || !row || !scroller) return;
        const top = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
        setStickAt(Math.max(Math.round(top), 0));
    });
    useEffect(() => {
        const scroller = scrollerOf(rowRef.current);
        if (stickAt === null || !scroller) return undefined;
        // Rows Steam scrolls into view must not end up under the row: the scroller's
        // scroll-padding-top keeps them below it. Given back as the panel goes:
        // Decky's plugin list and other plugins' pages scroll in the same box.
        const paddingBefore = scroller.style.scrollPaddingTop;
        const check = () => {
            const row = rowRef.current;
            if (!row) return;
            row.style.setProperty(FOLD, String(tabsFold(scroller.scrollTop, TAB_FOLD_PX)));
            scroller.style.scrollPaddingTop = `${row.offsetHeight}px`;
            setStuck(scroller.scrollTop > 0);
        };
        check();
        scroller.addEventListener("scroll", check, { passive: true });
        return () => {
            scroller.removeEventListener("scroll", check);
            scroller.style.scrollPaddingTop = paddingBefore;
        };
    }, [stickAt]);
    // Another tab: its page from the start, at once. Focus on the tabs scrolls there
    // too (the group around the row), but a touch on one leaves the panel where it is.
    const shown = useRef(tab);
    useLayoutEffect(() => {
        if (shown.current === tab) return;
        shown.current = tab;
        scrollerOf(rowRef.current)?.scrollTo({ top: 0, behavior: "instant" });
    }, [tab]);
    return { rowRef, stickAt, stuck };
}

// shownAt: when the panel last showed or was built, as it is asked.
// group: what goes around the row so that focus on it shows the top of the panel
// (TopRow in panel.ts), which also unfolds the names.
// warned: the tab with something to see to, where there is one: a dot over its
// picture's corner, parted from it by a ring of what is behind the tab.
// rowRef, stickAt, stuck: from usePinnedTabs. Pinned, the row reaches up to the
// scroller's top edge (padding as tall as where it rests, as much negative margin):
// Decky's title bar is transparent and lies over the scroller's first rows, and the
// row covers what scrolls behind the title too.
export function TabRow({ tab, onTab, shownAt, group, warned, rowRef, stickAt = null, stuck = false }: {
    tab: string; onTab: (tab: string) => void; shownAt: () => number; group: (row: unknown) => unknown; warned?: string;
    rowRef?: { current: HTMLElement | null }; stickAt?: number | null; stuck?: boolean;
}) {
    const [drawnAt] = useState(Date.now);
    const onFocus = (id: string) => {
        if (id !== tab && Date.now() - Math.max(drawnAt, shownAt()) >= FOCUS_GUARD_MS) onTab(id);
    };
    // L1 and R1 at the ends: three tabs leave them room.
    const side = (name: string) => h("div", { key: name, className: "hangul-ime-tab-side", "aria-hidden": true }, h(BumperGlyph, { name }));
    const style = stickAt === null ? { marginBottom: "4px" } : {
        position: "sticky", top: 0, zIndex: 3, paddingTop: `${stickAt}px`, marginTop: `${-stickAt}px`,
        background: PANEL_BACKGROUND, ...(stuck ? { boxShadow: PINNED_SHADOW } : {}),
        marginBottom: `calc(4px + ${TAB_FOLD_PX}px * var(${FOLD}, 0))`,
    };
    return h("div", { ref: rowRef, style }, h("style", null, STYLE),
        group(h(Focusable, {
            className: "hangul-ime-tabs",
            role: "tablist",
            "flow-children": "row",
            // From below to the tab that is shown, not to the nearest.
            navEntryPreferPosition: NavEntryPositionPreferences.PREFERRED_CHILD,
        }, side("l1"), TABS.map((id) => h(Focusable, {
            key: id,
            ref: (element: HTMLElement | null) => { elements[id] = element; },
            className: id === tab ? "hangul-ime-tab hangul-ime-tab-on" : "hangul-ime-tab",
            role: "tab",
            "aria-selected": id === tab,
            preferredFocus: id === tab,
            noFocusRing: true,
            onGamepadFocus: () => onFocus(id),
            onActivate: () => onTab(id),
            onClick: () => onTab(id),
        },
            h("div", { className: "hangul-ime-tab-icon" },
                h(LineIcon, { shapes: ICONS[id] }),
                id === warned ? h("div", { className: "hangul-ime-tab-dot", role: "img", "aria-label": "경고" }) : null),
            h("div", { className: "hangul-ime-tab-label" }, TAB_NAMES[id]))), side("r1"))));
}
