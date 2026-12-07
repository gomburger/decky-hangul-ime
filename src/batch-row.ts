// Batched paste: the text held for sending, shown on the Steam keyboard's input row.
import { getBatchText, setBatchRowMissing } from "./backend";
import { EMPTY_INPUT_ROW, findKeyboards, goingToEnglish, keyboardMode, keyboards, toldOfChanges } from "./keyboard";
import { batchTextDue } from "./pure";
import { drawNow, findInputRowHook, inputRowHas, keyboardAtTop, keyboardShown, setInputRow, steamDocuments, typingIntoGame, widenInputRow } from "./steam-internals";
import type { SteamKeyboard } from "./steam-internals";

export function keyboardTypingIntoGame() {
    for (const keyboard of keyboards) {
        if (keyboardShown(keyboard) && typingIntoGame(keyboard)) return keyboard;
    }
    return null;
}

export let batchRowMissing = false;
export let batchTextAsked = false;
// The text as last asked for, while a keyboard has been typing into the game since:
// set again at each look, as Steam empties the row when the layout changes. null
// until asked for, so that a keyboard opening shows nothing from before, and once
// told it changed, until asked for again. Not set again while going to English:
// the daemon sends what is held as it leaves Hangul, so the row would show it again
// only to have it gone a moment later.
export let batchText: string | null = null;
export let batchTextAskedAt = 0;
// Told it changed, or not asked for yet: asked for at the next look.
export let batchTextChanged = true;
// The greatest number seen, told of a change or answered with its text (main.py
// next_seq): a change told, or an answer read, before it is dropped. An answer read
// after the last change told has its text, and is not asked for again. Without a
// number, as from a backend that numbers none, an answer to an ask sent before a
// change told is dropped, and an event is taken.
export let batchTextSeq = -Infinity;
// Looks that found no keyboard typing into the game: an answer to an ask sent
// before one is not kept.
export let batchTextClosings = 0;

export function reportInputRow(found: boolean) {
    if (found === !batchRowMissing) return;
    batchRowMissing = !found;
    setBatchRowMissing(batchRowMissing).catch(() => {});
}

// What the row is to show, or null to leave it as it is: the text held, unless
// going to English, when the daemon is about to send it; at the top, where the
// row stays, empty rather than nothing (it then shows nothing from before nor
// what is about to be sent, and the keys do not move).
export function rowWanted(keyboard: SteamKeyboard, atTop: boolean): string | null {
    if (batchText !== null && !goingToEnglish(keyboard)) return batchText || (atTop ? EMPTY_INPUT_ROW : "");
    return atTop ? EMPTY_INPUT_ROW : null;
}

// Steam empties the row as the keyboard's input engine connects or changes, as
// it opens and as its layout switches, and as its own engine says so: two or
// three times in 0.2 s, taking its element out. Found by the next look, each
// would be drawn empty for a frame, and flicker. A change of the page shows
// before it is painted, and the row is put back then, drawn at once. The pages
// are watched, not the keyboard: closed, it leaves the page, and opening, it is
// made anew, its row drawn at once too. Only elements coming and going, while a
// game holds its text for the row.
export const pageWatches = new Map<Element, MutationObserver>();  // page body -> its watch

export function watchPages() {
    for (const target of steamDocuments()) {
        const body = (target as Document).body;
        const Observer = (target as Document).defaultView?.MutationObserver;
        if (!body || !Observer || pageWatches.has(body)) continue;
        const observer = new Observer(pageChanged);
        observer.observe(body, { childList: true, subtree: true });
        pageWatches.set(body, observer);
    }
    for (const [body, observer] of pageWatches) {
        if (body.isConnected) continue;
        observer.disconnect();
        pageWatches.delete(body);
    }
}

export function unwatchPages() {
    for (const observer of pageWatches.values()) observer.disconnect();
    pageWatches.clear();
    keyboardManager = null;
    pageSearchedAt = -Infinity;
}

// Steam's keyboard manager, as a keyboard last had it: it outlives the keyboard,
// and says whether one shows.
export let keyboardManager: any = null;
// Until a keyboard has been seen, whether one shows cannot be told, and the pages
// are searched for one at a change at most this often: Steam's menus change them
// many times a second. The looks on the keyboard opening search too.
export const PAGE_SEARCH_MS = 500;
export let pageSearchedAt = -Infinity;

// Most changes come with the keyboard closed, as Steam's menus change: done with
// at the first question, once a keyboard has been seen. Open on a field of Steam's
// own, it is in the page already, and nothing is to be searched for either.
export function pageChanged() {
    if (!keyboardMode.active || !keyboardMode.batch) return;
    let keyboard = openKeyboard();
    if (keyboard === undefined) return;
    if (!keyboard) {
        const showing = keyboardManager?.IsShowingVirtualKeyboard;
        if (showing && "Value" in showing && !showing.Value) return;
        if (!keyboardManager) {
            if (Date.now() - pageSearchedAt < PAGE_SEARCH_MS) return;
            pageSearchedAt = Date.now();
        }
        findKeyboards();  // made anew as it opens
        keyboard = openKeyboard();
    }
    if (keyboard) putRowBack(keyboard);
}

// The keyboard in the page typing into the game: one closed may still be known.
// undefined where one in the page shows, but not for the game.
function openKeyboard() {
    let shownElsewhere = false;
    for (const keyboard of keyboards) {
        keyboardManager = keyboard.props?.VirtualKeyboardManager ?? keyboardManager;
        if (!keyboard.m_keyboardDiv?.isConnected || !keyboardShown(keyboard)) continue;
        if (typingIntoGame(keyboard)) return keyboard;
        shownElsewhere = true;
    }
    return shownElsewhere ? undefined : null;
}

export function putRowBack(keyboard: SteamKeyboard) {
    if (!keyboardMode.active || !keyboardMode.batch || !keyboardShown(keyboard) || !typingIntoGame(keyboard)) return;
    const wanted = rowWanted(keyboard, keyboardAtTop(keyboard));
    if (wanted === null) return;
    const row = findInputRowHook(keyboard);
    if (!row?.hook?.memoizedState || inputRowHas(row, wanted)) return;
    drawNow(() => setInputRow(row, wanted));
}

export function followBatchText() {
    if (keyboardMode.active && keyboardMode.batch) watchPages();
    else unwatchPages();
    const keyboard = keyboardMode.active && keyboardMode.batch ? keyboardTypingIntoGame() : null;
    if (!keyboard) {
        batchTextClosings += 1;
        batchText = null;
        batchTextChanged = true;
        return;
    }
    const row = findInputRowHook(keyboard);
    reportInputRow(Boolean(row));
    widenInputRow(keyboard);
    const atTop = keyboardAtTop(keyboard);
    const wanted = rowWanted(keyboard, atTop);
    if (wanted !== null) setInputRow(row, wanted);
    if (batchTextAsked || !batchTextDue(batchTextChanged, toldOfChanges(), Date.now() - batchTextAskedAt)) return;
    batchTextAsked = true;
    batchTextChanged = false;
    batchTextAskedAt = Date.now();
    const closings = batchTextClosings;
    getBatchText()
        .then((answer) => {
            if (closings !== batchTextClosings) return;
            // Read before a change told since: older than what the next ask gets.
            if (answer.seq === undefined ? batchTextChanged : answer.seq < batchTextSeq) return;
            batchTextSeq = answer.seq ?? batchTextSeq;
            batchTextChanged = false;
            batchText = answer.text;
            const shown = rowWanted(keyboard, atTop);
            if (shown !== null) setInputRow(row, shown);
        })
        .catch(() => { batchTextChanged = true; })
        .finally(() => {
            batchTextAsked = false;
            if (batchTextChanged && toldOfChanges()) followBatchText();  // told meanwhile
        });
}

// The backend tells the text changed: asked for at once, not at the next look.
// Not a change older than the text the row has, or than one told already.
export function batchTextTold(seq?: number) {
    if (seq !== undefined && seq < batchTextSeq) return;
    batchTextSeq = seq ?? batchTextSeq;
    batchTextChanged = true;
    batchText = null;
    followBatchText();
}
