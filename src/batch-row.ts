// Batched paste: the text held for sending, shown on the Steam keyboard's input row.
import { getBatchText, setBatchRowMissing } from "./backend";
import { EMPTY_INPUT_ROW, keyboardMode, keyboards } from "./keyboard";
import { findInputRowHook, keyboardAtTop, keyboardShown, setInputRow, typingIntoGame, widenInputRow } from "./steam-internals";

export function keyboardTypingIntoGame() {
    for (const keyboard of keyboards) {
        if (keyboardShown(keyboard) && typingIntoGame(keyboard)) return keyboard;
    }
    return null;
}

export let batchRowMissing = false;
export let batchTextAsked = false;

export function reportInputRow(found: boolean) {
    if (found === !batchRowMissing) return;
    batchRowMissing = !found;
    setBatchRowMissing(batchRowMissing).catch(() => {});
}

export function followBatchText() {
    const keyboard = keyboardMode.active && keyboardMode.batch ? keyboardTypingIntoGame() : null;
    if (!keyboard || batchTextAsked) return;
    const hook = findInputRowHook(keyboard);
    reportInputRow(Boolean(hook));
    widenInputRow(keyboard);
    const atTop = keyboardAtTop(keyboard);
    batchTextAsked = true;
    getBatchText()
        .then((text) => setInputRow(hook, text || (atTop ? EMPTY_INPUT_ROW : "")))
        .catch(() => {})
        .finally(() => { batchTextAsked = false; });
}
