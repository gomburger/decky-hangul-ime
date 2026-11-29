// The convenience settings that reach Steam's own keyboard in every window: staying
// open on Enter, and its opacity.
import { getState } from "./backend";
import type { PanelState } from "./backend";
import { keepPanelState } from "./panel";
import { findKeyboardClasses, keepKeyboardOpen, steamDocuments, watchKeyboardShown } from "./steam-internals";

export const KEYBOARD_OPACITY_MIN = 30;
export const KEYBOARD_OPACITY_MAX = 100;
export const KEYBOARD_OPACITY_STEP = 5;

export let keepKeyboardOnEnter = true;
export let keyboardOpacity = KEYBOARD_OPACITY_MAX;

export function setKeepKeyboardOnEnter(enabled: boolean) {
    keepKeyboardOnEnter = enabled;
}

export function setKeyboardOpacity(percent: number) {
    keyboardOpacity = percent;
}
export const CONVENIENCE_RETRY_MS = 3000;
// On the desktop, where that is asked for, the keyboard keeps its own opacity.
export let opacityOffHere = false;
export const OPACITY_STYLE_ID = "hangul-ime-keyboard-opacity";

export function applyKeyboardOpacity() {
    const classes = findKeyboardClasses();
    const css = opacityOffHere || keyboardOpacity >= KEYBOARD_OPACITY_MAX || classes.length === 0
        ? ""
        : `${classes.map((name) => `.${name}`).join(",")}{opacity:${keyboardOpacity / 100} !important;}`;
    for (const target of steamDocuments()) {
        let style = target.getElementById(OPACITY_STYLE_ID);
        if (!style) {
            if (!css) continue;
            style = target.createElement("style");
            style.id = OPACITY_STYLE_ID;
            target.head.appendChild(style);
        }
        if (style.textContent !== css) style.textContent = css;
    }
}

export function removeKeyboardOpacity() {
    for (const target of steamDocuments()) {
        target.getElementById(OPACITY_STYLE_ID)?.remove();
    }
}

export function followOpacitySettings(state: PanelState) {
    keyboardOpacity = state.keyboard_opacity;
    opacityOffHere = Boolean(state.desktop_mode && state.opacity_off_on_desktop);
    applyKeyboardOpacity();
}

// The convenience settings, read once as the plugin loads: only this panel changes
// them afterwards, and it sets them here as it does. Whether Steam is on the desktop
// holds until Steam starts again, which loads the plugin again too.
export let convenienceTimer: any = null;  // a timer handle, or null
export function loadConvenienceSettings() {
    getState()
        .then((state) => {
            keepPanelState(state);
            keepKeyboardOnEnter = Boolean(state.keep_keyboard_on_enter);
            followOpacitySettings(state);
        })
        .catch(() => {
            convenienceTimer = setTimeout(loadConvenienceSettings, CONVENIENCE_RETRY_MS);
        });
}

// Windows come and go, the keyboard's own on the desktop among them: each gets the
// Enter setting and the opacity style, from the values kept here.
export function patchKeyboards() {
    window.SteamUIStore?.WindowStore?.SteamUIWindows?.forEach((steamWindow: any) => {
        keepKeyboardOpen(steamWindow.VirtualKeyboardManager);
        watchKeyboardShown(steamWindow.VirtualKeyboardManager);
    });
    applyKeyboardOpacity();
}
