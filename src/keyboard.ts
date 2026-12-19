import { eventsHeard, getKeyboardMode, setKeyboardHangul } from "./backend";
import type { KeyboardMode } from "./backend";
import { applyKeyboardOpacity, fitPagesToKeyboards } from "./opacity";
import { ENGINE_LAYOUT_IDS, ENGLISH_LAYOUT_IDS, afterOneKey, keyboardModeDue, koreanAndEnglishOnly, leavesHangulFor, manyWithKorean, stillTyping, toggleOn, withoutCapsLock } from "./pure";
import { keyboardLayouts, keyboardShown, learnFromKeyboard, reactInstanceWithMethod, sendHostToggle, sendLetter, steamDocuments, typingIntoGame, watchKeyboardShown } from "./steam-internals";
import type { SteamKeyboard } from "./steam-internals";

// The keyboard class's own methods, kept as patchKeyboardClass found them; a key as
// Steam's keyboard hands it to TypeKeyInternal; and an update of its state. Steam's,
// so not typed further.
type OwnMethods = any;
type SteamKey = any;
type KeyboardStateUpdate = any;

// What is kept for each keyboard: the layout it was last seen on, whether the globe
// key is switching it, towards English, how many globe keys that switch has typed,
// the layout the last one was typed on and when, the switch's next look, and
// whether it has no Korean layout. Where the globe key goes through all the layouts,
// those chosen in Steam's settings (readLayouts), when Steam last told of a change of
// layout, which shows a little later, and, until it tells of a globe key's, the layout
// that key was pressed on, when, and the next look at what shows (lookAfterGlobe).
interface KeyboardState {
    layout: string | undefined;
    switching: boolean;
    noKorean: boolean;
    toEnglish?: boolean;
    tries?: number;
    pressedOn?: string;
    pressedAt?: number;
    nextLook?: ReturnType<typeof setTimeout>;
    cycled?: number[] | null;
    toldAt?: number;
    globeFrom?: string;
    globeAt?: number;
    globeLook?: ReturnType<typeof setTimeout>;
}

// The Steam keyboard, in a game that uses the bridge. Its Korean layout types each
// character through a key map of its own, which a game at a low frame rate reads too
// late, and which then has to be read back here; letters it types plainly. So:
// - the Korean layout shows as it is, but each jamo key types the letter at its
//   place, which is composed into Hangul like a physical keyboard's, and Hangul
//   mode follows the layout: on with the Korean layout, off with any other,
// - the globe key goes to the next layout at each press, as Steam's own, and Hangul
//   mode follows the layout as Steam tells of its change (noteLayoutChange), or, should
//   Steam no longer tell, as it shows (lookAfterGlobe). The Hangul key and the panel's
//   card go between the Korean and an English layout, past any others. That is with
//   the Korean layout and an English one, or two others or more. Else, where the
//   layouts cannot be read, and in Remote Play, where the host is switched before the
//   layout, the globe key switches between the Korean layout and the others, as Hangul
//   and English; with no Korean layout, it turns Hangul mode on and off,
// - while Hangul shows, Caps Lock does nothing, and long presses bring up no
//   extended characters.
// All of it only while typing into the game: Steam's own text fields, as in the
// overlay, get Steam's keyboard as it is.
// Only what shows and which letter goes out change: if this stops working after a
// Steam update, the keyboard goes on typing as Steam's own.
// The keyboard is looked for every 500 ms, and every 30 ms for a moment as Steam
// tells of one opening (keyboardShowing). The backend tells of each
// change of its mode (keyboardModeTold); it is asked for all the same at once as a
// keyboard opens, so that it never opens on a mode from before, and every 2 s while
// it may be needed, with a game using the bridge in focus, or Remote Play, or a
// keyboard open; otherwise every 30 s. With no events, as in Decky's API 1, or where
// the backend says it cannot send them (toldOfChanges), it is asked for at each look
// while it may be needed, and every 5 s otherwise. Told or answered, a mode older
// than one taken already is dropped, by its number (newerMode).
export const KEYBOARD_MODE_POLL_MS = 500;
// How often the input row is set again (Steam empties it as the layout changes),
// and its text asked for where the backend does not tell of a change.
export const BATCH_TEXT_POLL_MS = 60;
// Steam shows the row only with some text in it.
export const EMPTY_INPUT_ROW = " ";
export const GLOBE_KEY = "SwitchKeys_Layout";
export const KOREAN_LAYOUT = "korean";
export const LAYOUT_SWITCH_TRIES = 6;
// With all of Steam's layouts to go through: more than it has.
export const ALL_LAYOUTS_TRIES = 40;
// Switching the layout, how often it is looked at, and how long a globe key may
// take to show before it is pressed again: pressed before it shows, it would go
// one layout past.
export const LAYOUT_SWITCH_STEP_MS = 30;
export const LAYOUT_SHOW_MS = 150;
// The letter at each key of the Korean layout, by the Linux key code it carries.
export const KEYCODE_LETTERS: Record<number, string> = {
    16: "q", 17: "w", 18: "e", 19: "r", 20: "t", 21: "y", 22: "u", 23: "i", 24: "o", 25: "p",
    30: "a", 31: "s", 32: "d", 33: "f", 34: "g", 35: "h", 36: "j", 37: "k", 38: "l",
    44: "z", 45: "x", 46: "c", 47: "v", 48: "b", 49: "n", 50: "m",
};
export const CAPS_LOCK_KEY = "CapsLock";
export const EXTENDED_CHARS_ATTRIBUTE = "data-extended-chars";

export let keyboardMode: KeyboardMode = { active: false, hangul: false, english_on_close: true };

// Whether changes are told of, and asked for only now and then: only if this Decky
// has events and the backend, as it last answered, sends them. Until it first
// answers, and if its watch ends, everything is asked for on the timers.
export function toldOfChanges() {
    return eventsHeard() && keyboardMode.events === true;
}

export function setEnglishOnClose(enabled: boolean) {
    keyboardMode = { ...keyboardMode, english_on_close: enabled };
}
// Open for typing into the game, as last seen; and the Hangul mode to go back to
// when it opens again, after closing switched to English.
export let keyboardOpenForGame = false;
export let hangulBeforeClose: boolean | null = null;
export let lastHangulMode = false;
export const patchedKeyboardClasses = new Map<any, OwnMethods>();  // prototype -> its own methods
export const keyboards = new Set<SteamKeyboard>();  // keyboard components found
export const unextendedKeys = new Set<Element>();  // keys whose extended characters are hidden
export const keyboardObservers = new Map<Element, MutationObserver>();  // keyboard element -> MutationObserver
export const keyboardStates = new WeakMap<SteamKeyboard, KeyboardState>();  // keyboard -> { layout, switching, noKorean }

export function keyboardState(keyboard: SteamKeyboard) {
    let state = keyboardStates.get(keyboard);
    if (!state) {
        state = { layout: undefined, switching: false, noKorean: false };
        keyboardStates.set(keyboard, state);
    }
    return state;
}

export function layoutName(keyboard: SteamKeyboard) {
    return keyboard.state?.standardLayout?.name;
}

export function showsKorean(keyboard: SteamKeyboard) {
    return layoutName(keyboard) === KOREAN_LAYOUT;
}

// Hangul is showing: on the standard keys, not the numbers or emoji.
export function hangulShowing(keyboard: SteamKeyboard) {
    // While switching, as the mode being switched to.
    const hangul = hangulTarget ?? keyboardMode.hangul;
    return keyboardMode.active && hangul && keyboard.state?.layoutState === 0
        && typingIntoGame(keyboard);
}

export function hasManyLayouts(keyboard: SteamKeyboard, own: OwnMethods) {
    return typeof own.BIsKeyEnabled === "function" ? own.BIsKeyEnabled.call(keyboard, GLOBE_KEY) : true;
}

// Steam was seen to change the layout at a globe key without telling of it: what it
// tells is then not waited for, until this plugin or Steam starts again. The panel's
// light for the Steam keyboard shows it.
export let globeFallback = false;

// The layouts the globe key goes through one at a time, read as a keyboard opens;
// null where it goes between Hangul and English.
function readLayouts(): number[] | null {
    const layouts = keyboardLayouts();
    return manyWithKorean(layouts) || koreanAndEnglishOnly(layouts) ? layouts : null;
}

export function cycledLayouts(keyboard: SteamKeyboard): number[] | null {
    const layouts = keyboardMode.remote ? null : keyboardState(keyboard).cycled ?? null;
    // With two, a switch that looks at the layout until it shows does as well.
    return globeFallback && koreanAndEnglishOnly(layouts) ? null : layouts;
}

// The English layout typed on last, by Steam's number, kept through openings.
export let lastEnglish: number | null = null;

// Whether the layout showing is the one a switch goes to.
function showsWanted(keyboard: SteamKeyboard, toKorean: boolean) {
    const layouts = cycledLayouts(keyboard);
    if (toKorean || !layouts) return showsKorean(keyboard) === toKorean;
    return leavesHangulFor(keyboard.state?.standardLayout?.layout, layouts, lastEnglish);
}

export function typeLetter(keyboard: SteamKeyboard, letter: string, key: SteamKey) {
    const toggles = keyboard.state?.toggleStates ?? {};
    const shift = Boolean(key.strShifted) || toggleOn(toggles.Shift);
    // Switching to Hangul, the daemon may not compose yet: the letter waits. While a
    // switch is asked for, the mode last heard of says nothing: pressed quickly, the
    // daemon may have changed since.
    const waiting = hangulTarget === true || switchingToKorean(keyboard);
    if (waiting && (hangulTarget !== null || !keyboardMode.hangul) && !keyboardMode.remote) heldLetters.push({ keyboard, letter, shift });
    else sendLetter(keyboard, letter, shift);
    keyboard.setState((state: any) => ({
        ...state,
        toggleStates: {
            ...state.toggleStates,
            Shift: afterOneKey(state.toggleStates.Shift),
            Control: afterOneKey(state.toggleStates.Control),
            Alt: afterOneKey(state.toggleStates.Alt),
            AltGr: afterOneKey(state.toggleStates.AltGr),
        },
    }));
}

// From the globe key until the layout is seen to be Korean, which takes up to a
// step of switchLayout, the Korean layout may already show. Its keys then go as
// letters to wait for Hangul mode, as after it: left to Steam, they would be
// composed by Steam's own Hangul, apart from what the daemon composes next, and
// the syllable across the two would stay in pieces.
export function switchingToKorean(keyboard: SteamKeyboard) {
    if (!keyboardMode.active || keyboardMode.remote || keyboard.state?.layoutState !== 0) return false;
    const state = keyboardState(keyboard);
    return state.switching && !state.toEnglish && typingIntoGame(keyboard);
}

// From the globe key until the daemon has left Hangul mode, it would compose what is
// typed, so keys wait, whatever the keyboard already shows, and whatever mode was last
// heard of: an answer that Hangul is on is not taken once English is asked for. Not
// what is typed on the Korean layout when already on the way back to it: letters.
export function goingToEnglish(keyboard: SteamKeyboard) {
    // In Remote Play the host composes: nothing here has to wait for a mode.
    if (!keyboardMode.active || keyboardMode.remote || !typingIntoGame(keyboard)) return false;
    if (switchingToKorean(keyboard) && showsKorean(keyboard)) return false;
    return keyboardState(keyboard).toEnglish === true || hangulTarget === false;
}

export function releaseHeldKeys() {
    const held = heldKeys;
    heldKeys = [];
    typeHeldKeys(held);
}

function typeHeldKeys(held: typeof heldKeys) {
    for (const { keyboard, own, key, asShown } of held) {
        if (asShown) typeAsShown(keyboard, own, key);
        else own.TypeKeyInternal.call(keyboard, key);
    }
}

// Whether a key typed now is to come out as it shows: into the game, on a layout Steam
// has no IBus engine for. Steam turns on the engine of the Korean layout only after
// saving its settings, and does not give that up if the layout changes meanwhile: the
// globe key pressed quickly can leave Hangul on under an English layout, for good.
export function typesAsShown(keyboard: SteamKeyboard) {
    const layout = keyboard.state?.standardLayout?.layout;
    return typeof layout === "number" && !ENGINE_LAYOUT_IDS.includes(layout)
        && keyboardMode.active && typingIntoGame(keyboard);
}

// Type a key Steam's way, but past IBus, whichever engine it has on: Steam looks for
// its input context as it starts, and without one types the letter itself.
export function typeAsShown(keyboard: SteamKeyboard, own: OwnMethods, key: SteamKey) {
    const context = keyboard.context;
    if (!context) return own.TypeKeyInternal.call(keyboard, key);
    keyboard.context = null;
    try {
        return own.TypeKeyInternal.call(keyboard, key);
    }
    finally {
        // Not if React, drawing it meanwhile, has given it one.
        if (keyboard.context === null) keyboard.context = context;
    }
}

export function patchKeyboardClass(keyboard: SteamKeyboard) {
    const prototype = Object.getPrototypeOf(keyboard);
    if (patchedKeyboardClasses.has(prototype)) return;
    const own = {
        TypeKeyInternal: prototype.TypeKeyInternal,
        BIsKeyEnabled: prototype.BIsKeyEnabled,
        LongPressTimerExpired: prototype.LongPressTimerExpired,
        setState: prototype.setState,
        hadSetState: Object.prototype.hasOwnProperty.call(prototype, "setState"),
    };
    patchedKeyboardClasses.set(prototype, own);
    prototype.TypeKeyInternal = function (this: SteamKeyboard, key: SteamKey) {
        if (keyboardMode.active && key?.strKey === GLOBE_KEY && typingIntoGame(this)) {
            pressGlobe(this, own);
            return undefined;
        }
        // Typed before the next look at a layout Steam did not tell of.
        lookAfterGlobe(this);
        if (goingToEnglish(this)) {
            heldKeys.push({ keyboard: this, own, key, asShown: typesAsShown(this) });
            return undefined;
        }
        if (key?.strKey === CAPS_LOCK_KEY && hostToggleShowing(this)) {
            // Remote Play: Caps Lock, of no use for Hangul, switches the host
            // alone, to bring it back in step with the layout shown here. A touch
            // has sent it already, as it came down.
            if (!capsTouched) pressCapsOnce();
            return undefined;
        }
        // In Remote Play by the layout alone: a jamo key pressed while the mode is
        // still switching would otherwise go as Steam's own Hangul, which the host
        // gets as a digit.
        if (hangulShowing(this) || hostToggleShowing(this) || switchingToKorean(this)) {
            if (key?.strKey === CAPS_LOCK_KEY) return undefined;
            const letter = showsKorean(this) ? KEYCODE_LETTERS[Number(key?.strKeycode)] : null;
            if (letter) {
                typeLetter(this, letter, key);
                return undefined;
            }
        }
        const layout = this.state?.standardLayout?.layout;
        if (key?.strKey !== GLOBE_KEY && ENGLISH_LAYOUT_IDS.includes(layout)) lastEnglish = layout;
        if (typesAsShown(this)) return typeAsShown(this, own, key);
        return own.TypeKeyInternal.call(this, key);
    };
    if (typeof own.BIsKeyEnabled === "function") {
        // With one layout the globe key is hidden; in this mode it has a use.
        prototype.BIsKeyEnabled = function (this: SteamKeyboard, key: SteamKey) {
            if (key === GLOBE_KEY && keyboardMode.active && typingIntoGame(this)) return true;
            return own.BIsKeyEnabled.call(this, key);
        };
    }
    if (typeof own.LongPressTimerExpired === "function") {
        // Touch and mouse start this timer on every key, whatever the key's attribute
        // says. Left alone here, the key is typed when it is let go. Backspace
        // repeats through this timer, and keeps doing so.
        prototype.LongPressTimerExpired = function (this: SteamKeyboard, source: unknown) {
            const slot = hangulShowing(this) ? this.LongPressSlot?.(source) : null;
            if (slot?.holdTarget && slot.holdTarget.getAttribute("data-key") !== "Backspace") {
                slot.nTimer = null;
                return undefined;
            }
            return own.LongPressTimerExpired.call(this, source);
        };
    }
    // Caps Lock comes on by touch, held, and by a stick click too: while Hangul
    // shows, every change keeps it off.
    // The left stick's click turns Caps Lock on here, not through TypeKeyInternal: in
    // Remote Play that is the host's switch too.
    prototype.setState = function (this: SteamKeyboard, update: any, callback: any) {
        noteLayoutChange(this, update);
        const remoteKorean = hostToggleShowing(this);
        if (!remoteKorean && !hangulShowing(this)) return own.setState.call(this, update, callback);
        const keyboard = this;
        const noteCaps = (before: KeyboardStateUpdate, after: KeyboardStateUpdate) => {
            if (!remoteKorean) return;
            noteCapsTurnedOn(keyboard, before, after);
            noteCapsTouch(before, after);
        };
        const next = typeof update === "function"
            ? (state: any, props: any) => {
                const result = update(state, props);
                noteCaps(state, result);
                return withoutCapsLock(result);
            }
            : (noteCaps(keyboard.state, update), withoutCapsLock(update));
        return own.setState.call(this, next, callback);
    };
}

export function unpatchKeyboardClasses() {
    for (const [prototype, own] of patchedKeyboardClasses) {
        prototype.TypeKeyInternal = own.TypeKeyInternal;
        if (own.BIsKeyEnabled) prototype.BIsKeyEnabled = own.BIsKeyEnabled;
        if (own.LongPressTimerExpired) prototype.LongPressTimerExpired = own.LongPressTimerExpired;
        if (own.hadSetState) prototype.setState = own.setState;
        else delete prototype.setState;
    }
    patchedKeyboardClasses.clear();
    globeFallback = false;
}

// Press the globe key Steam's way until the layout is the one wanted, or give up.
export function switchLayout(keyboard: SteamKeyboard, toKorean: boolean) {
    const state = keyboardState(keyboard);
    const own = patchedKeyboardClasses.get(Object.getPrototypeOf(keyboard));
    if (!own) return;
    state.toEnglish = !toKorean;
    state.tries = 0;
    if (state.switching) {
        // Asked for again while switching: the switch on its way goes the new way,
        // from now rather than its next look.
        clearTimeout(state.nextLook);
        step();
        return;
    }
    state.switching = true;
    state.pressedOn = undefined;
    function step() {
        state.nextLook = undefined;
        const toKorean = !state.toEnglish;
        const name = layoutName(keyboard);
        const shown = name !== state.pressedOn || Date.now() - state.pressedAt! >= LAYOUT_SHOW_MS;
        if (shown && showsWanted(keyboard, toKorean)) {
            state.switching = false;
            state.toEnglish = false;
            state.layout = name;
            switchHangulMode(toKorean);
            return;
        }
        if (!keyboard.m_keyboardDiv?.isConnected || !keyboardShown(keyboard) || !typingIntoGame(keyboard)) {
            state.switching = false;  // closed meanwhile: done again as it opens
            state.toEnglish = false;
            // Typing is over: letters held for Hangul would come out later, elsewhere.
            dropHeldLetters(keyboard);
            releaseHeldKeys();
            return;
        }
        if (!shown) {
            state.nextLook = setTimeout(step, LAYOUT_SWITCH_STEP_MS);
            return;
        }
        const layouts = cycledLayouts(keyboard);
        const tries = !layouts ? LAYOUT_SWITCH_TRIES : layouts.length || ALL_LAYOUTS_TRIES;
        if (state.tries! >= tries) {
            state.switching = false;
            state.toEnglish = false;
            releaseHeldKeys();
            if (toKorean) {
                // No Korean layout to go to: the letters are composed all the same.
                state.noKorean = true;
                switchHangulMode(true);
            }
            return;
        }
        state.tries! += 1;
        state.pressedOn = name;
        state.pressedAt = Date.now();
        own.TypeKeyInternal.call(keyboard, { strKey: GLOBE_KEY });
        state.nextLook = setTimeout(step, LAYOUT_SWITCH_STEP_MS);
    }
    step();
}

function dropHeldLetters(keyboard: SteamKeyboard) {
    if (hangulTarget === null) heldLetters = heldLetters.filter((held) => held.keyboard !== keyboard);
}

// Where the globe key goes through all the layouts: Steam tells its keyboard of the
// next one as it is pressed, before it shows, and Hangul mode goes with it at once, so
// that what is typed next waits for the mode as in a switch. A switch looks at the
// layouts it passes itself.
export function noteLayoutChange(keyboard: SteamKeyboard, update: KeyboardStateUpdate) {
    const name = update?.standardLayout?.name;
    if (!name) return;
    const state = keyboardState(keyboard);
    stopLookingAfterGlobe(state);
    if (!keyboardMode.active || !cycledLayouts(keyboard)) return;
    if (state.switching || !keyboardShown(keyboard) || !typingIntoGame(keyboard)) return;
    state.layout = name;
    state.toldAt = Date.now();
    if (name === KOREAN_LAYOUT) state.noKorean = false;
    switchHangulMode(name === KOREAN_LAYOUT);
}

function stopLookingAfterGlobe(state: KeyboardState) {
    clearTimeout(state.globeLook);
    state.globeFrom = undefined;
}

// A globe key Steam has not told of: its layout may not change at all, as with a key
// that did not take, or change untold, as after a Steam update that renames what is
// looked for. Only the second is the fallback's: the mode then goes with the layout as
// it shows, looked at every step for as long as it may take.
function lookAfterGlobe(keyboard: SteamKeyboard) {
    const state = keyboardState(keyboard);
    if (state.globeFrom === undefined) return;
    clearTimeout(state.globeLook);
    if (state.switching || !keyboardMode.active || !keyboardShown(keyboard) || !typingIntoGame(keyboard)) {
        stopLookingAfterGlobe(state);
        return;
    }
    const name = layoutName(keyboard);
    if (name && name !== state.globeFrom) {
        if (!globeFallback) console.warn("Hangul IME Bridge: Steam did not tell of the globe key's layout; following what shows instead.");
        globeFallback = true;
        state.globeFrom = name;
        state.layout = name;
        if (name === KOREAN_LAYOUT) state.noKorean = false;
        switchHangulMode(name === KOREAN_LAYOUT);
    }
    if (!cycledLayouts(keyboard) || Date.now() - state.globeAt! >= LAYOUT_SHOW_MS) stopLookingAfterGlobe(state);
    else state.globeLook = setTimeout(() => lookAfterGlobe(keyboard), LAYOUT_SWITCH_STEP_MS);
}

// In Remote Play the globe key also switches the host PC, by its Right Alt, sent
// at once, so the keys typed after it reach the host in the new mode. The layout
// switches once it is let go: a layout switching while it is held makes the host
// switch more than once when pressed quickly (not when Right Alt goes alone).
export function pressGlobe(keyboard: SteamKeyboard, own: OwnMethods) {
    const state = keyboardState(keyboard);
    if (cycledLayouts(keyboard)) {
        if (state.switching) {
            // A switch still on its way past the layouts ends here: one on from where it is.
            clearTimeout(state.nextLook);
            state.switching = false;
            state.toEnglish = false;
            dropHeldLetters(keyboard);
        }
        // Pressed again before the last one shows, from the same layout still.
        state.globeFrom ??= layoutName(keyboard);
        state.globeAt = Date.now();
        own.TypeKeyInternal.call(keyboard, { strKey: GLOBE_KEY });
        lookAfterGlobe(keyboard);
        return;
    }
    const switchHere = () => {
        // Pressed again while switching, before the layout shows it: back the other
        // way from where it is going, not from what shows.
        const toKorean = state.switching ? state.toEnglish === true : !showsKorean(keyboard);
        if (hasManyLayouts(keyboard, own) && !state.noKorean) switchLayout(keyboard, toKorean);
        else switchHangulMode();
    };
    if (keyboardMode.remote) sendHostToggle().then(switchHere, switchHere);
    else switchHere();
}

// The panel's card pressed in Remote Play: the panel is open over the stream, which then
// gets no keys. Pressed twice, nothing is owed.
export const PANEL_CLOSED_WAIT_MS = 300;
export let hostToggleOwed = false;

export function toggleHostWhenPanelCloses(page: Document | null | undefined) {
    hostToggleOwed = !hostToggleOwed;
    if (!page || listeningOn(page, "panel closing")) return;
    listenOn(page, "panel closing", [["visibilitychange", () => {
        if (page.visibilityState !== "hidden" || !hostToggleOwed) return;
        hostToggleOwed = false;
        // Not if the stream ended meanwhile: Right Alt would go to Steam itself.
        setTimeout(() => {
            if (keyboardMode.remote) sendHostToggle();
        }, PANEL_CLOSED_WAIT_MS);
    }, false]]);
}

// What this module listens to on Steam's pages, by what it is for: taken off as the
// plugin unloads (unlistenPages), or a plugin loaded again, as on an update, would
// have the old module's listeners run beside its own until Steam starts again. A
// page whose window has closed is forgotten as another is listened to: the desktop
// keyboard's window is made anew at each opening.
export type PageListener = [type: string, listener: (event: any) => void, capture: boolean];
export const pageListeners = new Map<string, Map<Document, PageListener[]>>();  // what for -> page -> its listeners

export function listeningOn(page: Document, purpose: string) {
    return Boolean(pageListeners.get(purpose)?.has(page));
}

export function listenOn(page: Document, purpose: string, listeners: PageListener[]) {
    let pages = pageListeners.get(purpose);
    if (!pages) pageListeners.set(purpose, pages = new Map());
    for (const closed of [...pages.keys()].filter((known) => !known.defaultView)) pages.delete(closed);
    for (const [type, listener, capture] of listeners) page.addEventListener(type, listener, capture);
    pages.set(page, listeners);
}

export function unlistenPages() {
    for (const pages of pageListeners.values()) {
        for (const [page, listeners] of pages) {
            for (const [type, listener, capture] of listeners) page.removeEventListener(type, listener, capture);
        }
    }
    pageListeners.clear();
}

// Caps Lock shows what it does in Remote Play while Hangul shows. Steam draws the
// label; only its text is changed, and put back afterwards.
export const HOST_TOGGLE_LABEL = "한/영";
export const relabeledKeys = new Map<Node, string | null>();  // text node -> its own text

export function capsLabel(root: Element | null | undefined) {
    const key = root?.querySelector(`[data-key="${CAPS_LOCK_KEY}"]`);
    if (!key) return null;
    const walker = key.ownerDocument.createTreeWalker(key, 4);  // text nodes
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeValue!.trim()) return node;
    }
    return null;
}

// The Korean layout shows in Remote Play, on the standard keys: by the layout, not
// the mode, so the label changes in the same frame as the layout.
export function hostToggleShowing(keyboard: SteamKeyboard) {
    return Boolean(keyboardMode.remote) && keyboard.state?.layoutState === 0 && showsKorean(keyboard)
        && typingIntoGame(keyboard);
}

// Caps Lock in Remote Play's Korean layout comes three ways: typed (a controller's
// press, a touch alone), held with another key touched, and by the stick's click.
// One switch per press, as React may run an update more than once and a touch can
// come both as held and as typed: those come at once, while presses in a row come
// 118ms apart and more (measured), so the window is short enough to let them all go.
export const CAPS_PRESS_MS = 50;
export let capsPressedAt = 0;

export function pressCapsOnce() {
    if (Date.now() - capsPressedAt < CAPS_PRESS_MS) return;
    capsPressedAt = Date.now();
    setTimeout(sendHostToggle, 0);
}

// The stick's click turns Caps Lock on as it is let go, outside TypeKeyInternal. The
// host is switched as it goes down already (watchStickClick); this is for when that
// was not seen.
export let stickSwitched = false;

export function noteCapsTurnedOn(keyboard: SteamKeyboard, before: KeyboardStateUpdate, after: KeyboardStateUpdate) {
    const was = before?.toggleStates?.CapsLock ?? 0;
    const now = after?.toggleStates?.CapsLock ?? 0;
    if ((was & 3) !== 0 || (now & 3) === 0) return;
    // Not a change of layout, which may carry toggle states of its own along.
    if ("standardLayout" in after && after.standardLayout !== before?.standardLayout) return;
    if ("layoutState" in after && after.layoutState !== before?.layoutState) return;
    // The stick let go: whatever came between, the key is no longer down.
    setTimeout(() => showKeyHeld(keyboard, CAPS_LOCK_KEY, false), 0);
    if (stickSwitched) stickSwitched = false;
    else pressCapsOnce();
}

// A touch on Caps Lock while another key is touched makes it a held modifier to
// Steam, which then never types it: it is taken here as it comes down instead.
// Only an update of the touches says whether it is still held, each with a new count
// of touches per key; other updates carry the state already stripped of it.
export let capsTouched = false;

export function noteCapsTouch(before: KeyboardStateUpdate, after: KeyboardStateUpdate) {
    const caps = after?.toggleStates?.CapsLock;
    if (caps === undefined || !after.rgLayoutTouchCount || after.rgLayoutTouchCount === before?.rgLayoutTouchCount) return;
    const held = (caps & 4) !== 0;
    if (held && !capsTouched) pressCapsOnce();
    capsTouched = held;
}

// The stick's click presses no key Steam draws as pressed: drawn here as a touch is,
// for as long as the stick is held down.
export const LSTICK_CLICK_BUTTON = 15;

export function showKeyHeld(keyboard: SteamKeyboard, name: string, held: boolean) {
    if (!held) {
        // Let go: whatever a touch meanwhile left there, the key is no longer down.
        const down = keyboard.state?.keyDown?.key;
        if (down === name || down == null) keyboard.setState({ keyDown: { key: null, keyRow: -1, keyCol: -1 } });
        return;
    }
    const key = keyboard.m_keyboardDiv?.querySelector(`[data-key="${name}"]`);
    if (!key) return;
    const keyRow = parseFloat(key.getAttribute("data-key-row"));
    const keyCol = parseFloat(key.getAttribute("data-key-col"));
    keyboard.setState({ keyDown: { key: name, keyRow, keyCol } });
}

// Watched on the whole page: a touch meanwhile can move the controller's focus, and
// the release then goes to an element outside the keyboard.
export let stickHeld = false;

export function watchStickClick(root: Element) {
    const page = root.ownerDocument;
    if (!page || listeningOn(page, "stick click")) return;
    // Returns whether a keyboard here shows Remote Play's Korean layout.
    const show = (held: boolean) => {
        let shown = false;
        for (const keyboard of keyboards) {
            if (keyboard.m_keyboardDiv?.ownerDocument !== page) continue;
            if (held && !hostToggleShowing(keyboard)) continue;
            showKeyHeld(keyboard, CAPS_LOCK_KEY, held);
            shown = true;
        }
        return shown;
    };
    // The host switches as the stick goes down, as a key would.
    const follow = (held: boolean) => (event: any) => {
        if (event.detail?.button !== LSTICK_CLICK_BUTTON) return;
        if (held && event.detail?.is_repeat) return;
        stickHeld = held;
        if (show(held) && held) {
            stickSwitched = true;
            pressCapsOnce();
        }
    };
    listenOn(page, "stick click", [
        ["vgp_onbuttondown", follow(true), true],
        ["vgp_onbuttonup", follow(false), true],
        // Once a touch comes in, the stick's release no longer reaches this page: the
        // touch ends the look of it held.
        ["touchstart", () => {
            if (!stickHeld) return;
            stickHeld = false;
            show(false);
        }, true],
    ]);
}

export function showHostToggleKey(keyboard: SteamKeyboard) {
    if (!hostToggleShowing(keyboard)) return false;
    const label = capsLabel(keyboard.m_keyboardDiv);
    if (label && label.nodeValue !== HOST_TOGGLE_LABEL) {
        if (!relabeledKeys.has(label)) relabeledKeys.set(label, label.nodeValue);
        label.nodeValue = HOST_TOGGLE_LABEL;
    }
    return true;
}

export function restoreHostToggleKeys() {
    for (const [label, text] of relabeledKeys) {
        if (label.isConnected && label.nodeValue === HOST_TOGGLE_LABEL) label.nodeValue = text;
    }
    relabeledKeys.clear();
}

export function findKeyboards() {
    for (const target of steamDocuments()) {
        const key = target.querySelector?.("[data-key]");
        if (!key) continue;
        const keyboard = reactInstanceWithMethod(key, "TypeKeyInternal");
        if (!keyboard) continue;
        watchKeyboardShown(keyboard.props?.VirtualKeyboardManager);
        patchKeyboardClass(keyboard);
        if (learnFromKeyboard(keyboard)) applyKeyboardOpacity();
        if (!keyboards.has(keyboard)) {
            keyboards.add(keyboard);
            keyboard.forceUpdate?.();
        }
    }
    for (const keyboard of keyboards) {
        if (!keyboard.m_keyboardDiv?.isConnected) keyboards.delete(keyboard);
    }
}

// The look of Hangul: no extended characters, so a controller's press types the key
// at once. Touch and mouse are handled in LongPressTimerExpired.
export function showHangul(keyboard: SteamKeyboard) {
    const root = keyboard.m_keyboardDiv;
    if (!root) return;
    for (const key of root.querySelectorAll(`[${EXTENDED_CHARS_ATTRIBUTE}]`)) {
        key.removeAttribute(EXTENDED_CHARS_ATTRIBUTE);
        unextendedKeys.add(key);
    }
}

export function hideHangul() {
    for (const key of unextendedKeys) {
        if (key.isConnected) key.setAttribute(EXTENDED_CHARS_ATTRIBUTE, "1");
    }
    unextendedKeys.clear();
}

export function turnOffCapsLock(keyboard: SteamKeyboard) {
    if (!keyboard.state?.toggleStates?.CapsLock) return;
    keyboard.setState((state: any) => ({ ...state, toggleStates: { ...state.toggleStates, CapsLock: 0 } }));
}

export function watchKeyboard(keyboard: SteamKeyboard) {
    const root = keyboard.m_keyboardDiv;
    if (!root || keyboardObservers.has(root)) return;
    const Observer = root.ownerDocument.defaultView.MutationObserver;
    const observer = new Observer(() => {
        if (hangulShowing(keyboard)) showHangul(keyboard);
        if (!showHostToggleKey(keyboard)) restoreHostToggleKeys();
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    keyboardObservers.set(root, observer);
    watchStickClick(root);
    watchFocusMoves(root.ownerDocument);
}

export function unwatchKeyboards() {
    for (const observer of keyboardObservers.values()) observer.disconnect();
    keyboardObservers.clear();
}

// The layout follows Hangul mode: as the keyboard opens, it shows the layout of the
// mode it is in, whichever one Steam opened it on; and while it is open, a change of
// mode some other way, as by the panel's card or a physical Hangul key, changes the
// layout too. A change of layout while open, other than by the globe key, which is
// already a change of mode, sets the mode.
export function followLayout(keyboard: SteamKeyboard) {
    const state = keyboardState(keyboard);
    if (state.switching) return;
    const name = layoutName(keyboard);
    const korean = name === KOREAN_LAYOUT;
    const own = patchedKeyboardClasses.get(Object.getPrototypeOf(keyboard));
    const many = Boolean(own) && hasManyLayouts(keyboard, own);
    if (state.layout !== name) {
        // Told of a change that does not show yet: the mode went with it already.
        if (state.toldAt !== undefined && Date.now() - state.toldAt < LAYOUT_SHOW_MS) return;
        const opening = state.layout === undefined;
        state.layout = name;
        if (korean) state.noKorean = false;
        if (opening) {
            if (korean === keyboardMode.hangul) return;
            if (many && !(keyboardMode.hangul && state.noKorean)) switchLayout(keyboard, keyboardMode.hangul);
            // With the Korean layout alone, it can only type Hangul.
            else if (korean) switchHangulMode(true);
            return;
        }
        if (korean !== keyboardMode.hangul && !(state.noKorean && keyboardMode.hangul)) switchHangulMode(korean);
        return;
    }
    if (keyboardMode.hangul !== lastHangulMode && korean !== keyboardMode.hangul && !state.noKorean && many) {
        switchLayout(keyboard, keyboardMode.hangul);
    }
}

// Closing the keyboard after typing into the game switches to English, so the
// game's keys work as controls again; opening it again goes back to Hangul, unless
// the mode was changed meanwhile some other way.
export function keyboardClosed() {
    if (!keyboardMode.english_on_close) return;
    hangulBeforeClose = keyboardMode.hangul;
    if (keyboardMode.hangul) switchHangulMode(false);
}

// The mode chosen while the keyboard is closed, with the panel's button or a toggle
// key: the keyboard opens in it, rather than in the one it closed in. Choosing it
// twice may come back to where it was, and still counts.
export function modeChosenWhileClosed() {
    hangulBeforeClose = null;
}

// A mode told or asked for that is not the one the keyboard has: changed some other
// way, as chosen. The switch on closing is not one: its own answer has its mode.
function modeChangedElsewhere(next: KeyboardMode) {
    if (next.hangul !== keyboardMode.hangul) modeChosenWhileClosed();
}

// Returns true if this takes care of the keyboard's layout as it opens.
export function keyboardOpened(keyboard: SteamKeyboard) {
    const restore = hangulBeforeClose;
    hangulBeforeClose = null;
    if (!restore || keyboardMode.hangul || !keyboardMode.english_on_close) return false;
    const state = keyboardState(keyboard);
    const own = patchedKeyboardClasses.get(Object.getPrototypeOf(keyboard));
    state.layout = layoutName(keyboard);
    if (own && hasManyLayouts(keyboard, own) && !state.noKorean && !showsKorean(keyboard)) switchLayout(keyboard, true);
    else switchHangulMode(true);
    return true;
}

export function updateKeyboards() {
    let showing = false;
    let relabeled = false;
    let openForGame = null;
    for (const keyboard of keyboards) {
        watchKeyboard(keyboard);
        const state = keyboardState(keyboard);
        // Closed, the keyboard may stay in the page: opening it again is an opening
        // all the same. Typing into Steam's own fields, it is Steam's as it is.
        if (!keyboardMode.active || !keyboardShown(keyboard) || !typingIntoGame(keyboard)) {
            if (!state.switching) state.layout = undefined;
            state.toldAt = undefined;
            continue;
        }
        openForGame = keyboard;
        if (state.layout === undefined) state.cycled = readLayouts();
        if (!keyboardOpenForGame) {
            keyboardOpenForGame = true;
            if (keyboardOpened(keyboard)) continue;
        }
        followLayout(keyboard);
        if (hangulShowing(keyboard)) {
            showing = true;
            turnOffCapsLock(keyboard);
            showHangul(keyboard);
        }
        if (showHostToggleKey(keyboard)) relabeled = true;
    }
    if (!showing) hideHangul();
    if (!relabeled) restoreHostToggleKeys();
    if (keyboardOpenForGame && !openForGame) {
        keyboardOpenForGame = false;
        keyboardClosed();
    }
    lastHangulMode = keyboardMode.hangul;
}

export function setKeyboardMode(next: KeyboardMode) {
    const activeChanged = next.active !== keyboardMode.active;
    keyboardMode = next;
    if (activeChanged) {
        // The globe key shows or hides with the mode.
        for (const keyboard of keyboards) keyboard.forceUpdate?.();
    }
    updateKeyboards();
}

// The mode being switched to, while the daemon takes it; and how many switches
// there have been, so that a poll sent before one is not taken after it. A number
// cannot tell that: the backend's mode may be newer than the switch's request and
// still not have it.
export let hangulTarget: boolean | null = null;
export let modeSwitches = 0;

// The number of the last mode taken (main.py next_seq): a mode the backend read
// earlier, an event or an answer however late it comes, is not taken after it. One
// without a number is taken, as from a backend that numbers none.
export let modeSeq = -Infinity;

export function newerMode(mode: KeyboardMode): boolean {
    if (mode.seq !== undefined && mode.seq < modeSeq) return false;
    modeSeq = mode.seq ?? modeSeq;
    return true;
}
// Letters typed on the Korean layout while switching to Hangul: sent once it is on,
// so they are composed rather than typed as English.
export let heldLetters: { keyboard: SteamKeyboard; letter: string; shift: boolean }[] = [];
// Keys typed while switching to English, and whether the layout they were typed on, not
// the one showing once they go, types as it shows.
export let heldKeys: { keyboard: SteamKeyboard; own: OwnMethods; key: SteamKey; asShown: boolean }[] = [];

// Type what waited for this mode. What was typed on the way to the other one, where a
// keyboard is going already, waits for that.
function sendHeld(hangul: boolean) {
    const letters = hangul ? heldLetters : heldLetters.filter(({ keyboard }) => !switchingToKorean(keyboard));
    heldLetters = heldLetters.filter((held) => !letters.includes(held));
    // A keyboard closed meanwhile, or now on a text field of Steam's own: its letters
    // were for the game, and would come out somewhere else.
    const wanted = stillTyping(letters, (keyboard) => keyboardShown(keyboard) && typingIntoGame(keyboard));
    for (const { keyboard, letter, shift } of wanted) sendLetter(keyboard, letter, shift);
    const keys = hangul ? heldKeys.filter(({ keyboard }) => !goingToEnglish(keyboard)) : heldKeys;
    heldKeys = heldKeys.filter((held) => !keys.includes(held));
    typeHeldKeys(keys);
}

export async function switchHangulMode(on?: boolean) {
    const target = on ?? !(hangulTarget ?? keyboardMode.hangul);
    if (target === (hangulTarget ?? keyboardMode.hangul)) {
        // Asked for already, what waits for it goes as it is answered.
        if (hangulTarget === null) sendHeld(target);
        return;
    }
    hangulTarget = target;
    modeSwitches += 1;
    const asked = modeSwitches;
    let next = null;
    try {
        next = await setKeyboardHangul(target);
    }
    catch {
        /* the mode stays as it was */
    }
    // A newer switch took over: told by its number, as one before it may have asked for
    // the same, and its answer is not the last one's.
    if (modeSwitches !== asked) return;
    hangulTarget = null;
    modeSwitches += 1;
    if (next && newerMode(next)) {
        lastHangulMode = next.hangul;  // asked for here, so no layout to follow
        setKeyboardMode(next);
    }
    sendHeld(next?.hangul ?? target);
}

export let keyboardModeAskedAt = 0;

// The pages a keyboard is open over, fitted to it (fitPagesToKeyboards in opacity.ts).
export function fitPages() {
    try {
        fitPagesToKeyboards([...keyboards].filter(keyboardShown));
    }
    catch {
        /* the next look fits them */
    }
}

// Focus moved with the keyboard open, as to a field lower on the page.
export function watchFocusMoves(page: Document) {
    if (listeningOn(page, "focus moves")) return;
    listenOn(page, "focus moves", [["focusin", () => {
        if (keyboards.size > 0) fitPages();
    }, true]]);
}

export function anyKeyboardShown() {
    for (const keyboard of keyboards) {
        if (keyboardShown(keyboard)) return true;
    }
    return false;
}

export function followKeyboardMode() {
    try {
        findKeyboards();
    }
    catch {
        /* no keyboard to change this time */
    }
    // If it cannot be told whether a keyboard is open, the mode is asked for as
    // often as while one is.
    let shown = true;
    try {
        shown = anyKeyboardShown();
    }
    catch {
        /* as open */
    }
    const active = Boolean(keyboardMode.active);
    const sinceAsked = Date.now() - keyboardModeAskedAt;
    if (keyboardModeDue(shown, active, sinceAsked, toldOfChanges())) askKeyboardMode();
    // Told of each change, the mode is asked for less often, but the keyboards are
    // matched to it as often as when each look asked: an opening may show only a
    // look or two after Steam tells of it, its layout not there yet. As then, not
    // while a switch is on its way.
    else if (keyboardModeDue(shown, active, sinceAsked) && hangulTarget === null) updateKeyboards();
    fitPages();
}

// The mode as the backend tells it changed. Not while a switch is on its way: its
// answer has the mode then, as an ask sent before it would; nor its number, which
// would drop that answer, read before an event that came first.
export function keyboardModeTold(mode: KeyboardMode) {
    if (hangulTarget !== null || !newerMode(mode)) return;
    keyboardModeAskedAt = Date.now();  // as good as asked
    modeChangedElsewhere(mode);
    setKeyboardMode(mode);
}

// Steam tells of a keyboard opening before it shows its layout: until it is seen
// open for the game, it is looked at often rather than at the next look, so that
// it is matched to the mode, which is known already, a moment after it opens.
export const OPENING_LOOK_MS = 30;
export const OPENING_LOOKS = 20;
export let openingLook: ReturnType<typeof setTimeout> | undefined;

export function keyboardShowing() {
    askKeyboardMode();
    stopOpeningLooks();
    let looks = 0;
    const look = () => {
        openingLook = undefined;
        // As at each look, not while a switch is on its way.
        if (hangulTarget === null) {
            try {
                findKeyboards();  // a keyboard may be made anew as it opens
            }
            catch {
                /* the looks find it */
            }
            updateKeyboards();
        }
        fitPages();
        looks += 1;
        if (!keyboardOpenForGame && looks < OPENING_LOOKS) openingLook = setTimeout(look, OPENING_LOOK_MS);
    };
    look();
}

export function stopOpeningLooks() {
    clearTimeout(openingLook);
    openingLook = undefined;
}

export function askKeyboardMode() {
    if (hangulTarget !== null) return;
    keyboardModeAskedAt = Date.now();
    const sentAt = modeSwitches;
    getKeyboardMode()
        .then((mode) => {
            if (hangulTarget !== null || sentAt !== modeSwitches || !newerMode(mode)) return;
            modeChangedElsewhere(mode);
            setKeyboardMode(mode);
        })
        .catch(() => {});
}
