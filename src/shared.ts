// What the panel, the keyboard and Steam's internals share, kept apart from all of
// them so that it imports none: createElement, an app type, and two values more
// than one of them reads and sets.
import { createElement } from "react";
import type { PanelState } from "./backend";

// createElement, unchecked: Decky's components are typed more narrowly than Steam takes them.
export const h: (type: any, props?: any, ...children: any[]) => any = createElement;

export const SHORTCUT_APP_TYPE = 1073741824;

// Whether Steam's keyboard stays open on Enter, as set in the panel.
export let keepKeyboardOnEnter = true;

export function setKeepKeyboardOnEnter(enabled: boolean) {
    keepKeyboardOnEnter = enabled;
}

// The panel as last seen. The Quick Access menu builds the panel anew each time it
// opens, and Steam puts focus back where it was by place: drawn first without the
// game's rows, the panel would grow under it, and focus would land further down.
export let lastPanelState: PanelState | null = null;

export function setLastPanelState(state: PanelState | null) {
    lastPanelState = state;
}

// The panel's state as the plugin loads, read before the panel is first drawn.
export function keepPanelState(state: PanelState) {
    lastPanelState = lastPanelState ?? state;
}
