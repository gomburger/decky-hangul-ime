// The convenience settings that reach Steam's own keyboard in every window: staying
// open on Enter, and its opacity.
import { getState } from "./backend";
import type { PanelState } from "./backend";
import { keepPanelState, setKeepKeyboardOnEnter } from "./shared";
import { fieldUnderKeyboard } from "./pure";
import { findKeyboardClasses, keepKeyboardOpen, keyboardBackdropHolders, measureFieldBelowKeyboard, steamDocuments, watchKeyboardShown } from "./steam-internals";
import type { SteamKeyboard } from "./steam-internals";

export const KEYBOARD_OPACITY_MIN = 30;
export const KEYBOARD_OPACITY_MAX = 100;
export const KEYBOARD_OPACITY_STEP = 5;

export let keyboardOpacity = KEYBOARD_OPACITY_MAX;

export function setKeyboardOpacity(percent: number) {
    keyboardOpacity = percent;
}
export const CONVENIENCE_RETRY_MS = 3000;
// On the desktop, where that is asked for, the keyboard keeps its own opacity.
export let opacityOffHere = false;
export const OPACITY_STYLE_ID = "hangul-ime-keyboard-opacity";
// On the root of a window whose focused element, a text field or what holds a web
// page, the overlaid keyboard would hide.
export const PAGE_ABOVE_KEYBOARD_ATTRIBUTE = "data-hangul-ime-page-above-keyboard";

// A stylesheet link rather than a style element: Steam copies the links of its
// own document into each window it makes, so the desktop's keyboard window, made
// anew at each opening, has the style from the start rather than at the next
// patchKeyboards.
export function opacityStyleHref(css: string): string {
    return `data:text/css,${encodeURIComponent(css)}`;
}

// The keyboard at its opacity. Over Steam's own pages, its holder takes its place
// below the page, which Steam shrinks to the space above it: nothing would show
// through. So there the holder lies over the page's foot instead, and the dark
// backdrop beside the keyboard, everything else in the holder, is hidden. Not where
// the keyboard would hide the field typed into (fitPageToKeyboard): there Steam
// shrinks the page as it does, the backdrop behind the keyboard.
// The holder is learned where it held the keyboard and backdrops alone, but its class
// may be another element's too: only one with the keyboard's frame as its own child
// is moved and emptied, so that no other element, a dialog or the page, is hidden.
export function opacityCss(classes: string[], holders: string[], percent: number): string {
    const keyboard = `${classes.map((name) => `.${name}`).join(",")}{opacity:${percent / 100} !important;}`;
    if (holders.length === 0) return keyboard;
    const others = classes.map((name) => `:not(.${name})`).join("");
    const withKeyboard = `:has(${classes.map((name) => `>.${name}`).join(",")})`;
    const page = `:root:not([${PAGE_ABOVE_KEYBOARD_ATTRIBUTE}]) `;
    const holder = (name: string) => `${page}.${name}${withKeyboard}`;
    const over = `${holders.map(holder).join(",")}{position:absolute !important;left:0 !important;right:0 !important;bottom:0 !important;}`;
    return `${keyboard}${over}${holders.map((name) => `${holder(name)}>${others}`).join(",")}{opacity:0 !important;}`;
}

// Where the keyboard lies over a page's foot and the field with focus is below its
// top, the page goes back to Steam's own layout, above the keyboard, and a text
// field is brought into sight. So too where a web page has the keys, as the store's:
// what holds it reaches below the keyboard's top, and over it would hide the
// keyboard. Kept so until the keyboard closes, whichever field has focus meanwhile:
// the page would jump at each move otherwise. Looked at as the keyboard opens, as
// focus moves, and at the keyboard's looks.
export function fitPagesToKeyboards(shown: SteamKeyboard[]) {
    const pages = new Set(shown.map((keyboard) => keyboard.m_keyboardDiv?.ownerDocument));
    for (const page of steamDocuments()) {
        if (!pages.has(page)) page.documentElement?.removeAttribute(PAGE_ABOVE_KEYBOARD_ATTRIBUTE);
    }
    for (const keyboard of shown) fitPageToKeyboard(keyboard);
}

export function fitPageToKeyboard(keyboard: SteamKeyboard) {
    const root = keyboard.m_keyboardDiv?.ownerDocument?.documentElement;
    if (!root || root.hasAttribute(PAGE_ABOVE_KEYBOARD_ATTRIBUTE)) return;
    if (!root.ownerDocument.getElementById(OPACITY_STYLE_ID)) return;
    const found = measureFieldBelowKeyboard(keyboard);
    if (!found || !fieldUnderKeyboard(found.fieldBottom, found.keyboardTop)) return;
    root.setAttribute(PAGE_ABOVE_KEYBOARD_ATTRIBUTE, "");
    if (!found.textField) return;
    const field = found.field;
    found.page.defaultView?.requestAnimationFrame?.(() => field.scrollIntoView?.({ block: "nearest" }));
}

export function applyKeyboardOpacity() {
    const classes = findKeyboardClasses();
    const css = opacityOffHere || keyboardOpacity >= KEYBOARD_OPACITY_MAX || classes.length === 0
        ? ""
        : opacityCss(classes, keyboardBackdropHolders, keyboardOpacity);
    for (const target of steamDocuments()) {
        let link = target.getElementById(OPACITY_STYLE_ID) as HTMLLinkElement | null;
        if (!css) {
            link?.remove();
            continue;
        }
        if (!link) {
            link = target.createElement("link");
            link.rel = "stylesheet";
            link.id = OPACITY_STYLE_ID;
            target.head.appendChild(link);
        }
        const href = opacityStyleHref(css);
        if (link.getAttribute("href") !== href) link.setAttribute("href", href);
    }
}

export function removeKeyboardOpacity() {
    for (const target of steamDocuments()) {
        target.getElementById(OPACITY_STYLE_ID)?.remove();
        target.documentElement?.removeAttribute(PAGE_ABOVE_KEYBOARD_ATTRIBUTE);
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
            setKeepKeyboardOnEnter(Boolean(state.keep_keyboard_on_enter));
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
