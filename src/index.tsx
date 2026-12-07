// The plugin as Decky loads it: what starts and stops with it, and the account
// reporting that has to happen once.
import { definePlugin } from "@decky/api";
import { BATCH_TEXT_EVENT, KEYBOARD_MODE_EVENT, claimGames, listen, notifyChange, setAccount } from "./backend";
import type { KeyboardMode } from "./backend";
import { batchTextTold, followBatchText, unwatchPages } from "./batch-row";
import { BATCH_TEXT_POLL_MS, KEYBOARD_MODE_POLL_MS, fitPages, followKeyboardMode, hideHangul, keyboardModeTold, keyboardShowing, keyboards, restoreHostToggleKeys, stopOpeningLooks, unlistenPages, unpatchKeyboardClasses, unwatchKeyboards } from "./keyboard";
import { convenienceTimer, loadConvenienceSettings, patchKeyboards, removeKeyboardOpacity } from "./opacity";
import { ACCOUNT_RETRY_MS, App, FIRST_SHORTCUT_APP_ID, XIM_OPTION_SET, isLoggedInSteamId, removePickerStyle } from "./panel";
import { h } from "./shared";
import { followSteamEvents, onKeyboardHidden, onKeyboardShown, readLaunchOptions, resetKeyboardClasses, restoreKeyboards, unwatchKeyboardShown } from "./steam-internals";

let accountReporting = false;
let accountTimer: any = null;  // a timer handle, or null before it starts

// Tell the backend whose games to use. Changing account restarts Steam and this
// plugin with it, so this is needed only until it has worked once. The older shared list goes by launch options,
// which each account keeps for itself: a game with the option is that account's.
async function reportAccount() {
    const account = window.App?.m_CurrentUser?.strSteamID;
    if (!isLoggedInSteamId(account) || accountReporting) return;
    accountReporting = true;
    try {
        const unclaimed = await setAccount(account);
        const options = await Promise.all(unclaimed.map(
            (app) => readLaunchOptions(Number(app), Number(app) >= FIRST_SHORTCUT_APP_ID)));
        const claimed = unclaimed.filter((_, index) => XIM_OPTION_SET.test(options[index]));
        if (claimed.length) await claimGames(claimed);
        clearInterval(accountTimer);
    }
    catch {
        accountReporting = false;  // the timer tries again
    }
}

function restoreKeyboardLook() {
    unwatchKeyboards();
    hideHangul();
    restoreHostToggleKeys();
    unpatchKeyboardClasses();
    for (const keyboard of keyboards) keyboard.forceUpdate?.();
    keyboards.clear();
}

export default definePlugin(() => {
    resetKeyboardClasses();
    loadConvenienceSettings();
    const stopSteamEvents = followSteamEvents();
    // Loaded again, as after Steam restarts: the backend may be waiting for a wake.
    notifyChange().catch(() => {});
    onKeyboardShown(keyboardShowing);
    onKeyboardHidden(fitPages);
    patchKeyboards();
    const timer = setInterval(patchKeyboards, 3000);
    const keyboardTimer = setInterval(followKeyboardMode, KEYBOARD_MODE_POLL_MS);
    const batchTextTimer = setInterval(followBatchText, BATCH_TEXT_POLL_MS);
    const stopListening = [
        listen<[KeyboardMode]>(KEYBOARD_MODE_EVENT, keyboardModeTold),
        listen<[number?]>(BATCH_TEXT_EVENT, (seq) => batchTextTold(seq)),
    ];
    accountTimer = setInterval(reportAccount, ACCOUNT_RETRY_MS);
    reportAccount();
    // As plugin.json has it: Decky's loader names the plugin from there all the same.
    return {
        name: "Hangul IME Bridge",
        // Same element Decky draws when there is no titleView, so the title sits next to
        // the back button without a second Title class (its padding and shadow) inside.
        titleView: h("div", { style: { flex: 0.9 } }, "한글 IME"),
        content: h(App, null),
        icon: h("span", { style: { fontWeight: "bold" } }, "한"),
        onDismount() {
            stopSteamEvents();
            removePickerStyle();
            clearTimeout(convenienceTimer);
            clearInterval(timer);
            clearInterval(keyboardTimer);
            unwatchKeyboardShown();
            stopOpeningLooks();
            clearInterval(batchTextTimer);
            unwatchPages();
            unlistenPages();
            for (const stop of stopListening) stop();
            clearInterval(accountTimer);
            restoreKeyboardLook();
            restoreKeyboards();
            removeKeyboardOpacity();
        },
    };
});

