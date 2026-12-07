const manifest = {"name":"Hangul IME Bridge"};
const API_VERSION = 2;
const internalAPIConnection = window.__DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit;
if (!internalAPIConnection) {
    throw new Error('[@decky/api]: Failed to connect to the loader as as the loader API was not initialized. This is likely a bug in Decky Loader.');
}
let api;
try {
    api = internalAPIConnection.connect(API_VERSION, manifest.name);
}
catch {
    api = internalAPIConnection.connect(1, manifest.name);
    console.warn(`[@decky/api] Requested API version ${API_VERSION} but the running loader only supports version 1. Some features may not work.`);
}
if (api._version != API_VERSION) {
    console.warn(`[@decky/api] Requested API version ${API_VERSION} but the running loader only supports version ${api._version}. Some features may not work.`);
}
const callable = api.callable;
const addEventListener = api.addEventListener;
const removeEventListener = api.removeEventListener;
const definePlugin = (fn) => {
    return (...args) => {
        return fn(...args);
    };
};

// The plugin's backend, main.py, through Decky's loader (@decky/api, which finds the
// plugin by its name in plugin.json): each call it answers.
const getState = callable("get_state");
const setGameInput = callable("set_game_input");
const setGameEnabled = callable("set_game_enabled");
const setToggleKey = callable("set_toggle_key");
const setWakeWait = callable("set_wake_wait_ms");
const setGameSetting = callable("set_game_setting");
const removeGame = callable("remove_game");
const noteLaunchOptionAdded = callable("note_launch_option_added");
const setKeepKeyboard = callable("set_keep_keyboard_on_enter");
const setOpacity = callable("set_keyboard_opacity");
const setOpacityOffOnDesktop = callable("set_opacity_off_on_desktop");
const setPaused = callable("set_paused");
const setBackspaceHold = callable("set_backspace_hold_ms");
const setSendMethod = callable("set_send_method");
const setPasteMode = callable("set_paste_mode");
const setPasteGap = callable("set_paste_gap_ms");
const setHangulMode = callable("set_hangul_mode");
const getKeyboardMode = callable("get_keyboard_mode");
const setKeyboardHangul = callable("set_keyboard_hangul");
const noteHostToggle = callable("note_host_toggle");
const notifyChange = callable("notify_change");
const setAccount = callable("set_account");
const claimGames = callable("claim_games");
const getBatchText = callable("get_batch_text");
const setBatchRowMissing = callable("set_batch_row_missing");
// Events the backend sends as what they tell of changes (main.py has the same names):
// the keyboard mode, as getKeyboardMode answers, and that the input row's text
// changed, with only its number, the text then asked for with getBatchText.
const KEYBOARD_MODE_EVENT = "keyboard_mode";
const BATCH_TEXT_EVENT = "batch_text_changed";
// Decky's API 1 has no events: there, everything is asked for on timers. Where it
// has them, the backend still may not send them (keyboardMode.events), and what is
// counted on is both (toldOfChanges in keyboard.ts). Read as it is asked, not once.
const eventsHeard = () => typeof addEventListener === "function";
// Listen to one of them, until the function it returns is called.
function listen(event, handle) {
    if (!eventsHeard())
        return () => { };
    const listener = addEventListener(event, handle);
    return () => removeEventListener(event, listener);
}

// What the panel, the keyboard and Steam's internals share, kept apart from all of
// them so that it imports none: createElement, an app type, and two values more
// than one of them reads and sets.

// createElement, unchecked: Decky's components are typed more narrowly than Steam takes them.
const h = SP_REACT.createElement;
const SHORTCUT_APP_TYPE = 1073741824;
// Whether Steam's keyboard stays open on Enter, as set in the panel.
let keepKeyboardOnEnter = true;
function setKeepKeyboardOnEnter(enabled) {
    keepKeyboardOnEnter = enabled;
}
// The panel as last seen. The Quick Access menu builds the panel anew each time it
// opens, and Steam puts focus back where it was by place: drawn first without the
// game's rows, the panel would grow under it, and focus would land further down.
let lastPanelState = null;
function setLastPanelState(state) {
    lastPanelState = state;
}
// The panel's state as the plugin loads, read before the panel is first drawn.
function keepPanelState(state) {
    lastPanelState = lastPanelState ?? state;
}

// Functions that only compute, kept apart so tests can load them without Steam.
const XIM_OPTION = "XMODIFIERS=@im=hangulbridge";
const LOCALE_OPTION = "HOST_LC_ALL=ko_KR.UTF-8";
const ANY_LOCALE_OPTION = /(^|\s)HOST_LC_ALL=\S*(?=\s|$)/g;
function withLocaleOption(options, enabled) {
    // A language set by hand is replaced, as two would clash.
    const others = options.replace(ANY_LOCALE_OPTION, "").trim();
    if (!enabled)
        return others === "%command%" ? "" : others;
    if (others.includes("%command%"))
        return `${LOCALE_OPTION} ${others}`;
    return others ? `${LOCALE_OPTION} %command% ${others}` : `${LOCALE_OPTION} %command%`;
}
function addOption(options) {
    if (options.includes("XMODIFIERS="))
        return options;
    if (options.includes("%command%"))
        return `${XIM_OPTION} ${options}`;
    return options ? `${XIM_OPTION} %command% ${options}` : `${XIM_OPTION} %command%`;
}
function removeOption(options) {
    const cleaned = options.replace(/(^|\s)XMODIFIERS=@im=hangulbridge(?=\s|$)/, "").trim();
    return cleaned === "%command%" ? "" : cleaned;
}
const KEYBOARD_CLASS_RETRY_MS = [3000, 30000, 300000];
// When the search may run again, after this many misses in a row: never, after the
// last of them.
function nextClassSearchAt(misses, now) {
    const wait = KEYBOARD_CLASS_RETRY_MS[misses - 1];
    return wait === undefined ? Infinity : now + wait;
}
const KEYBOARD_MODE_IDLE_MS = 5000;
// Where the backend tells of each change (see events in backend.ts), it is asked
// only this often all the same, for a change it could not tell of.
const TOLD_SAFETY_MS = 2000;
// And then, with no keyboard open and no game using the bridge, only this often:
// what may change then, a game coming into focus or a stream starting, comes as an
// event after the backend's sync. An event that failed goes again only at its next
// sync, which, idle, may not come until something wakes it: missed, the mode would
// stay idle and be asked for no more often than this.
const KEYBOARD_MODE_TOLD_IDLE_MS = 30000;
// Steam's toggle states: the low bits say on for one key or locked, bit 4 held.
const toggleOn = (state) => (state & 7) !== 0;
const afterOneKey = (state) => ((state & 3) === 1 ? 0 : state & 3) | (state & 4);
// T: a state update of Steam's keyboard, as setState takes it.
function withoutCapsLock(update) {
    if (!update?.toggleStates?.CapsLock)
        return update;
    return { ...update, toggleStates: { ...update.toggleStates, CapsLock: 0 } };
}
function isInputRowState(value) {
    return value && typeof value === "object" && "strText" in value && "nCursorPos" in value
        && "bVisible" in value && !("vecCandidates" in value);
}
// Whether this look asks for the mode: always while it may be needed, otherwise once
// in a while. A keyboard opening is open, so it is asked for at once. Told of each
// change, the backend is asked only for what it missed.
function keyboardModeDue(shown, active, sinceAskedMs, told = false) {
    if (shown || active)
        return !told || sinceAskedMs >= TOLD_SAFETY_MS;
    return sinceAskedMs >= (told ? KEYBOARD_MODE_TOLD_IDLE_MS : KEYBOARD_MODE_IDLE_MS);
}
// Whether this look asks for the input row's text: each look where the backend does
// not tell of a change; where it does, as it tells, and once in a while all the same.
function batchTextDue(changed, told, sinceAskedMs) {
    return changed || !told || sinceAskedMs >= TOLD_SAFETY_MS;
}
// What was held for keyboards that still type into the game, in the order it was held.
function stillTyping(held, typing) {
    return held.filter((item) => typing(item.keyboard));
}
// A game runs as Wine programs the backend finds by their Steam app id (state.processes
// lists only those). With none, it is not a Proton game, as a Linux one or a Flatpak
// app, whose input never reaches the input server; told as it is turned on, and in
// the panel once it has run long enough to have started them.
const NO_WINE_WAIT_MS = 10_000;
function hasWineProgram(processes, appId) {
    return processes.some((process) => String(process.app_id) === String(appId));
}
function runsWithoutWine(processes, appId, startedAt, now) {
    return now - startedAt >= NO_WINE_WAIT_MS && !hasWineProgram(processes, appId);
}
// The games to add without running them, from the library's apps: Steam games and
// non-Steam shortcuts, each once, none registered already, the last played or
// installed first. Which of them run with Proton is read for each (isProtonTool).
const GAME_APP_TYPE = 1;
function gameChoices(apps, shortcutType, registered) {
    const seen = new Map();
    for (const app of apps) {
        const appid = Number(app?.appid);
        if (!Number.isInteger(appid) || appid <= 0 || seen.has(appid) || registered.has(String(appid)))
            continue;
        if (app.app_type !== GAME_APP_TYPE && app.app_type !== shortcutType)
            continue;
        seen.set(appid, app);
    }
    return [...seen.values()]
        .sort((a, b) => (b.rt_last_time_played_or_installed ?? 0) - (a.rt_last_time_played_or_installed ?? 0)
        || (a.display_name ?? "").localeCompare(b.display_name ?? ""))
        .map((app) => ({ appid: Number(app.appid), name: app.display_name?.trim() || `앱 ID ${app.appid}`, appType: app.app_type }));
}
// Whether the compatibility tool Steam runs a game with is a Proton (proton_11,
// proton_experimental, Proton-GE Latest, GE-Proton11-14): none for a Linux game, a
// Flatpak app or another program, steamlinuxruntime for a Linux game.
function isProtonTool(name) {
    return /proton/i.test(name ?? "");
}
// When a game's pasted text is sent (main.py PASTE_MODES). Holding until Enter wins,
// as in the backend; a game saved before there was a choice holds until Enter.
function pasteMode(game) {
    if (game?.paste_batch ?? true)
        return "batch";
    return game?.paste_word ? "word" : "char";
}
// Whether the keyboard, laid over the foot of a Steam page, would hide the element
// with focus, a text field or what holds a web page: its foot lower than the
// keyboard's top, in the window's pixels.
function fieldUnderKeyboard(fieldBottom, keyboardTop) {
    return fieldBottom > keyboardTop;
}

// Where the plugin reaches into Steam and Decky beyond their public API, and what
// happens when a Steam update breaks each: the place to look first after one.
// Every one of them fails towards Steam's own behaviour, never a broken keyboard.
// The functions named are in this module, unless another module is named: those
// hold more of the plugin's own behaviour than the access to Steam.
// This module imports only backend.ts, pure.ts and shared.ts, never those that hold
// the plugin's own behaviour: what it tells of goes to them through a handler they
// set (onKeyboardShown). tests/js/imports.test.mjs keeps it so, and the modules free
// of cycles.
//
// Decky
// - Not one of them: the backend's calls go through @decky/api (backend.ts), Decky's
//   public API, which connects with API 2, else 1; with neither the plugin does not load.
//   API 1 has no events (listen): the keyboard mode and the input row's text are
//   then asked for on timers.
// - @decky/ui's findModule (findKeyboardClasses): the keyboard's hashed style classes.
//   None found: no opacity style, and the search backs off (nextClassSearchAt). Newer
//   Steam names them nowhere: then learned from an open keyboard, the element under
//   navID "virtual keyboard" (learnFromKeyboard, called by findKeyboards in
//   keyboard.ts), and the first opening shows Steam's own opacity for a moment.
//   The holder of the frame and its dark backdrop over Steam's pages is learned so
//   too (learnKeyboardBackdrop), only where it holds nothing else: not found, the
//   backdrop shows through the keyboard.
// - @decky/ui's findSP (guardOpenEcho, panel.ts): none, and a picker's echoed A press is not dropped.
// - @decky/ui's Router.MainRunningApp (LocaleOptionSection and the game toggle,
//   panel.ts): no app, and
//   the panel shows no game to set.
//
// SteamClient
// - Apps.RegisterForAppDetails, Set(Shortcut|App)LaunchOptions (readLaunchOptions,
//   applyLaunchOptions, applyLocaleOption): no answer in 5 s, and the panel says the options could
//   not be read.
// - Apps.RegisterForAppDetails' strCompatToolName, for the apps in the global
//   collectionStore's localGamesCollection and deckDesktopApps (protonGames, the
//   panel's game picker): the store gone, the picker lists no game; an app with no
//   answer in 3 s is left out.
// - GameSessions / Streaming Register... (followSteamEvents): missing ones are
//   skipped, and the backend's own looks find the game or stream later. A game's
//   start (unAppID, bRunning) times the panel's warning of no Wine program
//   (gameStartedAt): not told, it is timed from the plugin's load.
// - Input.ControllerKeyboardSetKeyState (sendHostToggle, the host's Right Alt
//   in Remote Play): failing, the layout still switches here, the host does not.
//
// Steam's windows and keyboard manager
// - SteamUIStore.WindowStore.SteamUIWindows (steamDocuments; patchKeyboards in
//   opacity.ts):
//   missing, only this document is looked in, and the desktop keyboard's own
//   window gets no opacity or Enter setting.
// - VirtualKeyboardManager.m_bDismissOnEnter (keepKeyboardOpen): renamed, the
//   keyboard closes on Enter as Steam's does.
// - VirtualKeyboardManager.IsShowingVirtualKeyboard (keyboardShown,
//   watchKeyboardShown, which tells keyboardShowing in keyboard.ts through
//   onKeyboardShown): without Value, whether it shows is read from its element;
//   without Subscribe, an opening is found by the next 500 ms look, and a closing
//   gives the page back its overlaid keyboard (fitPagesToKeyboards in opacity.ts)
//   at that look too.
// - The holder's layout over Steam's pages (measureFieldBelowKeyboard): the frame
//   no longer the holder's child, nothing is measured, and the keyboard lies over
//   the page's foot as before, a low field hidden behind it.
// - VirtualKeyboardManager.m_ActiveElementProps, m_fnVROnTextEnteredOverride
//   (typingIntoGame): what tells the game apart from Steam's own text fields. If
//   they change, either the keyboard stays Steam's own in games, or this plugin's
//   handling reaches Steam's fields: check this first.
// - VirtualKeyboardManager.HandleVirtualKeyDown (sendLetter), KeyboardLocation
//   (keyboardAtTop: "center-bottom" or "center-top"; without it, measured from the
//   element).
//
// The keyboard component, found through React's fiber
// - __reactFiber$ up from a [data-key] element to the component with
//   TypeKeyInternal (reactInstanceWithMethod; findKeyboards in
//   keyboard.ts): not found, nothing
//   is patched and the keyboard is Steam's own.
// - Its prototype's TypeKeyInternal, BIsKeyEnabled, LongPressTimerExpired and
//   setState are wrapped (patchKeyboardClass, keyboard.ts) and put back on
//   dismount (unpatchKeyboardClasses). Missing optional ones are left unwrapped: the globe
//   key then hides with one layout, and long presses show extended characters.
// - Its state: standardLayout.name, layoutState, toggleStates (layoutName,
//   hangulShowing, typeLetter, followLayout, all in keyboard.ts). No fallback of its own: renamed,
//   the layout is not followed and Hangul is not seen as showing. Look here when
//   the keyboard opens on the wrong layout.
// - The input row's hook, found by its state's shape (findInputRowHook;
//   isInputRowState in pure.ts): not found, the backend is told (setBatchRowMissing), and
//   the Steam keyboard's text is pasted as it is typed rather than held.
// - SP_REACTDOM.flushSync (drawNow, as the input row is put back in batch-row.ts):
//   without it, the row put back shows a frame later, and flickers.
// - The panel's navigation node, TakeFocus (takeSteamFocus): else a browser focus.

// Steam closes its keyboard on Enter through this flag on each window's keyboard
// manager, and sets the flag for single-line text. While the setting is on, the flag
// reads as false everywhere, so the keyboard stays open for the next line.
const keptOpen = new Set();
function keepKeyboardOpen(manager) {
    if (!manager || keptOpen.has(manager))
        return;
    let stored = Boolean(manager.m_bDismissOnEnter);
    Object.defineProperty(manager, "m_bDismissOnEnter", {
        configurable: true,
        get() {
            return keepKeyboardOnEnter ? false : stored;
        },
        set(value) {
            stored = value;
        },
    });
    keptOpen.add(manager);
}
function restoreKeyboards() {
    for (const manager of keptOpen) {
        setKeepKeyboardOnEnter(false);
        const stored = manager.m_bDismissOnEnter;
        delete manager.m_bDismissOnEnter;
        manager.m_bDismissOnEnter = stored;
    }
    keptOpen.clear();
}
// The keyboard's style classes are hashed and change with Steam updates, so they
// are looked up rather than written down. findModule stops at the first match, and
// several modules define the class, so the search never reports one.
// The search goes through every module, so one that finds nothing, as after a
// Steam update renames the class, is not run again every few seconds: each miss
// waits longer before the next, and after the last one the search waits for the
// plugin to load again, which it does as Steam's interface does.
let keyboardClasses = null;
let keyboardClassMisses = 0;
let keyboardClassRetryAt = 0;
function resetKeyboardClasses() {
    keyboardClasses = null;
    keyboardClassMisses = 0;
    keyboardClassRetryAt = 0;
    keyboardClassesLearned = false;
    keyboardBackdropHolders = [];
}
function findKeyboardClasses() {
    if (keyboardClasses?.length)
        return keyboardClasses;
    if (keyboardClasses && Date.now() < keyboardClassRetryAt)
        return keyboardClasses;
    const found = new Set();
    try {
        DFL.findModule((module) => {
            if (module && typeof module === "object") {
                if (typeof module.VirtualKeyboardContainer === "string")
                    found.add(module.VirtualKeyboardContainer);
                if (typeof module.ModalVirtualKeyboardContainer === "string")
                    found.add(module.ModalVirtualKeyboardContainer);
            }
            return false;
        });
    }
    catch {
        /* no classes found, so no style is applied */
    }
    keyboardClasses = [...found];
    if (keyboardClasses.length === 0) {
        keyboardClassMisses += 1;
        keyboardClassRetryAt = nextClassSearchAt(keyboardClassMisses, Date.now());
    }
    return keyboardClasses;
}
// Newer Steam builds its interface from ES modules, where each style class is a
// variable of its own with no name to search for, so findModule finds none. An
// open keyboard shows them instead: its frame is the element made under the node
// with navID "virtual keyboard", and holds the keyboard's class beside its theme's,
// which the layout inside (m_keyboardDiv) holds too. Learned only where the search
// found none, and added to: the desktop's keyboard has a class of its own.
// Over Steam's own pages the frame sits in a holder beside a dark, blurred backdrop
// (the one with a backdrop-filter): the opacity style hides it, as it would show
// through the keyboard. Its holder is learned from an open keyboard in every Steam,
// by its first class, the one it always has. Only a holder of the frame and
// backdrops alone: over a game the frame can sit straight in the window's root,
// beside the blurred layers of menus and dialogs and the page itself, all of which
// the style would hide.
const KEYBOARD_NAV_ID = "virtual keyboard";
let keyboardClassesLearned = false;
let keyboardBackdropHolders = [];
const keyboardDivsLookedAt = new WeakSet();
// Whether anything new was learned from this keyboard; each one looked at once.
function learnFromKeyboard(keyboard) {
    const inner = keyboard?.m_keyboardDiv;
    if (!inner || keyboardDivsLookedAt.has(inner))
        return false;
    keyboardDivsLookedAt.add(inner);
    const frame = keyboardFrame(inner);
    if (!frame)
        return false;
    const classes = learnKeyboardClasses(frame, inner);
    const backdrop = learnKeyboardBackdrop(frame);
    return classes || backdrop;
}
function keyboardFrame(inner) {
    for (let element = inner.parentElement; element; element = element.parentElement) {
        if (madeUnderNavId(element, KEYBOARD_NAV_ID))
            return element;
    }
    return null;
}
function learnKeyboardClasses(frame, inner) {
    if (findKeyboardClasses().length > 0 && !keyboardClassesLearned)
        return false;
    const innerClasses = new Set(Array.from(inner.classList ?? []));
    const known = keyboardClasses ?? [];
    const learned = Array.from(frame.classList).filter((name) => !innerClasses.has(name) && !known.includes(name));
    if (learned.length === 0)
        return false;
    keyboardClasses = [...known, ...learned];
    keyboardClassesLearned = true;
    return true;
}
function learnKeyboardBackdrop(frame) {
    const holder = frame.parentElement;
    const view = frame.ownerDocument?.defaultView;
    const name = holder?.classList?.[0];
    if (!holder || !view || !name || keyboardBackdropHolders.includes(name))
        return false;
    const blurred = (element) => !["", "none"].includes(view.getComputedStyle(element).backdropFilter ?? "");
    const others = Array.from(holder.children).filter((element) => element !== frame);
    if (others.length === 0 || !others.every(blurred))
        return false;
    keyboardBackdropHolders = [...keyboardBackdropHolders, name];
    return true;
}
function measureFieldBelowKeyboard(keyboard) {
    const inner = keyboard?.m_keyboardDiv;
    const frame = inner?.isConnected ? keyboardFrame(inner) : null;
    const holder = frame?.parentElement;
    const page = frame?.ownerDocument;
    if (!frame || !holder || !page || !keyboardBackdropHolders.includes(holder.classList?.[0]))
        return null;
    const field = page.activeElement;
    if (!field)
        return null;
    const height = frame.offsetHeight;
    if (!height)
        return null;
    return {
        page,
        field,
        textField: Boolean(field.isContentEditable || ["INPUT", "TEXTAREA"].includes(field.tagName)),
        fieldBottom: field.getBoundingClientRect().bottom,
        keyboardTop: holder.getBoundingClientRect().bottom - height,
    };
}
// Whether a component between this element and the element above it has the navID.
function madeUnderNavId(element, navId) {
    const fiberKey = Object.keys(element).find((key) => key.startsWith("__reactFiber$"));
    const own = fiberKey ? element[fiberKey] : null;
    for (let fiber = own; fiber; fiber = fiber.return) {
        if (fiber !== own && typeof fiber.type === "string")
            return false;
        if (fiber.memoizedProps?.navID === navId)
            return true;
    }
    return false;
}
function steamDocuments() {
    const documents = new Set([document]);
    window.SteamUIStore?.WindowStore?.SteamUIWindows?.forEach((steamWindow) => {
        const windowDocument = steamWindow.BrowserWindow?.document;
        if (windowDocument)
            documents.add(windowDocument);
    });
    return documents;
}
function reactInstanceWithMethod(element, method) {
    const fiberKey = Object.keys(element).find((key) => key.startsWith("__reactFiber$"));
    for (let fiber = fiberKey ? element[fiberKey] : null; fiber; fiber = fiber.return) {
        if (typeof fiber.stateNode?.[method] === "function")
            return fiber.stateNode;
    }
    return null;
}
// Whether the keyboard types into the game. Typing into the game, Steam still sets
// a keyboard target, but one with no settings, and no text field has focus; a text
// field of Steam's own, as in the overlay's chat or browser, brings settings of its
// own, or has focus.
function typingIntoGame(keyboard) {
    const manager = keyboard.props?.VirtualKeyboardManager;
    if (!manager || manager.m_fnVROnTextEnteredOverride)
        return false;
    const props = manager.m_ActiveElementProps;
    if (props && Object.keys(props).length > 0)
        return false;
    for (const target of steamDocuments()) {
        const focused = target.hasFocus?.() ? target.activeElement : null;
        if (focused && (focused.isContentEditable || ["INPUT", "TEXTAREA"].includes(focused.tagName)))
            return false;
    }
    return true;
}
// Whether the keyboard is open. Switching its layout while closed would open it.
function keyboardShown(keyboard) {
    const showing = keyboard.props?.VirtualKeyboardManager?.IsShowingVirtualKeyboard;
    if (showing && "Value" in showing)
        return Boolean(showing.Value);
    const root = keyboard.m_keyboardDiv;
    return Boolean(root?.isConnected && root.getClientRects().length > 0);
}
function sendLetter(keyboard, letter, shift) {
    keyboard.props.VirtualKeyboardManager.HandleVirtualKeyDown(shift ? letter.toUpperCase() : letter, shift);
}
// Remote Play: the host PC composes Hangul in its own IME, which Right Alt switches
// (Steam has no Hangul key to send). Its state cannot be read from here. While
// keys are typed fast the switch can be lost on the way: the stream carries this
// keyboard's keys apart from Right Alt, and one landing on the other makes it a
// modifier (measured; no wait here could keep them apart). The key watch sees this
// Right Alt come back as if from a physical keyboard, so it is told first.
const HOST_TOGGLE_KEY = 104; // Right Alt, in Steam's keyboard key list
const HOST_TOGGLE_HOLD_MS = 50;
// One after another: pressed again quickly, the next would otherwise go down
// before the last is let go, as the backend's answer and a busy Steam move them
// apart, and two presses would come as one held key (measured with the globe key).
// The backend is waited for a little only, so one call never holds the rest back.
const HOST_TOGGLE_NOTE_WAIT_MS = 200;
let hostToggles = Promise.resolve();
function sendHostToggle() {
    hostToggles = hostToggles.then(pressHostToggle);
    return hostToggles;
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function pressHostToggle() {
    try {
        await Promise.race([noteHostToggle(), wait(HOST_TOGGLE_NOTE_WAIT_MS)]);
    }
    catch {
        /* sent all the same */
    }
    try {
        SteamClient.Input.ControllerKeyboardSetKeyState(HOST_TOGGLE_KEY, true);
    }
    catch {
        return; // Steam changed: the layout switches all the same
    }
    await wait(HOST_TOGGLE_HOLD_MS);
    try {
        SteamClient.Input.ControllerKeyboardSetKeyState(HOST_TOGGLE_KEY, false);
    }
    catch {
        /* as above */
    }
}
const keyboardShowWatches = new Map(); // keyboard manager -> its subscription, or null
// Steam tells as its keyboard opens, sooner than the next look finds it. Without
// that, as in a Steam that no longer tells it, the looks alone find it.
// What to do as a keyboard opens, and closes: told by the modules that keep the
// keyboard, as this one imports none of the plugin's own behaviour.
let keyboardShownHandler = () => { };
let keyboardHiddenHandler = () => { };
function onKeyboardShown(handler) {
    keyboardShownHandler = handler;
}
function onKeyboardHidden(handler) {
    keyboardHiddenHandler = handler;
}
function watchKeyboardShown(manager) {
    if (!manager || keyboardShowWatches.has(manager))
        return;
    let subscription = null;
    try {
        subscription = manager.IsShowingVirtualKeyboard?.Subscribe?.((shown) => {
            if (shown)
                keyboardShownHandler();
            else
                keyboardHiddenHandler();
        }) ?? null;
    }
    catch {
        /* the looks find it */
    }
    keyboardShowWatches.set(manager, subscription);
}
function unwatchKeyboardShown() {
    for (const subscription of keyboardShowWatches.values()) {
        try {
            subscription?.Unsubscribe?.();
        }
        catch {
            /* gone already */
        }
    }
    keyboardShowWatches.clear();
}
// The row the Japanese keyboard shows what it composes in. It draws a state of its
// own, which is where the text goes. The tree is walked from the keyboard's own
// fiber, which may be the copy React drew before: the same hook in the other copy
// comes with it.
function findInputRowHook(keyboard) {
    const stack = [keyboard._reactInternals?.child];
    while (stack.length) {
        const fiber = stack.pop();
        if (!fiber)
            continue;
        stack.push(fiber.sibling, fiber.child);
        let hook = fiber.memoizedState;
        if (!hook || typeof hook !== "object" || !("queue" in hook))
            continue;
        let other = fiber.alternate?.memoizedState ?? null;
        for (; hook; hook = hook.next, other = other?.next ?? null) {
            if (isInputRowState(hook.memoizedState) && hook.queue?.dispatch) {
                return { hook, alternate: isInputRowState(other?.memoizedState) ? other : null };
            }
        }
    }
    return null;
}
// Against what the row has now, as changing layout empties it. Set again unless
// both copies have it: the copy drawn before may still show the text set last
// while the one on the screen was emptied, and judged by it alone the row would
// stay empty until Steam draws it anew (seen for 1.5 s). The dispatch is the
// same for both. Once drawn twice, both have it.
function setInputRow(row, text) {
    if (!row?.hook?.memoizedState || inputRowHas(row, text))
        return;
    row.hook.queue.dispatch({ strText: text, nCursorPos: text.length, bVisible: text !== "" });
}
function inputRowHas(row, text) {
    const has = (hook) => !hook || (hook.memoizedState?.strText === text && hook.memoizedState?.bVisible === (text !== ""));
    return has(row.hook) && has(row.alternate);
}
// Has React draw what change makes at once, before the page is painted, rather
// than at its next turn.
function drawNow(change) {
    const flushSync = window.SP_REACTDOM?.flushSync;
    if (typeof flushSync !== "function") {
        change();
        return;
    }
    try {
        flushSync(change);
    }
    catch {
        change(); // not while React draws: at its next turn, as without it
    }
}
// Steam keeps the row's text to a third of the width, cut off at the start so that
// the end shows. The cut stays, at the full width.
function widenInputRow(keyboard) {
    const text = keyboard.m_keyboardDiv?.querySelector(".Row_IME")?.firstElementChild;
    if (text && text.style.maxWidth !== "100%")
        text.style.maxWidth = "100%";
}
// At the top of the screen the keyboard grows downwards as the row comes, and the
// keys move under the finger: there the row stays, empty while nothing is held.
// Asked at each look: Steam's setting says where it is, one of its locations
// ("center-bottom", "center-top"), read as cheaply as it changes. Measuring the
// element instead could force a layout each time, as after a letter (measured up
// to 3.6 ms), so only without the setting.
function keyboardAtTop(keyboard) {
    const location = keyboard.props?.VirtualKeyboardManager?.KeyboardLocation;
    if (typeof location === "string")
        return location.includes("top");
    const root = keyboard.m_keyboardDiv;
    const view = root?.ownerDocument?.defaultView;
    if (!root || !view)
        return false;
    const box = root.getBoundingClientRect();
    return box.height > 0 && box.top + box.height / 2 < view.innerHeight / 2;
}
function readLaunchOptions(appId, isShortcut) {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            registration?.unregister();
            reject(new Error("실행 옵션을 읽지 못했어요"));
        }, 5000);
        const registration = SteamClient.Apps.RegisterForAppDetails(appId, (details) => {
            clearTimeout(timeout);
            setTimeout(() => registration?.unregister(), 0);
            resolve((isShortcut ? details.strShortcutLaunchOptions : details.strLaunchOptions) || "");
        });
    });
}
// Returns whether the options changed: false where they had it, or did not, already.
async function applyLaunchOptions(app, enabled) {
    const isShortcut = app.app_type === SHORTCUT_APP_TYPE;
    const current = await readLaunchOptions(app.appid, isShortcut);
    const next = enabled ? addOption(current) : removeOption(current);
    if (next === current)
        return false;
    if (isShortcut)
        SteamClient.Apps.SetShortcutLaunchOptions(app.appid, next);
    else
        SteamClient.Apps.SetAppLaunchOptions(app.appid, next);
    return true;
}
async function applyLocaleOption(app, enabled) {
    const isShortcut = app.app_type === SHORTCUT_APP_TYPE;
    const current = await readLaunchOptions(app.appid, isShortcut);
    const next = withLocaleOption(current, enabled);
    if (next === current)
        return;
    if (isShortcut)
        SteamClient.Apps.SetShortcutLaunchOptions(app.appid, next);
    else
        SteamClient.Apps.SetAppLaunchOptions(app.appid, next);
}
// Give focus to what is in an element the way the controller would, through the
// navigation node Steam keeps for it: a browser focus moves the highlight, but not
// where the next press of up or down starts from.
function takeSteamFocus(element) {
    const target = element?.querySelector?.("button, [tabindex]") ?? element;
    if (!target)
        return;
    const fiberKey = Object.keys(target).find((key) => key.startsWith("__reactFiber$"));
    for (let fiber = fiberKey ? target[fiberKey] : null, level = 0; fiber && level < 30; fiber = fiber.return, level++) {
        for (let hook = fiber.memoizedState; hook && typeof hook === "object"; hook = hook.next) {
            const node = hook.memoizedState?.current;
            if (node && typeof node.TakeFocus === "function") {
                node.TakeFocus();
                return;
            }
        }
    }
    target.focus?.();
}
// Steam tells when a game or a Remote Play stream starts or ends: the backend looks
// at once, rather than at its next idle look.
// When each game started, as Steam told, and when the plugin loaded, for a game that
// was running already.
const gameStartedAt = new Map();
const loadedAt = Date.now();
function noteAppLifetime(notification) {
    const appId = notification?.unAppID;
    if (appId == null)
        return;
    if (notification.bRunning)
        gameStartedAt.set(String(appId), Date.now());
    else
        gameStartedAt.delete(String(appId));
}
function followSteamEvents() {
    const wake = () => notifyChange().catch(() => { });
    const registrations = [];
    const register = (source, name, handler = wake) => {
        try {
            const registration = source?.[name]?.(handler);
            if (registration?.unregister)
                registrations.push(registration);
        }
        catch {
            /* not in this Steam: the backend's own looks still find it */
        }
    };
    register(SteamClient.GameSessions, "RegisterForAppLifetimeNotifications", (notification) => {
        noteAppLifetime(notification);
        wake();
    });
    register(SteamClient.Streaming, "RegisterForStreamingClientStarted");
    register(SteamClient.Streaming, "RegisterForStreamingClientFinished");
    return () => {
        for (const registration of registrations) {
            try {
                registration.unregister();
            }
            catch {
                /* gone already */
            }
        }
    };
}
// The installed Steam games and the non-Steam shortcuts.
function libraryApps() {
    const store = window.collectionStore;
    return [...(store?.localGamesCollection?.allApps ?? []), ...(store?.deckDesktopApps?.allApps ?? [])];
}
// The compatibility tool Steam runs an app with, "" for none, or null with no
// answer in time.
const COMPAT_TOOL_WAIT_MS = 3000;
function readCompatTool(appId) {
    return new Promise((resolve) => {
        let registration = null;
        const timeout = setTimeout(() => {
            registration?.unregister?.();
            resolve(null);
        }, COMPAT_TOOL_WAIT_MS);
        try {
            registration = SteamClient.Apps.RegisterForAppDetails(appId, (details) => {
                clearTimeout(timeout);
                setTimeout(() => registration?.unregister?.(), 0);
                resolve(details?.strCompatToolName ?? "");
            });
        }
        catch {
            clearTimeout(timeout);
            resolve(null);
        }
    });
}
// The library's games that run with Proton and are not registered, to add.
async function protonGames(registered) {
    const choices = gameChoices(libraryApps(), SHORTCUT_APP_TYPE, registered);
    const tools = await Promise.all(choices.map((choice) => readCompatTool(choice.appid)));
    return choices.filter((_choice, index) => isProtonTool(tools[index]));
}

// The convenience settings that reach Steam's own keyboard in every window: staying
// open on Enter, and its opacity.
const KEYBOARD_OPACITY_MIN = 30;
const KEYBOARD_OPACITY_MAX = 100;
const KEYBOARD_OPACITY_STEP = 5;
let keyboardOpacity = KEYBOARD_OPACITY_MAX;
function setKeyboardOpacity(percent) {
    keyboardOpacity = percent;
}
const CONVENIENCE_RETRY_MS = 3000;
// On the desktop, where that is asked for, the keyboard keeps its own opacity.
let opacityOffHere = false;
const OPACITY_STYLE_ID = "hangul-ime-keyboard-opacity";
// On the root of a window whose focused element, a text field or what holds a web
// page, the overlaid keyboard would hide.
const PAGE_ABOVE_KEYBOARD_ATTRIBUTE = "data-hangul-ime-page-above-keyboard";
// A stylesheet link rather than a style element: Steam copies the links of its
// own document into each window it makes, so the desktop's keyboard window, made
// anew at each opening, has the style from the start rather than at the next
// patchKeyboards.
function opacityStyleHref(css) {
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
function opacityCss(classes, holders, percent) {
    const keyboard = `${classes.map((name) => `.${name}`).join(",")}{opacity:${percent / 100} !important;}`;
    if (holders.length === 0)
        return keyboard;
    const others = classes.map((name) => `:not(.${name})`).join("");
    const withKeyboard = `:has(${classes.map((name) => `>.${name}`).join(",")})`;
    const page = `:root:not([${PAGE_ABOVE_KEYBOARD_ATTRIBUTE}]) `;
    const holder = (name) => `${page}.${name}${withKeyboard}`;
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
function fitPagesToKeyboards(shown) {
    const pages = new Set(shown.map((keyboard) => keyboard.m_keyboardDiv?.ownerDocument));
    for (const page of steamDocuments()) {
        if (!pages.has(page))
            page.documentElement?.removeAttribute(PAGE_ABOVE_KEYBOARD_ATTRIBUTE);
    }
    for (const keyboard of shown)
        fitPageToKeyboard(keyboard);
}
function fitPageToKeyboard(keyboard) {
    const root = keyboard.m_keyboardDiv?.ownerDocument?.documentElement;
    if (!root || root.hasAttribute(PAGE_ABOVE_KEYBOARD_ATTRIBUTE))
        return;
    if (!root.ownerDocument.getElementById(OPACITY_STYLE_ID))
        return;
    const found = measureFieldBelowKeyboard(keyboard);
    if (!found || !fieldUnderKeyboard(found.fieldBottom, found.keyboardTop))
        return;
    root.setAttribute(PAGE_ABOVE_KEYBOARD_ATTRIBUTE, "");
    if (!found.textField)
        return;
    const field = found.field;
    found.page.defaultView?.requestAnimationFrame?.(() => field.scrollIntoView?.({ block: "nearest" }));
}
function applyKeyboardOpacity() {
    const classes = findKeyboardClasses();
    const css = opacityOffHere || keyboardOpacity >= KEYBOARD_OPACITY_MAX || classes.length === 0
        ? ""
        : opacityCss(classes, keyboardBackdropHolders, keyboardOpacity);
    for (const target of steamDocuments()) {
        let link = target.getElementById(OPACITY_STYLE_ID);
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
        if (link.getAttribute("href") !== href)
            link.setAttribute("href", href);
    }
}
function removeKeyboardOpacity() {
    for (const target of steamDocuments()) {
        target.getElementById(OPACITY_STYLE_ID)?.remove();
        target.documentElement?.removeAttribute(PAGE_ABOVE_KEYBOARD_ATTRIBUTE);
    }
}
function followOpacitySettings(state) {
    keyboardOpacity = state.keyboard_opacity;
    opacityOffHere = Boolean(state.desktop_mode && state.opacity_off_on_desktop);
    applyKeyboardOpacity();
}
// The convenience settings, read once as the plugin loads: only this panel changes
// them afterwards, and it sets them here as it does. Whether Steam is on the desktop
// holds until Steam starts again, which loads the plugin again too.
let convenienceTimer = null; // a timer handle, or null
function loadConvenienceSettings() {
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
function patchKeyboards() {
    window.SteamUIStore?.WindowStore?.SteamUIWindows?.forEach((steamWindow) => {
        keepKeyboardOpen(steamWindow.VirtualKeyboardManager);
        watchKeyboardShown(steamWindow.VirtualKeyboardManager);
    });
    applyKeyboardOpacity();
}

// The Steam keyboard, in a game that uses the bridge. Its Korean layout types each
// character through a key map of its own, which a game at a low frame rate reads too
// late, and which then has to be read back here; letters it types plainly. So:
// - the Korean layout shows as it is, but each jamo key types the letter at its
//   place, which is composed into Hangul like a physical keyboard's, and Hangul
//   mode follows the layout: on with the Korean layout, off with any other,
// - the globe key switches between the Korean layout and the others, as Hangul and
//   English; with no Korean layout, it turns Hangul mode on and off,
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
const KEYBOARD_MODE_POLL_MS = 500;
// How often the input row is set again (Steam empties it as the layout changes),
// and its text asked for where the backend does not tell of a change.
const BATCH_TEXT_POLL_MS = 60;
// Steam shows the row only with some text in it.
const EMPTY_INPUT_ROW = " ";
const GLOBE_KEY = "SwitchKeys_Layout";
const KOREAN_LAYOUT = "korean";
const LAYOUT_SWITCH_TRIES = 6;
// Switching the layout, how often it is looked at, and how long a globe key may
// take to show before it is pressed again: pressed before it shows, it would go
// one layout past.
const LAYOUT_SWITCH_STEP_MS = 30;
const LAYOUT_SHOW_MS = 150;
// The letter at each key of the Korean layout, by the Linux key code it carries.
const KEYCODE_LETTERS = {
    16: "q", 17: "w", 18: "e", 19: "r", 20: "t", 21: "y", 22: "u", 23: "i", 24: "o", 25: "p",
    30: "a", 31: "s", 32: "d", 33: "f", 34: "g", 35: "h", 36: "j", 37: "k", 38: "l",
    44: "z", 45: "x", 46: "c", 47: "v", 48: "b", 49: "n", 50: "m",
};
const CAPS_LOCK_KEY = "CapsLock";
const EXTENDED_CHARS_ATTRIBUTE = "data-extended-chars";
let keyboardMode = { active: false, hangul: false, english_on_close: true };
// Whether changes are told of, and asked for only now and then: only if this Decky
// has events and the backend, as it last answered, sends them. Until it first
// answers, and if its watch ends, everything is asked for on the timers.
function toldOfChanges() {
    return eventsHeard() && keyboardMode.events === true;
}
function setEnglishOnClose(enabled) {
    keyboardMode = { ...keyboardMode, english_on_close: enabled };
}
// Open for typing into the game, as last seen; and the Hangul mode to go back to
// when it opens again, after closing switched to English.
let keyboardOpenForGame = false;
let hangulBeforeClose = null;
let lastHangulMode = false;
const patchedKeyboardClasses = new Map(); // prototype -> its own methods
const keyboards = new Set(); // keyboard components found
const unextendedKeys = new Set(); // keys whose extended characters are hidden
const keyboardObservers = new Map(); // keyboard element -> MutationObserver
const keyboardStates = new WeakMap(); // keyboard -> { layout, switching, noKorean }
function keyboardState(keyboard) {
    let state = keyboardStates.get(keyboard);
    if (!state) {
        state = { layout: undefined, switching: false, noKorean: false };
        keyboardStates.set(keyboard, state);
    }
    return state;
}
function layoutName(keyboard) {
    return keyboard.state?.standardLayout?.name;
}
function showsKorean(keyboard) {
    return layoutName(keyboard) === KOREAN_LAYOUT;
}
// Hangul is showing: on the standard keys, not the numbers or emoji.
function hangulShowing(keyboard) {
    // While switching, as the mode being switched to.
    const hangul = hangulTarget ?? keyboardMode.hangul;
    return keyboardMode.active && hangul && keyboard.state?.layoutState === 0
        && typingIntoGame(keyboard);
}
function hasManyLayouts(keyboard, own) {
    return typeof own.BIsKeyEnabled === "function" ? own.BIsKeyEnabled.call(keyboard, GLOBE_KEY) : true;
}
function typeLetter(keyboard, letter, key) {
    const toggles = keyboard.state?.toggleStates ?? {};
    const shift = Boolean(key.strShifted) || toggleOn(toggles.Shift);
    // Switching to Hangul, the daemon may not compose yet: the letter waits.
    const waiting = hangulTarget === true || switchingToKorean(keyboard);
    if (waiting && !keyboardMode.hangul && !keyboardMode.remote)
        heldLetters.push({ keyboard, letter, shift });
    else
        sendLetter(keyboard, letter, shift);
    keyboard.setState((state) => ({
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
function switchingToKorean(keyboard) {
    if (!keyboardMode.active || keyboardMode.remote || keyboard.state?.layoutState !== 0)
        return false;
    const state = keyboardState(keyboard);
    return state.switching && !state.toEnglish && typingIntoGame(keyboard);
}
// From the globe key until the daemon has left Hangul mode, it would compose what is
// typed, so keys wait, whatever the keyboard already shows.
function goingToEnglish(keyboard) {
    // In Remote Play the host composes: nothing here has to wait for a mode.
    if (!keyboardMode.active || keyboardMode.remote || !typingIntoGame(keyboard))
        return false;
    return keyboardState(keyboard).toEnglish === true || (hangulTarget === false && keyboardMode.hangul);
}
function releaseHeldKeys() {
    const held = heldKeys;
    heldKeys = [];
    for (const { keyboard, own, key } of held)
        own.TypeKeyInternal.call(keyboard, key);
}
function patchKeyboardClass(keyboard) {
    const prototype = Object.getPrototypeOf(keyboard);
    if (patchedKeyboardClasses.has(prototype))
        return;
    const own = {
        TypeKeyInternal: prototype.TypeKeyInternal,
        BIsKeyEnabled: prototype.BIsKeyEnabled,
        LongPressTimerExpired: prototype.LongPressTimerExpired,
        setState: prototype.setState,
        hadSetState: Object.prototype.hasOwnProperty.call(prototype, "setState"),
    };
    patchedKeyboardClasses.set(prototype, own);
    prototype.TypeKeyInternal = function (key) {
        if (keyboardMode.active && key?.strKey === GLOBE_KEY && typingIntoGame(this)) {
            pressGlobe(this, own);
            return undefined;
        }
        if (goingToEnglish(this)) {
            heldKeys.push({ keyboard: this, own, key });
            return undefined;
        }
        if (key?.strKey === CAPS_LOCK_KEY && hostToggleShowing(this)) {
            // Remote Play: Caps Lock, of no use for Hangul, switches the host
            // alone, to bring it back in step with the layout shown here. A touch
            // has sent it already, as it came down.
            if (!capsTouched)
                pressCapsOnce();
            return undefined;
        }
        // In Remote Play by the layout alone: a jamo key pressed while the mode is
        // still switching would otherwise go as Steam's own Hangul, which the host
        // gets as a digit.
        if (hangulShowing(this) || hostToggleShowing(this) || switchingToKorean(this)) {
            if (key?.strKey === CAPS_LOCK_KEY)
                return undefined;
            const letter = showsKorean(this) ? KEYCODE_LETTERS[Number(key?.strKeycode)] : null;
            if (letter) {
                typeLetter(this, letter, key);
                return undefined;
            }
        }
        return own.TypeKeyInternal.call(this, key);
    };
    if (typeof own.BIsKeyEnabled === "function") {
        // With one layout the globe key is hidden; in this mode it has a use.
        prototype.BIsKeyEnabled = function (key) {
            if (key === GLOBE_KEY && keyboardMode.active && typingIntoGame(this))
                return true;
            return own.BIsKeyEnabled.call(this, key);
        };
    }
    if (typeof own.LongPressTimerExpired === "function") {
        // Touch and mouse start this timer on every key, whatever the key's attribute
        // says. Left alone here, the key is typed when it is let go. Backspace
        // repeats through this timer, and keeps doing so.
        prototype.LongPressTimerExpired = function (source) {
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
    prototype.setState = function (update, callback) {
        const remoteKorean = hostToggleShowing(this);
        if (!remoteKorean && !hangulShowing(this))
            return own.setState.call(this, update, callback);
        const keyboard = this;
        const noteCaps = (before, after) => {
            if (!remoteKorean)
                return;
            noteCapsTurnedOn(keyboard, before, after);
            noteCapsTouch(before, after);
        };
        const next = typeof update === "function"
            ? (state, props) => {
                const result = update(state, props);
                noteCaps(state, result);
                return withoutCapsLock(result);
            }
            : (noteCaps(keyboard.state, update), withoutCapsLock(update));
        return own.setState.call(this, next, callback);
    };
}
function unpatchKeyboardClasses() {
    for (const [prototype, own] of patchedKeyboardClasses) {
        prototype.TypeKeyInternal = own.TypeKeyInternal;
        if (own.BIsKeyEnabled)
            prototype.BIsKeyEnabled = own.BIsKeyEnabled;
        if (own.LongPressTimerExpired)
            prototype.LongPressTimerExpired = own.LongPressTimerExpired;
        if (own.hadSetState)
            prototype.setState = own.setState;
        else
            delete prototype.setState;
    }
    patchedKeyboardClasses.clear();
}
// Press the globe key Steam's way until the layout is the one wanted, or give up.
function switchLayout(keyboard, toKorean) {
    const state = keyboardState(keyboard);
    const own = patchedKeyboardClasses.get(Object.getPrototypeOf(keyboard));
    if (!own)
        return;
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
        const shown = name !== state.pressedOn || Date.now() - state.pressedAt >= LAYOUT_SHOW_MS;
        if (shown && showsKorean(keyboard) === toKorean) {
            state.switching = false;
            state.toEnglish = false;
            state.layout = name;
            switchHangulMode(toKorean);
            return;
        }
        if (!keyboard.m_keyboardDiv?.isConnected || !keyboardShown(keyboard) || !typingIntoGame(keyboard)) {
            state.switching = false; // closed meanwhile: done again as it opens
            state.toEnglish = false;
            // Typing is over: letters held for Hangul would come out later, elsewhere.
            if (hangulTarget === null)
                heldLetters = heldLetters.filter((held) => held.keyboard !== keyboard);
            releaseHeldKeys();
            return;
        }
        if (!shown) {
            state.nextLook = setTimeout(step, LAYOUT_SWITCH_STEP_MS);
            return;
        }
        if (state.tries >= LAYOUT_SWITCH_TRIES) {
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
        state.tries += 1;
        state.pressedOn = name;
        state.pressedAt = Date.now();
        own.TypeKeyInternal.call(keyboard, { strKey: GLOBE_KEY });
        state.nextLook = setTimeout(step, LAYOUT_SWITCH_STEP_MS);
    }
    step();
}
// In Remote Play the globe key also switches the host PC, by its Right Alt, sent
// at once, so the keys typed after it reach the host in the new mode. The layout
// switches once it is let go: a layout switching while it is held makes the host
// switch more than once when pressed quickly (not when Right Alt goes alone).
function pressGlobe(keyboard, own) {
    const state = keyboardState(keyboard);
    const switchHere = () => {
        // Pressed again while switching, before the layout shows it: back the other
        // way from where it is going, not from what shows.
        const toKorean = state.switching ? state.toEnglish === true : !showsKorean(keyboard);
        if (hasManyLayouts(keyboard, own) && !state.noKorean)
            switchLayout(keyboard, toKorean);
        else
            switchHangulMode();
    };
    if (keyboardMode.remote)
        sendHostToggle().then(switchHere, switchHere);
    else
        switchHere();
}
// The 가/A button in Remote Play: the panel is open over the stream, which then
// gets no keys. Pressed twice, nothing is owed.
const PANEL_CLOSED_WAIT_MS = 300;
let hostToggleOwed = false;
function toggleHostWhenPanelCloses(page) {
    hostToggleOwed = !hostToggleOwed;
    if (!page || listeningOn(page, "panel closing"))
        return;
    listenOn(page, "panel closing", [["visibilitychange", () => {
                if (page.visibilityState !== "hidden" || !hostToggleOwed)
                    return;
                hostToggleOwed = false;
                // Not if the stream ended meanwhile: Right Alt would go to Steam itself.
                setTimeout(() => {
                    if (keyboardMode.remote)
                        sendHostToggle();
                }, PANEL_CLOSED_WAIT_MS);
            }, false]]);
}
const pageListeners = new Map(); // what for -> page -> its listeners
function listeningOn(page, purpose) {
    return Boolean(pageListeners.get(purpose)?.has(page));
}
function listenOn(page, purpose, listeners) {
    let pages = pageListeners.get(purpose);
    if (!pages)
        pageListeners.set(purpose, pages = new Map());
    for (const closed of [...pages.keys()].filter((known) => !known.defaultView))
        pages.delete(closed);
    for (const [type, listener, capture] of listeners)
        page.addEventListener(type, listener, capture);
    pages.set(page, listeners);
}
function unlistenPages() {
    for (const pages of pageListeners.values()) {
        for (const [page, listeners] of pages) {
            for (const [type, listener, capture] of listeners)
                page.removeEventListener(type, listener, capture);
        }
    }
    pageListeners.clear();
}
// Caps Lock shows what it does in Remote Play while Hangul shows. Steam draws the
// label; only its text is changed, and put back afterwards.
const HOST_TOGGLE_LABEL = "한/영";
const relabeledKeys = new Map(); // text node -> its own text
function capsLabel(root) {
    const key = root?.querySelector(`[data-key="${CAPS_LOCK_KEY}"]`);
    if (!key)
        return null;
    const walker = key.ownerDocument.createTreeWalker(key, 4); // text nodes
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeValue.trim())
            return node;
    }
    return null;
}
// The Korean layout shows in Remote Play, on the standard keys: by the layout, not
// the mode, so the label changes in the same frame as the layout.
function hostToggleShowing(keyboard) {
    return Boolean(keyboardMode.remote) && keyboard.state?.layoutState === 0 && showsKorean(keyboard)
        && typingIntoGame(keyboard);
}
// Caps Lock in Remote Play's Korean layout comes three ways: typed (a controller's
// press, a touch alone), held with another key touched, and by the stick's click.
// One switch per press, as React may run an update more than once and a touch can
// come both as held and as typed: those come at once, while presses in a row come
// 118ms apart and more (measured), so the window is short enough to let them all go.
const CAPS_PRESS_MS = 50;
let capsPressedAt = 0;
function pressCapsOnce() {
    if (Date.now() - capsPressedAt < CAPS_PRESS_MS)
        return;
    capsPressedAt = Date.now();
    setTimeout(sendHostToggle, 0);
}
// The stick's click turns Caps Lock on as it is let go, outside TypeKeyInternal. The
// host is switched as it goes down already (watchStickClick); this is for when that
// was not seen.
let stickSwitched = false;
function noteCapsTurnedOn(keyboard, before, after) {
    const was = before?.toggleStates?.CapsLock ?? 0;
    const now = after?.toggleStates?.CapsLock ?? 0;
    if ((was & 3) !== 0 || (now & 3) === 0)
        return;
    // Not a change of layout, which may carry toggle states of its own along.
    if ("standardLayout" in after && after.standardLayout !== before?.standardLayout)
        return;
    if ("layoutState" in after && after.layoutState !== before?.layoutState)
        return;
    // The stick let go: whatever came between, the key is no longer down.
    setTimeout(() => showKeyHeld(keyboard, CAPS_LOCK_KEY, false), 0);
    if (stickSwitched)
        stickSwitched = false;
    else
        pressCapsOnce();
}
// A touch on Caps Lock while another key is touched makes it a held modifier to
// Steam, which then never types it: it is taken here as it comes down instead.
// Only an update of the touches says whether it is still held, each with a new count
// of touches per key; other updates carry the state already stripped of it.
let capsTouched = false;
function noteCapsTouch(before, after) {
    const caps = after?.toggleStates?.CapsLock;
    if (caps === undefined || !after.rgLayoutTouchCount || after.rgLayoutTouchCount === before?.rgLayoutTouchCount)
        return;
    const held = (caps & 4) !== 0;
    if (held && !capsTouched)
        pressCapsOnce();
    capsTouched = held;
}
// The stick's click presses no key Steam draws as pressed: drawn here as a touch is,
// for as long as the stick is held down.
const LSTICK_CLICK_BUTTON = 15;
function showKeyHeld(keyboard, name, held) {
    if (!held) {
        // Let go: whatever a touch meanwhile left there, the key is no longer down.
        const down = keyboard.state?.keyDown?.key;
        if (down === name || down == null)
            keyboard.setState({ keyDown: { key: null, keyRow: -1, keyCol: -1 } });
        return;
    }
    const key = keyboard.m_keyboardDiv?.querySelector(`[data-key="${name}"]`);
    if (!key)
        return;
    const keyRow = parseFloat(key.getAttribute("data-key-row"));
    const keyCol = parseFloat(key.getAttribute("data-key-col"));
    keyboard.setState({ keyDown: { key: name, keyRow, keyCol } });
}
// Watched on the whole page: a touch meanwhile can move the controller's focus, and
// the release then goes to an element outside the keyboard.
let stickHeld = false;
function watchStickClick(root) {
    const page = root.ownerDocument;
    if (!page || listeningOn(page, "stick click"))
        return;
    // Returns whether a keyboard here shows Remote Play's Korean layout.
    const show = (held) => {
        let shown = false;
        for (const keyboard of keyboards) {
            if (keyboard.m_keyboardDiv?.ownerDocument !== page)
                continue;
            if (held && !hostToggleShowing(keyboard))
                continue;
            showKeyHeld(keyboard, CAPS_LOCK_KEY, held);
            shown = true;
        }
        return shown;
    };
    // The host switches as the stick goes down, as a key would.
    const follow = (held) => (event) => {
        if (event.detail?.button !== LSTICK_CLICK_BUTTON)
            return;
        if (held && event.detail?.is_repeat)
            return;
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
                if (!stickHeld)
                    return;
                stickHeld = false;
                show(false);
            }, true],
    ]);
}
function showHostToggleKey(keyboard) {
    if (!hostToggleShowing(keyboard))
        return false;
    const label = capsLabel(keyboard.m_keyboardDiv);
    if (label && label.nodeValue !== HOST_TOGGLE_LABEL) {
        if (!relabeledKeys.has(label))
            relabeledKeys.set(label, label.nodeValue);
        label.nodeValue = HOST_TOGGLE_LABEL;
    }
    return true;
}
function restoreHostToggleKeys() {
    for (const [label, text] of relabeledKeys) {
        if (label.isConnected && label.nodeValue === HOST_TOGGLE_LABEL)
            label.nodeValue = text;
    }
    relabeledKeys.clear();
}
function findKeyboards() {
    for (const target of steamDocuments()) {
        const key = target.querySelector?.("[data-key]");
        if (!key)
            continue;
        const keyboard = reactInstanceWithMethod(key, "TypeKeyInternal");
        if (!keyboard)
            continue;
        watchKeyboardShown(keyboard.props?.VirtualKeyboardManager);
        patchKeyboardClass(keyboard);
        if (learnFromKeyboard(keyboard))
            applyKeyboardOpacity();
        if (!keyboards.has(keyboard)) {
            keyboards.add(keyboard);
            keyboard.forceUpdate?.();
        }
    }
    for (const keyboard of keyboards) {
        if (!keyboard.m_keyboardDiv?.isConnected)
            keyboards.delete(keyboard);
    }
}
// The look of Hangul: no extended characters, so a controller's press types the key
// at once. Touch and mouse are handled in LongPressTimerExpired.
function showHangul(keyboard) {
    const root = keyboard.m_keyboardDiv;
    if (!root)
        return;
    for (const key of root.querySelectorAll(`[${EXTENDED_CHARS_ATTRIBUTE}]`)) {
        key.removeAttribute(EXTENDED_CHARS_ATTRIBUTE);
        unextendedKeys.add(key);
    }
}
function hideHangul() {
    for (const key of unextendedKeys) {
        if (key.isConnected)
            key.setAttribute(EXTENDED_CHARS_ATTRIBUTE, "1");
    }
    unextendedKeys.clear();
}
function turnOffCapsLock(keyboard) {
    if (!keyboard.state?.toggleStates?.CapsLock)
        return;
    keyboard.setState((state) => ({ ...state, toggleStates: { ...state.toggleStates, CapsLock: 0 } }));
}
function watchKeyboard(keyboard) {
    const root = keyboard.m_keyboardDiv;
    if (!root || keyboardObservers.has(root))
        return;
    const Observer = root.ownerDocument.defaultView.MutationObserver;
    const observer = new Observer(() => {
        if (hangulShowing(keyboard))
            showHangul(keyboard);
        if (!showHostToggleKey(keyboard))
            restoreHostToggleKeys();
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    keyboardObservers.set(root, observer);
    watchStickClick(root);
    watchFocusMoves(root.ownerDocument);
}
function unwatchKeyboards() {
    for (const observer of keyboardObservers.values())
        observer.disconnect();
    keyboardObservers.clear();
}
// The layout follows Hangul mode: as the keyboard opens, it shows the layout of the
// mode it is in, whichever one Steam opened it on; and while it is open, a change of
// mode some other way, as by the 가/A button or a physical Hangul key, changes the
// layout too. A change of layout while open, other than by the globe key, which is
// already a change of mode, sets the mode.
function followLayout(keyboard) {
    const state = keyboardState(keyboard);
    if (state.switching)
        return;
    const name = layoutName(keyboard);
    const korean = name === KOREAN_LAYOUT;
    const own = patchedKeyboardClasses.get(Object.getPrototypeOf(keyboard));
    const many = Boolean(own) && hasManyLayouts(keyboard, own);
    if (state.layout !== name) {
        const opening = state.layout === undefined;
        state.layout = name;
        if (korean)
            state.noKorean = false;
        if (opening) {
            if (korean === keyboardMode.hangul)
                return;
            if (many && !(keyboardMode.hangul && state.noKorean))
                switchLayout(keyboard, keyboardMode.hangul);
            // With the Korean layout alone, it can only type Hangul.
            else if (korean)
                switchHangulMode(true);
            return;
        }
        if (korean !== keyboardMode.hangul && !(state.noKorean && keyboardMode.hangul))
            switchHangulMode(korean);
        return;
    }
    if (keyboardMode.hangul !== lastHangulMode && korean !== keyboardMode.hangul && !state.noKorean && many) {
        switchLayout(keyboard, keyboardMode.hangul);
    }
}
// Closing the keyboard after typing into the game switches to English, so the
// game's keys work as controls again; opening it again goes back to Hangul, unless
// the mode was changed meanwhile some other way.
function keyboardClosed() {
    if (!keyboardMode.english_on_close)
        return;
    hangulBeforeClose = keyboardMode.hangul;
    if (keyboardMode.hangul)
        switchHangulMode(false);
}
// The mode chosen while the keyboard is closed, with the panel's button or a toggle
// key: the keyboard opens in it, rather than in the one it closed in. Choosing it
// twice may come back to where it was, and still counts.
function modeChosenWhileClosed() {
    hangulBeforeClose = null;
}
// A mode told or asked for that is not the one the keyboard has: changed some other
// way, as chosen. The switch on closing is not one: its own answer has its mode.
function modeChangedElsewhere(next) {
    if (next.hangul !== keyboardMode.hangul)
        modeChosenWhileClosed();
}
// Returns true if this takes care of the keyboard's layout as it opens.
function keyboardOpened(keyboard) {
    const restore = hangulBeforeClose;
    hangulBeforeClose = null;
    if (!restore || keyboardMode.hangul || !keyboardMode.english_on_close)
        return false;
    const state = keyboardState(keyboard);
    const own = patchedKeyboardClasses.get(Object.getPrototypeOf(keyboard));
    state.layout = layoutName(keyboard);
    if (own && hasManyLayouts(keyboard, own) && !state.noKorean && !showsKorean(keyboard))
        switchLayout(keyboard, true);
    else
        switchHangulMode(true);
    return true;
}
function updateKeyboards() {
    let showing = false;
    let relabeled = false;
    let openForGame = null;
    for (const keyboard of keyboards) {
        watchKeyboard(keyboard);
        const state = keyboardState(keyboard);
        // Closed, the keyboard may stay in the page: opening it again is an opening
        // all the same. Typing into Steam's own fields, it is Steam's as it is.
        if (!keyboardMode.active || !keyboardShown(keyboard) || !typingIntoGame(keyboard)) {
            if (!state.switching)
                state.layout = undefined;
            continue;
        }
        openForGame = keyboard;
        if (!keyboardOpenForGame) {
            keyboardOpenForGame = true;
            if (keyboardOpened(keyboard))
                continue;
        }
        followLayout(keyboard);
        if (hangulShowing(keyboard)) {
            showing = true;
            turnOffCapsLock(keyboard);
            showHangul(keyboard);
        }
        if (showHostToggleKey(keyboard))
            relabeled = true;
    }
    if (!showing)
        hideHangul();
    if (!relabeled)
        restoreHostToggleKeys();
    if (keyboardOpenForGame && !openForGame) {
        keyboardOpenForGame = false;
        keyboardClosed();
    }
    lastHangulMode = keyboardMode.hangul;
}
function setKeyboardMode(next) {
    const activeChanged = next.active !== keyboardMode.active;
    keyboardMode = next;
    if (activeChanged) {
        // The globe key shows or hides with the mode.
        for (const keyboard of keyboards)
            keyboard.forceUpdate?.();
    }
    updateKeyboards();
}
// The mode being switched to, while the daemon takes it; and how many switches
// there have been, so that a poll sent before one is not taken after it. A number
// cannot tell that: the backend's mode may be newer than the switch's request and
// still not have it.
let hangulTarget = null;
let modeSwitches = 0;
// The number of the last mode taken (main.py next_seq): a mode the backend read
// earlier, an event or an answer however late it comes, is not taken after it. One
// without a number is taken, as from a backend that numbers none.
let modeSeq = -Infinity;
function newerMode(mode) {
    if (mode.seq !== undefined && mode.seq < modeSeq)
        return false;
    modeSeq = mode.seq ?? modeSeq;
    return true;
}
// Letters typed on the Korean layout while switching to Hangul: sent once it is on,
// so they are composed rather than typed as English.
let heldLetters = [];
let heldKeys = [];
async function switchHangulMode(on) {
    const target = on ?? !(hangulTarget ?? keyboardMode.hangul);
    if (target === (hangulTarget ?? keyboardMode.hangul)) {
        releaseHeldKeys();
        return;
    }
    hangulTarget = target;
    modeSwitches += 1;
    let next = null;
    try {
        next = await setKeyboardHangul(target);
    }
    catch {
        /* the mode stays as it was */
    }
    if (hangulTarget !== target)
        return; // a newer switch took over
    hangulTarget = null;
    modeSwitches += 1;
    if (next && newerMode(next)) {
        lastHangulMode = next.hangul; // asked for here, so no layout to follow
        setKeyboardMode(next);
    }
    const letters = heldLetters;
    heldLetters = [];
    // A keyboard closed meanwhile, or now on a text field of Steam's own: its letters
    // were for the game, and would come out somewhere else.
    const wanted = stillTyping(letters, (keyboard) => keyboardShown(keyboard) && typingIntoGame(keyboard));
    for (const { keyboard, letter, shift } of wanted)
        sendLetter(keyboard, letter, shift);
    releaseHeldKeys();
}
let keyboardModeAskedAt = 0;
// The pages a keyboard is open over, fitted to it (fitPagesToKeyboards in opacity.ts).
function fitPages() {
    try {
        fitPagesToKeyboards([...keyboards].filter(keyboardShown));
    }
    catch {
        /* the next look fits them */
    }
}
// Focus moved with the keyboard open, as to a field lower on the page.
function watchFocusMoves(page) {
    if (listeningOn(page, "focus moves"))
        return;
    listenOn(page, "focus moves", [["focusin", () => {
                if (keyboards.size > 0)
                    fitPages();
            }, true]]);
}
function anyKeyboardShown() {
    for (const keyboard of keyboards) {
        if (keyboardShown(keyboard))
            return true;
    }
    return false;
}
function followKeyboardMode() {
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
    if (keyboardModeDue(shown, active, sinceAsked, toldOfChanges()))
        askKeyboardMode();
    // Told of each change, the mode is asked for less often, but the keyboards are
    // matched to it as often as when each look asked: an opening may show only a
    // look or two after Steam tells of it, its layout not there yet. As then, not
    // while a switch is on its way.
    else if (keyboardModeDue(shown, active, sinceAsked) && hangulTarget === null)
        updateKeyboards();
    fitPages();
}
// The mode as the backend tells it changed. Not while a switch is on its way: its
// answer has the mode then, as an ask sent before it would; nor its number, which
// would drop that answer, read before an event that came first.
function keyboardModeTold(mode) {
    if (hangulTarget !== null || !newerMode(mode))
        return;
    keyboardModeAskedAt = Date.now(); // as good as asked
    modeChangedElsewhere(mode);
    setKeyboardMode(mode);
}
// Steam tells of a keyboard opening before it shows its layout: until it is seen
// open for the game, it is looked at often rather than at the next look, so that
// it is matched to the mode, which is known already, a moment after it opens.
const OPENING_LOOK_MS = 30;
const OPENING_LOOKS = 20;
let openingLook;
function keyboardShowing() {
    askKeyboardMode();
    stopOpeningLooks();
    let looks = 0;
    const look = () => {
        openingLook = undefined;
        // As at each look, not while a switch is on its way.
        if (hangulTarget === null) {
            try {
                findKeyboards(); // a keyboard may be made anew as it opens
            }
            catch {
                /* the looks find it */
            }
            updateKeyboards();
        }
        fitPages();
        looks += 1;
        if (!keyboardOpenForGame && looks < OPENING_LOOKS)
            openingLook = setTimeout(look, OPENING_LOOK_MS);
    };
    look();
}
function stopOpeningLooks() {
    clearTimeout(openingLook);
    openingLook = undefined;
}
function askKeyboardMode() {
    if (hangulTarget !== null)
        return;
    keyboardModeAskedAt = Date.now();
    const sentAt = modeSwitches;
    getKeyboardMode()
        .then((mode) => {
        if (hangulTarget !== null || sentAt !== modeSwitches || !newerMode(mode))
            return;
        modeChangedElsewhere(mode);
        setKeyboardMode(mode);
    })
        .catch(() => { });
}

// Batched paste: the text held for sending, shown on the Steam keyboard's input row.
function keyboardTypingIntoGame() {
    for (const keyboard of keyboards) {
        if (keyboardShown(keyboard) && typingIntoGame(keyboard))
            return keyboard;
    }
    return null;
}
let batchRowMissing = false;
let batchTextAsked = false;
// The text as last asked for, while a keyboard has been typing into the game since:
// set again at each look, as Steam empties the row when the layout changes. null
// until asked for, so that a keyboard opening shows nothing from before, and once
// told it changed, until asked for again. Not set again while going to English:
// the daemon sends what is held as it leaves Hangul, so the row would show it again
// only to have it gone a moment later.
let batchText = null;
let batchTextAskedAt = 0;
// Told it changed, or not asked for yet: asked for at the next look.
let batchTextChanged = true;
// The greatest number seen, told of a change or answered with its text (main.py
// next_seq): a change told, or an answer read, before it is dropped. An answer read
// after the last change told has its text, and is not asked for again. Without a
// number, as from a backend that numbers none, an answer to an ask sent before a
// change told is dropped, and an event is taken.
let batchTextSeq = -Infinity;
// Looks that found no keyboard typing into the game: an answer to an ask sent
// before one is not kept.
let batchTextClosings = 0;
function reportInputRow(found) {
    if (found === !batchRowMissing)
        return;
    batchRowMissing = !found;
    setBatchRowMissing(batchRowMissing).catch(() => { });
}
// What the row is to show, or null to leave it as it is: the text held, unless
// going to English, when the daemon is about to send it; at the top, where the
// row stays, empty rather than nothing (it then shows nothing from before nor
// what is about to be sent, and the keys do not move).
function rowWanted(keyboard, atTop) {
    if (batchText !== null && !goingToEnglish(keyboard))
        return batchText || (atTop ? EMPTY_INPUT_ROW : "");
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
const pageWatches = new Map(); // page body -> its watch
function watchPages() {
    for (const target of steamDocuments()) {
        const body = target.body;
        const Observer = target.defaultView?.MutationObserver;
        if (!body || !Observer || pageWatches.has(body))
            continue;
        const observer = new Observer(pageChanged);
        observer.observe(body, { childList: true, subtree: true });
        pageWatches.set(body, observer);
    }
    for (const [body, observer] of pageWatches) {
        if (body.isConnected)
            continue;
        observer.disconnect();
        pageWatches.delete(body);
    }
}
function unwatchPages() {
    for (const observer of pageWatches.values())
        observer.disconnect();
    pageWatches.clear();
    keyboardManager = null;
    pageSearchedAt = -Infinity;
}
// Steam's keyboard manager, as a keyboard last had it: it outlives the keyboard,
// and says whether one shows.
let keyboardManager = null;
// Until a keyboard has been seen, whether one shows cannot be told, and the pages
// are searched for one at a change at most this often: Steam's menus change them
// many times a second. The looks on the keyboard opening search too.
const PAGE_SEARCH_MS = 500;
let pageSearchedAt = -Infinity;
// Most changes come with the keyboard closed, as Steam's menus change: done with
// at the first question, once a keyboard has been seen. Open on a field of Steam's
// own, it is in the page already, and nothing is to be searched for either.
function pageChanged() {
    if (!keyboardMode.active || !keyboardMode.batch)
        return;
    let keyboard = openKeyboard();
    if (keyboard === undefined)
        return;
    if (!keyboard) {
        const showing = keyboardManager?.IsShowingVirtualKeyboard;
        if (showing && "Value" in showing && !showing.Value)
            return;
        if (!keyboardManager) {
            if (Date.now() - pageSearchedAt < PAGE_SEARCH_MS)
                return;
            pageSearchedAt = Date.now();
        }
        findKeyboards(); // made anew as it opens
        keyboard = openKeyboard();
    }
    if (keyboard)
        putRowBack(keyboard);
}
// The keyboard in the page typing into the game: one closed may still be known.
// undefined where one in the page shows, but not for the game.
function openKeyboard() {
    let shownElsewhere = false;
    for (const keyboard of keyboards) {
        keyboardManager = keyboard.props?.VirtualKeyboardManager ?? keyboardManager;
        if (!keyboard.m_keyboardDiv?.isConnected || !keyboardShown(keyboard))
            continue;
        if (typingIntoGame(keyboard))
            return keyboard;
        shownElsewhere = true;
    }
    return shownElsewhere ? undefined : null;
}
function putRowBack(keyboard) {
    if (!keyboardMode.active || !keyboardMode.batch || !keyboardShown(keyboard) || !typingIntoGame(keyboard))
        return;
    const wanted = rowWanted(keyboard, keyboardAtTop(keyboard));
    if (wanted === null)
        return;
    const row = findInputRowHook(keyboard);
    if (!row?.hook?.memoizedState || inputRowHas(row, wanted))
        return;
    drawNow(() => setInputRow(row, wanted));
}
function followBatchText() {
    if (keyboardMode.active && keyboardMode.batch)
        watchPages();
    else
        unwatchPages();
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
    if (wanted !== null)
        setInputRow(row, wanted);
    if (batchTextAsked || !batchTextDue(batchTextChanged, toldOfChanges(), Date.now() - batchTextAskedAt))
        return;
    batchTextAsked = true;
    batchTextChanged = false;
    batchTextAskedAt = Date.now();
    const closings = batchTextClosings;
    getBatchText()
        .then((answer) => {
        if (closings !== batchTextClosings)
            return;
        // Read before a change told since: older than what the next ask gets.
        if (answer.seq === undefined ? batchTextChanged : answer.seq < batchTextSeq)
            return;
        batchTextSeq = answer.seq ?? batchTextSeq;
        batchTextChanged = false;
        batchText = answer.text;
        const shown = rowWanted(keyboard, atTop);
        if (shown !== null)
            setInputRow(row, shown);
    })
        .catch(() => { batchTextChanged = true; })
        .finally(() => {
        batchTextAsked = false;
        if (batchTextChanged && toldOfChanges())
            followBatchText(); // told meanwhile
    });
}
// The backend tells the text changed: asked for at once, not at the next look.
// Not a change older than the text the row has, or than one told already.
function batchTextTold(seq) {
    if (seq !== undefined && seq < batchTextSeq)
        return;
    batchTextSeq = seq ?? batchTextSeq;
    batchTextChanged = true;
    batchText = null;
    followBatchText();
}

// The Quick Access panel: the game's settings, the send method, and the
// convenience settings, with the focus handling Steam's controller navigation needs.

const BACKSPACE_HOLD_STEP_MS = 5;
const BACKSPACE_HOLD_MIN_MS = 10;
const BACKSPACE_HOLD_MAX_MS = 100;
const BACKSPACE_HOLD_DEFAULT_MS = 50;
const PASTE_GAP_STEP_MS = 5;
const PASTE_GAP_MIN_MS = 20;
const PASTE_GAP_MAX_MS = 70;
const PASTE_GAP_DEFAULT_MS = 35;
const WAKE_WAIT_STEP_MS = 50;
const WAKE_WAIT_MIN_MS = 0;
const WAKE_WAIT_MAX_MS = 1000;
const WAKE_WAIT_DEFAULT_MS = 500;
const STATUS_ON_COLOR = "#4caf50";
const STATUS_OFF_COLOR = "#c62828";
const STATUS_IDLE_COLOR = "#8b929a";
const STATUS_WARN_COLOR = "#ffc107";
const ADVANCED_OPEN_KEY = "hangul-ime-advanced-open";
const XIM_OPTION_SET = /(^|\s)XMODIFIERS=@im=hangulbridge(?=\s|$)/;
const ACCOUNT_RETRY_MS = 3000;
const NOT_LOGGED_IN_STEAM_ID = "76561197960265728"; // Steam reports this until login ends
const isLoggedInSteamId = (id) => /^\d+$/.test(id ?? "") && BigInt(id) > BigInt(NOT_LOGGED_IN_STEAM_ID);
const FIRST_SHORTCUT_APP_ID = 0x80000000;
const LOCALE_OPTION_SET = /(^|\s)HOST_LC_ALL=ko_KR\.UTF-8(?=\s|$)/;
// Leaves 16px between a section's dividing line and the next section's title.
const SECTION_PULLED_UP = { marginTop: "-8.5px" };
// The section right under the 고급 button, which has no dividing line above it.
const SECTION_UNDER_BUTTON = { marginTop: "-16px" };
// Notes of more than one line sit closer together than ordinary text.
const NOTE_LINE_HEIGHT = "15px";
function readAdvancedOpen() {
    try {
        return window.localStorage.getItem(ADVANCED_OPEN_KEY) === "1";
    }
    catch {
        return false;
    }
}
function saveAdvancedOpen(open) {
    try {
        window.localStorage.setItem(ADVANCED_OPEN_KEY, open ? "1" : "0");
    }
    catch {
        /* it just opens closed next time */
    }
}
function registeredGames(state) {
    return Object.keys(state?.games ?? {}).sort();
}
// Why the running game has to be started again, as the backend says.
const RESTART_REASONS = {
    added: "실행 옵션을 추가했어요.",
    removed: "실행 옵션을 뺐어요.",
    server: "입력 서버를 다시 시작했어요.",
    resumed: "일시 중지를 해제했어요.",
};
// Remote Play: the game runs on the host PC, which composes Hangul itself; here
// only the Steam keyboard changes, the same for every game streamed.
function RemotePlayRows({ hangulMode, onModeButton }) {
    return [
        h(DFL.PanelSectionRow, { key: "remoteStatus" }, h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", color: "#8b929a" } }, "리모트 플레이 중이에요.")),
        h(DFL.PanelSectionRow, { key: "remoteMode" }, TopRow(h(DFL.Field, {
            label: h("div", { style: { height: "36px", whiteSpace: "nowrap", fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a" } }, h("div", null, "호스트 PC가 한글을 조합해요."), h("div", null, "전환 키는 오른쪽 Alt로 보내요.")),
            ...VALUE_COLUMN,
        }, columnValue(h(DFL.DialogButton, {
            onClick: onModeButton,
            style: { minWidth: "56px", width: "56px", height: "36px", padding: 0, fontSize: "20px" },
        }, hangulMode ? "가" : "A"))))),
    ];
}
function statusText(state, isEnabled, app) {
    if (!app)
        return "게임을 실행하면 여기서 켤 수 있어요.";
    if (!isEnabled)
        return "꺼져 있어요.";
    if (state?.paused)
        return "일시 중지 중이에요.";
    if (state?.active && state?.xim_running)
        return "한글 입력 동작 중이에요.";
    if (!state?.xim_running)
        return "입력 서버를 준비하는 중이에요.";
    return "게임 화면으로 돌아가면 한글을 입력할 수 있어요.";
}
function gameName(appId) {
    let overview = null;
    try {
        overview = window.appStore?.GetAppOverviewByAppID?.(Number(appId));
    }
    catch {
        /* fall back to the id below */
    }
    return overview?.display_name || `앱 ID ${appId}`;
}
function processStatus(process, state) {
    if (!state?.games?.[process.app_id])
        return "토글 꺼짐";
    // The input server is off: a game started now has to start again once it is on.
    if (state?.paused)
        return "일시 중지";
    if (state?.restart_games?.[process.app_id])
        return "재시작 필요";
    return process.has_xim_option ? "적용됨" : "재시작 필요";
}
// Every row's value sits centred in one column on the right.
const VALUE_COLUMN = {
    childrenLayout: "inline",
    childrenContainerWidth: "min",
    inlineWrap: "keep-inline",
};
function columnValue(value) {
    return h("div", {
        style: {
            width: "80px",
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            whiteSpace: "nowrap",
        },
    }, value);
}
// A toggle's name with its grey note lines under it, all in the toggle's own row.
function labelWithNote(title, ...lines) {
    return h("div", { style: { whiteSpace: "nowrap" } }, h("div", null, title), h("div", { style: { fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a", marginTop: "2px" } }, ...lines.map((line) => h("div", { key: line }, line))));
}
// Grey note lines closing a section, with the section's dividing line under them.
function ClosingNote(...lines) {
    return h(DFL.PanelSectionRow, null, h(DFL.Field, {
        label: h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a" } }, ...lines.map((line) => h("div", { key: line }, line))),
    }));
}
function InfoRow({ label, value }) {
    return h(DFL.PanelSectionRow, null, h(DFL.Field, { label, focusable: true, ...VALUE_COLUMN }, columnValue(value)));
}
function StatusLight({ label, on, color }) {
    return h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } }, h("span", {
        style: {
            width: "10px",
            height: "10px",
            borderRadius: "50%",
            background: color ?? (on ? STATUS_ON_COLOR : STATUS_OFF_COLOR),
        },
    }), label);
}
function LocaleOptionSection() {
    const app = DFL.Router.MainRunningApp;
    const appId = app?.appid;
    // Read from the game's launch options each time, so that it also shows an edit
    // made by hand. null until read, or when there is no game to read.
    const [enabled, setEnabled] = SP_REACT.useState(null);
    const [changed, setChanged] = SP_REACT.useState(false);
    SP_REACT.useEffect(() => {
        let active = true;
        setEnabled(null);
        setChanged(false);
        if (app) {
            readLaunchOptions(app.appid, app.app_type === SHORTCUT_APP_TYPE)
                .then((options) => { if (active)
                setEnabled(LOCALE_OPTION_SET.test(options)); })
                .catch(() => { });
        }
        return () => { active = false; };
    }, [appId]);
    const onChange = async (next) => {
        try {
            await applyLocaleOption(app, next);
            setEnabled(next);
            setChanged(true);
        }
        catch {
            /* the launch options stay as they were */
        }
    };
    return h(DFL.PanelSection, { title: "실행 옵션" }, h(ToggleRow, {
        label: labelWithNote("한국어 환경으로 실행", LOCALE_OPTION, "글자가 깨지면 켜주세요. 현재 게임에만 적용돼요."),
        value: enabled === true,
        disabled: enabled === null,
        onChange,
        separator: !changed,
    }), changed && ClosingNote("게임을 다시 켜야 적용돼요."));
}
function GameRow({ appId, running, onRemove }) {
    return h(DFL.PanelSectionRow, null, h(DFL.Field, { label: gameName(appId), focusable: running, ...VALUE_COLUMN }, columnValue(running
        ? "실행 중"
        : h(DFL.DialogButton, {
            onClick: () => onRemove(appId),
            style: { minWidth: "64px", width: "auto", height: "32px", padding: "0 12px" },
        }, "제거"))));
}
function GameSection({ state, runningAppId, onRemove, onAdd }) {
    const enabledApps = registeredGames(state);
    const runningApps = new Set((state?.processes ?? []).map((process) => process.app_id));
    if (runningAppId)
        runningApps.add(runningAppId);
    return h("div", { style: SECTION_PULLED_UP }, h(DFL.PanelSection, { title: `등록된 게임 (${enabledApps.length})` }, 
    // With no game running, as the toggle above is for the running one.
    !runningAppId && h(DFL.PanelSectionRow, { key: "add" }, h(DFL.ButtonItem, { layout: "below", disabled: !state, onClick: onAdd }, "게임 추가")), enabledApps.length === 0
        ? ClosingNote("등록된 게임이 없어요.")
        : enabledApps.map((appId) => h(GameRow, {
            key: appId,
            appId,
            running: runningApps.has(appId),
            onRemove,
        }))));
}
// The ways of sending text, as the picker lists them, each with what it does.
const SEND_METHOD_CHOICES = [
    { data: "ime", label: "기본 (IME)", about: ["조합 중인 글자를 게임 입력창에 보여 줘요.", "Windows와 같은 방식이에요."] },
    {
        data: "direct",
        label: "조합 중 글자 바로 입력",
        about: ["조합 중인 글자가 입력창에 안 보이고", "조합 창이 따로 뜨는 게임에서 써요.", "Steam 가상 키보드와 같은 방식이에요."],
    },
    {
        data: "paste",
        label: "붙여넣기로 입력",
        about: ["IME로 한글 입력이 안 되는 게임에서 써요.", "클립보드에 글자를 올려 Ctrl+V로 입력해요.", "Ctrl+V가 되는 게임이면 대부분 쓸 수 있어요."],
    },
];
// When pasted text is sent, as the picker lists them (main.py PASTE_MODES).
const PASTE_MODE_CHOICES = [
    { data: "batch", label: "모아서 입력", about: ["입력한 한글을 입력줄에 모아", "Enter로 한 번에 보내요."] },
    { data: "word", label: "단어 단위", about: ["스페이스를 누를 때마다 공백과 함께 보내요."] },
    { data: "char", label: "한 글자씩", about: ["글자가 완성될 때마다 바로 보내요.", "붙여넣기가 느린 게임에서는 글자가 빠질 수 있어요."] },
];
// When the picker was opened, and how far the panel was scrolled then: the panel
// built anew after it goes back there and gives focus back to the button. Kept
// here, as the panel itself is taken down meanwhile.
let pickerOpenedAt = 0;
// Which picker it was (its title), so that its own button takes focus back.
let pickerOpenedFor = "";
let pickerScrollTop = null;
const PICKER_RETURN_MS = 60000;
// Steam puts focus somewhere 1 to 4 ms after the page shows; if that is not the
// button, it comes back to it at 20 ms.
const FOCUS_SETTLE_MS = 20;
// The A that closes a dialog over the panel (the picker, the question of a game
// with no Wine program) reaches the menu once more as it shows again, within 90ms,
// and would press what opened it. A press within 150 ms of the dialog closing or
// of the panel showing again, whichever is later, is dropped: no hand presses that
// soon. B is dropped the same way, by dropEchoedBack.
let modalClosedAt = 0;
const MODAL_ECHO_MS = 150;
const MODAL_RETURN_MS = 60000;
function noteModalClosed() {
    modalClosedAt = Date.now();
}
function modalEchoed(now) {
    return now - modalClosedAt < MODAL_RETURN_MS
        && now - Math.max(modalClosedAt, panelShownAt) < MODAL_ECHO_MS;
}
// When the panel last showed or was built. B that closes the picker also reaches
// the panel again (32 to 43 ms after it shows, measured in Screen Recorder), and
// Decky would take it as Back to the plugin list.
let panelShownAt = 0;
const BACK_ECHO_MS = 150;
// The A that opens a dialog can reach it once more as it appears and press the
// choice it focused first, closing it at once. As in AdGuard VPN 0.8.2 and Screen
// Recorder 0.10.2: an A within 150 ms of the dialog appearing is dropped, caught
// first in the page it is drawn in. B and touch are left alone; the B that closes
// it is handled on the panel's side.
let modalShownAt = 0;
const OPEN_ECHO_MS = 150;
const OPEN_GUARD_MS = 1500;
function markModalShown() {
    modalShownAt = Date.now();
}
function guardOpenEcho() {
    let page;
    try {
        page = DFL.findSP?.()?.document;
    }
    catch {
        page = null;
    }
    if (!page)
        return;
    modalShownAt = Date.now();
    const dropEcho = (event) => {
        if (Date.now() - modalShownAt >= OPEN_ECHO_MS)
            return;
        event.stopPropagation();
        event.preventDefault();
    };
    page.addEventListener("vgp_onok", dropEcho, true);
    // Long enough for the dialog to appear; the check above does the timing.
    setTimeout(() => page.removeEventListener("vgp_onok", dropEcho, true), OPEN_GUARD_MS);
}
function pickerJustClosed() {
    return pickerOpenedAt > 0 && Date.now() - pickerOpenedAt < PICKER_RETURN_MS;
}
// Steam scrolls to a row only when focus moves to it; when Steam has already put
// focus back on this row by place, TakeFocus changes nothing and the row can stay
// out of sight.
function showInPanel(element) {
    const scroller = findScroller(element);
    if (!element || !scroller)
        return;
    const box = element.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    if (box.top >= view.top && box.bottom <= view.bottom)
        return;
    element.scrollIntoView({ block: "center", behavior: "auto" });
}
// Once the page shows, Steam picks where focus goes; this comes just after it.
function focusOnceShown(element) {
    const page = element?.ownerDocument;
    if (!page)
        return undefined;
    let timer = null; // a timer handle
    const focusSoon = () => {
        panelShownAt = Date.now();
        // TakeFocus on the node that has focus already changes nothing.
        timer = setTimeout(() => {
            takeSteamFocus(element);
            showInPanel(element);
        }, FOCUS_SETTLE_MS);
    };
    const onShown = () => {
        if (page.visibilityState !== "visible")
            return;
        page.removeEventListener("visibilitychange", onShown);
        focusSoon();
    };
    if (page.visibilityState === "visible")
        focusSoon();
    else
        page.addEventListener("visibilitychange", onShown);
    return () => {
        page.removeEventListener("visibilitychange", onShown);
        clearTimeout(timer);
    };
}
// Steam sizes a dialog at 660px, much wider than three short choices need.
const PICKER_CLASS = "hangul-ime-method-picker";
const PICKER_STYLE_ID = "hangul-ime-method-picker-style";
const PICKER_MARK_WIDTH = "22px";
// The game picker stays between Steam's top and bottom bars, where Steam places the
// dialog's frame (absolute, top 40 px and bottom 42 px on the Deck, with 24 px of
// padding): no taller than the frame, its list scrolling inside it. Each box down
// to the list may shrink below its content for that.
const GAME_PICKER_CLASS = "hangul-ime-game-picker";
const GAME_LIST_CLASS = "hangul-ime-game-list";
const PICKER_CSS = `.${PICKER_CLASS}{width:440px !important;max-width:calc(100vw - 48px) !important;}`
    + `.${GAME_PICKER_CLASS}{max-height:100% !important;min-height:0 !important;}`
    + `.${GAME_PICKER_CLASS} > *,.${GAME_PICKER_CLASS} form{min-height:0 !important;}`
    + `.${GAME_LIST_CLASS}{flex:1 1 auto;min-height:0;overflow-y:auto;}`;
function stylePicker() {
    for (const target of steamDocuments()) {
        if (target.getElementById(PICKER_STYLE_ID))
            continue;
        const style = target.createElement("style");
        style.id = PICKER_STYLE_ID;
        style.textContent = PICKER_CSS;
        target.head.appendChild(style);
    }
}
function removePickerStyle() {
    for (const target of steamDocuments())
        target.getElementById(PICKER_STYLE_ID)?.remove();
}
const PICKER_BUTTON = { padding: "8px 12px", minWidth: 0, width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" };
// Each choice with what it does, the one in use marked and focused first.
function ChoicePicker({ closeModal, title, choices, selected, onPick }) {
    SP_REACT.useEffect(markModalShown, []);
    // A second check inside the picker, from when it is drawn: an early press that
    // gets past the page-level guard still picks nothing.
    const drawnAt = SP_REACT.useRef(0);
    SP_REACT.useLayoutEffect(() => {
        drawnAt.current = Date.now();
    }, []);
    const close = () => {
        noteModalClosed();
        closeModal();
    };
    const pick = (choice) => {
        if (Date.now() - drawnAt.current < OPEN_ECHO_MS)
            return;
        close();
        if (choice !== selected)
            onPick(choice);
    };
    return h(DFL.ModalRoot, { className: PICKER_CLASS, closeModal: close, onCancel: close }, h("div", { style: { fontSize: "20px", fontWeight: "bold", marginBottom: "8px" } }, title), h(DFL.Focusable, { "flow-children": "column", style: { display: "flex", flexDirection: "column", gap: "4px" } }, ...choices.map((choice) => h(DFL.DialogButton, {
        key: choice.data,
        style: { padding: "8px 12px", minWidth: 0, width: "100%", textAlign: "left" },
        autoFocus: choice.data === selected,
        onClick: () => pick(choice.data),
    }, 
    // The mark has a place of its own on every choice, so the names line up.
    h("div", { style: { display: "flex", alignItems: "baseline" } }, h("span", { style: { width: PICKER_MARK_WIDTH, flexShrink: 0, color: STATUS_ON_COLOR } }, choice.data === selected ? "✓" : ""), h("span", null, choice.label)), ...choice.about.map((line) => h("div", { key: line, style: { paddingLeft: PICKER_MARK_WIDTH, fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a" } }, line))))));
}
// The library's Proton games not registered yet, to add one without running it;
// guarded as the method picker is.
function AddGamePicker({ closeModal, registered, onPick }) {
    SP_REACT.useEffect(markModalShown, []);
    const drawnAt = SP_REACT.useRef(0);
    SP_REACT.useLayoutEffect(() => {
        drawnAt.current = Date.now();
    }, []);
    const [games, setGames] = SP_REACT.useState(null);
    SP_REACT.useEffect(() => {
        let open = true;
        protonGames(registered).then((found) => { if (open)
            setGames(found); }, () => { if (open)
            setGames([]); });
        return () => { open = false; };
    }, []);
    const close = () => {
        noteModalClosed();
        closeModal();
    };
    const pick = (game) => {
        if (Date.now() - drawnAt.current < OPEN_ECHO_MS)
            return;
        close();
        onPick(game);
    };
    const note = (text) => h("div", { style: { fontSize: "14px", color: "#8b929a", padding: "8px 0" } }, text);
    return h(DFL.ModalRoot, { className: `${PICKER_CLASS} ${GAME_PICKER_CLASS}`, closeModal: close, onCancel: close }, h("div", { style: { fontSize: "20px", fontWeight: "bold", marginBottom: "4px" } }, "게임 추가"), h("div", { style: { fontSize: "12px", color: "#8b929a", marginBottom: "8px" } }, "Proton으로 실행하는 게임만 보여요."), games === null ? note("불러오는 중…")
        : games.length === 0 ? note("추가할 Proton 게임이 없어요.")
            : h(DFL.Focusable, { className: GAME_LIST_CLASS, "flow-children": "column", style: { display: "flex", flexDirection: "column", gap: "4px" } }, ...games.map((game, index) => h(DFL.DialogButton, {
                key: game.appid,
                style: { padding: "8px 12px", minWidth: 0, width: "100%", textAlign: "left", flexShrink: 0 },
                autoFocus: index === 0,
                onClick: () => pick(game),
            }, game.name))));
}
function sendMethod(game) {
    if (game?.paste)
        return "paste";
    return game?.direct ? "direct" : "ime";
}
function noteRow(...lines) {
    return h(DFL.PanelSectionRow, null, h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a" } }, ...lines.map((line) => h("div", { key: line }, line))));
}
// A setting in milliseconds, with - and + buttons on each side of its value.
function MillisecondsStepper({ title, value, min, max, step, inUse, onChange }) {
    const known = typeof value === "number";
    const button = (label, next) => {
        const target = Math.min(max, Math.max(min, next));
        return h(DFL.DialogButton, {
            disabled: !inUse || !known || target === value,
            onClick: () => onChange(target),
            style: { minWidth: "44px", width: "44px", height: "36px", padding: 0 },
        }, label);
    };
    return [
        h(DFL.PanelSectionRow, { key: "title" }, h(DFL.Field, {
            label: h("span", { style: { whiteSpace: "nowrap" } }, title),
            bottomSeparator: "none",
        })),
        h(DFL.PanelSectionRow, { key: "stepper" }, h(DFL.Focusable, {
            "flow-children": "row",
            style: { display: "flex", alignItems: "center", justifyContent: "center", gap: "8px" },
        }, button("-", value - step), h("div", {
            style: { width: "64px", textAlign: "center", fontSize: "16px", color: inUse ? undefined : "#8b929a" },
        }, known ? `${value} ms` : "..."), button("+", value + step))),
    ];
}
// A toggle with its name and note lines, in its own row.
function ToggleRow({ label, value, disabled, onChange, separator }) {
    return h(DFL.PanelSectionRow, null, h(DFL.Field, { label, bottomSeparator: separator ? "standard" : "none", ...VALUE_COLUMN }, columnValue(h("div", { style: { position: "relative", left: "3px" } }, h(DFL.Toggle, { value, disabled, onChange })))));
}
// A setting chosen from a list in a picker, with what the choice in use does under
// it. A picker over the Quick Access menu hides it, and the panel is taken down and
// built anew once it shows again; Steam then puts focus further down. The new
// button takes it back once the menu shows.
function PickerRow({ title, choices, selected, disabled, onPick }) {
    const chosen = choices.find((choice) => choice.data === selected) ?? choices[0];
    const pickerButton = SP_REACT.useRef(null);
    SP_REACT.useEffect(() => {
        if (!pickerJustClosed() || pickerOpenedFor !== title)
            return undefined;
        pickerOpenedAt = 0;
        return focusOnceShown(pickerButton.current);
    }, []);
    const openPicker = () => {
        if (modalEchoed(Date.now()))
            return;
        stylePicker();
        pickerOpenedAt = Date.now();
        pickerOpenedFor = title;
        pickerScrollTop = findScroller(pickerButton.current)?.scrollTop ?? null;
        guardOpenEcho();
        DFL.showModal(h(ChoicePicker, {
            title,
            choices,
            selected: chosen.data,
            onPick: (choice) => onPick(choice),
        }));
    };
    return h(SP_REACT.Fragment, null, h(DFL.PanelSectionRow, { key: "picker" }, h(DFL.Field, {
        label: title,
        childrenLayout: "below",
        childrenContainerWidth: "max",
        bottomSeparator: "none",
    }, h("div", { ref: pickerButton, style: { width: "100%" } }, h(DFL.DialogButton, {
        style: PICKER_BUTTON,
        disabled,
        onClick: openPicker,
    }, h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 } }, chosen.label), h("span", { style: { flexShrink: 0, opacity: 0.7 } }, h(Chevron, { up: false })))))), 
    // What the chosen one does, and when it suits.
    h(SP_REACT.Fragment, { key: `about-${chosen.data}` }, noteRow(...chosen.about)));
}
// How the focused game gets the composition. Typing it as text and pasting are
// toggles that exclude each other; with both off, the IME is used. The settings of
// each show only while it is on.
function SendMethodRows({ state, game, isEnabled, onMethodChange, onHoldChange, onEraseTextChange, onPasteGapChange, onPasteModeChange, onPastePreviewChange, onImeWakeChange, onWakeWaitChange, onEnterCommitChange }) {
    const method = sendMethod(game);
    const direct = method === "direct";
    const paste = method === "paste";
    // Only Backspace keys are held: with Backspace sent as a character, the time
    // does nothing.
    const holdInUse = !game?.erase_text;
    const directSettings = direct ? [
        ...MillisecondsStepper({
            title: "백스페이스 누름 시간",
            value: state?.backspace_hold_ms,
            min: BACKSPACE_HOLD_MIN_MS,
            max: BACKSPACE_HOLD_MAX_MS,
            step: BACKSPACE_HOLD_STEP_MS,
            inUse: holdInUse,
            onChange: onHoldChange,
        }),
        ClosingNote("글자가 꼬이거나 지워지지 않으면 늘려주세요.", "FPS가 낮은 게임에서는 늘려주세요.", `(기본값 ${BACKSPACE_HOLD_DEFAULT_MS}ms, 30FPS 기준)`),
        h(ToggleRow, {
            label: labelWithNote("지연 시간 줄이기", "백스페이스를 누르지 않고 문자로 보내요.", "글자가 쌓이거나 □가 보이면 꺼주세요."),
            value: Boolean(game?.erase_text),
            onChange: onEraseTextChange,
            separator: true,
        }),
    ] : [];
    const mode = pasteMode(game);
    const pasteSettings = paste ? [
        h(PickerRow, {
            key: "pasteMode",
            title: "붙여넣기 단위",
            choices: PASTE_MODE_CHOICES,
            selected: mode,
            disabled: !isEnabled,
            onPick: onPasteModeChange,
        }),
        ...(mode === "char" ? [h(ToggleRow, {
                key: "pastePreview",
                label: labelWithNote("조합 중 글자 표시", "완성 전 글자를 입력줄에 보여 줘요."),
                value: Boolean(game?.paste_preview),
                disabled: !isEnabled,
                onChange: onPastePreviewChange,
                separator: true,
            })] : []),
        ...MillisecondsStepper({
            title: "붙여넣기 간격",
            value: state?.paste_gap_ms,
            min: PASTE_GAP_MIN_MS,
            max: PASTE_GAP_MAX_MS,
            step: PASTE_GAP_STEP_MS,
            inUse: true,
            onChange: onPasteGapChange,
        }),
        ClosingNote("글자가 빠지면 늘려주세요.", "FPS가 낮은 게임에서는 늘려주세요.", `(기본값 ${PASTE_GAP_DEFAULT_MS}ms, 30FPS 기준)`),
    ] : [];
    // Only the IME's text can be taken in the same frame as Enter: typed or pasted
    // text goes out before it in turn.
    const imeSettings = method === "ime" ? [
        h(ToggleRow, {
            label: labelWithNote("Enter 전 글자 확정", "Enter를 누르면 마지막 글자가 빠지는", "게임에서 켜주세요."),
            value: Boolean(game?.enter_commit),
            disabled: !isEnabled,
            onChange: onEnterCommitChange,
            separator: true,
        }),
    ] : [];
    // A paste presses keys of its own, so it needs no waking.
    const imeWake = Boolean(game?.ime_wake);
    const wakeSettings = [
        h(ToggleRow, {
            label: labelWithNote("Enter 후 IME 깨우기", "입력창을 다시 열면 한글이 안 들어가는", "게임에서 켜주세요."),
            value: imeWake,
            disabled: !isEnabled,
            onChange: onImeWakeChange,
            separator: !imeWake,
        }),
        ...(imeWake ? [
            ...MillisecondsStepper({
                title: "Enter 후 입력 대기",
                value: game?.wake_wait_ms,
                min: WAKE_WAIT_MIN_MS,
                max: WAKE_WAIT_MAX_MS,
                step: WAKE_WAIT_STEP_MS,
                inUse: true,
                onChange: onWakeWaitChange,
            }),
            ClosingNote("입력창을 다시 열었을 때", "한글이 입력되지 않으면 늘려주세요.", `(기본값 ${WAKE_WAIT_DEFAULT_MS}ms)`),
        ] : []),
    ];
    return h(SP_REACT.Fragment, null, h(PickerRow, {
        key: "method",
        title: "글자 보내는 방식",
        choices: SEND_METHOD_CHOICES,
        selected: method,
        disabled: !isEnabled,
        onPick: onMethodChange,
    }), 
    // Each group has a place of its own: spread side by side, the steppers' row
    // keys would clash, and React would leave rows behind.
    h(SP_REACT.Fragment, { key: "imeSettings" }, ...imeSettings), h(SP_REACT.Fragment, { key: "directSettings" }, ...directSettings), h(SP_REACT.Fragment, { key: "pasteSettings" }, ...pasteSettings), h(SP_REACT.Fragment, { key: "wakeSettings" }, ...(paste ? [] : wakeSettings)));
}
// The keys that switch between Hangul and English, in the order they show.
const TOGGLE_KEY_LABELS = [
    ["hangul", "한/영 키", "한/영 키"],
    ["right_alt", "오른쪽 Alt", "RAlt"],
    ["shift_space", "Shift + Space", "Shift+Space"],
];
const ALL_TOGGLE_KEYS = TOGGLE_KEY_LABELS.map(([name]) => name);
function chosenToggleKeys(state) {
    return state?.toggle_keys ?? ALL_TOGGLE_KEYS;
}
// The hint beside the 가/A button: the keys that switch, as chosen.
function toggleKeyHint(state) {
    const chosen = chosenToggleKeys(state);
    const names = TOGGLE_KEY_LABELS.filter(([name]) => chosen.includes(name)).map(([, , short]) => short);
    return names.length ? ["전환 키", names.join(", ")] : ["가/A 버튼으로 전환해요."];
}
function ToggleKeySection({ state, onToggleKeyChange }) {
    const chosen = chosenToggleKeys(state);
    return h("div", { style: SECTION_PULLED_UP }, h(DFL.PanelSection, { title: "한/영 전환 키" }, ...TOGGLE_KEY_LABELS.map(([name, label]) => h(ToggleRow, {
        key: name,
        label: h("span", { style: { whiteSpace: "nowrap" } }, label),
        value: chosen.includes(name),
        onChange: (enabled) => onToggleKeyChange(name, enabled),
    })), ClosingNote("꺼 둔 키는 게임에 그대로 들어가요.", "모두 끄면 가/A 버튼이나 지구본 키로 바꿔요.", "Steam 가상 키보드는 한국어·영어 자판을", "함께 두면 지구본 키가 한/영 전환 키가 돼요.")));
}
// How the Steam keyboard's Hangul last came in: grey before any, green the usual
// way, yellow the fallback, where Steam's own composing is read back.
function SteamKeyboardLight({ path }) {
    if (path === "readback")
        return h(StatusLight, { label: "Steam 가상 키보드 (예비)", color: STATUS_WARN_COLOR });
    return h(StatusLight, { label: "Steam 가상 키보드", color: path === "letters" ? STATUS_ON_COLOR : STATUS_IDLE_COLOR });
}
// An arrow for a button that folds rows away: up while they show.
function Chevron({ up }) {
    return h("svg", { viewBox: "0 0 24 24", width: 18, height: 18, style: { display: "block" } }, h("path", { d: up ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6", fill: "none", stroke: "currentColor",
        strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round" }));
}
function AdvancedSections({ state, onPausedChange, onToggleKeyChange }) {
    const [open, setOpen] = SP_REACT.useState(readAdvancedOpen);
    const processes = state?.processes ?? [];
    // Pausing stops the input servers, which a connected game cannot survive: it
    // can crash, or hang as it quits. Only with no such game running.
    const gameConnected = processes.some((process) => process.has_xim_option);
    // A game that ran through the pause lost the input server and has to start again.
    const resumedInGame = Object.values(state?.restart_games ?? {}).includes("resumed");
    const onToggle = () => {
        saveAdvancedOpen(!open);
        setOpen(!open);
    };
    const toggle = h("div", { key: "toggle", style: { marginTop: "-24px" } }, h(DFL.PanelSection, null, h(DFL.PanelSectionRow, null, h(DFL.ButtonItem, { layout: "below", bottomSeparator: open ? "none" : "standard", onClick: onToggle }, h("div", { style: { display: "flex", alignItems: "center", justifyContent: "center", gap: "6px" } }, "고급", h(Chevron, { up: open }))))));
    if (!open)
        return toggle;
    return [
        toggle,
        h("div", { key: "status", style: SECTION_UNDER_BUTTON }, h(DFL.PanelSection, { title: "상태" }, h(DFL.PanelSectionRow, null, h("div", { style: { display: "flex", gap: "20px", fontSize: "14px" } }, h(StatusLight, { label: "입력 서버", on: Boolean(state?.xim_running) }), h(SteamKeyboardLight, { path: state?.steam_keyboard_path }))), h(DFL.PanelSectionRow, null, h(DFL.Field, {
            label: labelWithNote("일시 중지", "입력 서버와 포커스 감지를 꺼요.", resumedInGame ? "해제했으니 게임을 다시 실행해 주세요." : "게임을 끈 상태에서만 켤 수 있어요."),
            ...VALUE_COLUMN,
        }, columnValue(h("div", { style: { position: "relative", left: "3px" } }, h(DFL.Toggle, {
            value: Boolean(state?.paused),
            disabled: !state?.paused && gameConnected,
            onChange: onPausedChange,
        }))))))),
        h("div", { key: "localeOption", style: SECTION_PULLED_UP }, h(LocaleOptionSection)),
        h(ToggleKeySection, { key: "toggleKeys", state, onToggleKeyChange }),
        h("div", { key: "processes", style: SECTION_PULLED_UP }, h(DFL.PanelSection, { title: `현재 프로세스 (${processes.length})` }, processes.length === 0
            ? h(DFL.PanelSectionRow, null, h(DFL.Field, { label: h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", color: "#8b929a" } }, "실행 중인 게임 프로세스가 없어요.") }))
            : processes.map((process) => h(InfoRow, {
                key: process.pid,
                label: process.name,
                value: processStatus(process, state),
            })))),
    ];
}
// The scrolling box around the panel: the Quick Access tab's, shared with Decky.
function findScroller(element) {
    const view = element?.ownerDocument?.defaultView;
    for (let node = element?.parentElement; node && view; node = node.parentElement) {
        const overflow = view.getComputedStyle(node).overflowY;
        if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight)
            return node;
    }
    return null;
}
// Focus on the 이 게임에서 사용 row shows the top of the panel, with the game's name
// and status above it. The row scrolls by itself: Steam's own scroll to a focused
// row would cut a smooth scroll of ours short, or jump past it.
let useRowElement = null;
// Rows at the top of the panel: with focus on one of them, the panel shows its top.
const TOP_ROW_ATTR = "data-hangul-ime-top";
function TopRow(child) {
    return h("div", { [TOP_ROW_ATTR]: "", ref: (element) => { useRowElement = element; } }, h(DFL.Focusable, {
        "flow-children": "column",
        scrollIntoViewWhenChildFocused: "force",
        fnScrollIntoViewHandler: () => {
            findScroller(useRowElement)?.scrollTo({ top: 0, behavior: "smooth" });
            return true;
        },
    }, child));
}
// Decky's plugin list and a plugin's page share the Quick Access tab's scroller, so
// the page opened as far down as the list had been scrolled to reach it. Back to
// the top as it opens, unless Steam has put focus on a row further down. Once is
// enough: the panel is drawn in full from its last state, and nothing scrolled it
// again afterwards (measured 2026-11-19, four opens).
let panelTop = null;
function resetPanelScroll() {
    const timer = setTimeout(() => {
        const focused = panelTop?.querySelector(".gpfocus");
        if (focused && !focused.closest(`[${TOP_ROW_ATTR}]`))
            return;
        const scroller = findScroller(panelTop);
        if (scroller)
            scroller.scrollTop = 0;
    }, 0);
    return () => clearTimeout(timer);
}
// B that closed the picker, echoed to the panel as it shows: dropped, the way a
// Focusable that handles B would. Caught on a plain element: one more navigation
// node around the panel would change where Steam puts focus back.
function dropEchoedBack(event) {
    if (Date.now() - panelShownAt >= BACK_ECHO_MS)
        return;
    event.stopPropagation();
    event.preventDefault();
}
function App() {
    const [state, setStateHere] = SP_REACT.useState(() => lastPanelState);
    const setState = (next) => {
        setLastPanelState(next);
        setStateHere(next);
    };
    const [message, setMessage] = SP_REACT.useState("");
    const [opacityDraft, setOpacityDraft] = SP_REACT.useState(null);
    const app = DFL.Router.MainRunningApp;
    const appId = app?.appid ? String(app.appid) : null;
    const game = appId ? state?.games?.[appId] : null;
    const isEnabled = Boolean(game);
    // Running without the launch option, which the game reads only as it starts:
    // added while it ran, it needs a restart; otherwise the option was lost.
    const restartReason = appId ? state?.restart_games?.[appId] : undefined;
    const needsRestart = Boolean(restartReason);
    const unlinked = isEnabled && !needsRestart && state?.unlinked_game != null && String(state.unlinked_game) === String(appId);
    // Running long enough with no Wine program: not a Proton game, which the input
    // server cannot reach.
    const withoutWine = isEnabled && !needsRestart && !unlinked && Boolean(state) && appId !== null
        && runsWithoutWine(state.processes ?? [], appId, gameStartedAt.get(appId) ?? loadedAt, Date.now());
    SP_REACT.useEffect(() => {
        let active = true;
        const refresh = () => getState()
            .then((next) => { if (active)
            setState(next); })
            .catch((error) => { if (active)
            setMessage(String(error)); });
        refresh();
        const timer = setInterval(refresh, 2000);
        return () => { active = false; clearInterval(timer); };
    }, []);
    // Note when the panel is built or shows again, and drop B echoed to it then.
    SP_REACT.useEffect(() => {
        panelShownAt = Date.now();
        const panel = panelTop;
        const page = panel?.ownerDocument;
        if (!page)
            return undefined;
        const onVisibility = () => {
            if (page.visibilityState === "visible")
                panelShownAt = Date.now();
        };
        page.addEventListener("visibilitychange", onVisibility);
        panel.addEventListener("vgp_oncancel", dropEchoedBack);
        return () => {
            page.removeEventListener("visibilitychange", onVisibility);
            panel.removeEventListener("vgp_oncancel", dropEchoedBack);
        };
    }, []);
    // Built anew after the picker: back to where the panel was scrolled, before it
    // is drawn; the button takes focus back by itself. Opened anew: to the top.
    // Read as the panel is first drawn, before the button's effect clears it.
    const [backFromPicker] = SP_REACT.useState(pickerJustClosed);
    SP_REACT.useLayoutEffect(() => {
        const scroller = findScroller(panelTop);
        if (backFromPicker && scroller && pickerScrollTop !== null)
            scroller.scrollTop = pickerScrollTop;
    }, []);
    SP_REACT.useEffect(() => {
        pickerScrollTop = null;
        return backFromPicker ? undefined : resetPanelScroll();
    }, []);
    const onEnglishOnCloseChange = async (enabled) => {
        setEnglishOnClose(enabled);
        try {
            setState(await setGameSetting(appId, "english_on_close", enabled));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const onKeepKeyboardChange = async (enabled) => {
        setKeepKeyboardOnEnter(enabled);
        try {
            setState(await setKeepKeyboard(enabled));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const opacity = opacityDraft ?? state?.keyboard_opacity ?? KEYBOARD_OPACITY_MAX;
    const onOpacityChange = async (percent) => {
        setOpacityDraft(percent);
        setKeyboardOpacity(percent);
        applyKeyboardOpacity();
        try {
            setState(await setOpacity(percent));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const onOpacityOffOnDesktopChange = async (enabled) => {
        try {
            const next = await setOpacityOffOnDesktop(enabled);
            setState(next);
            followOpacitySettings(next);
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const opacityInUse = opacity < KEYBOARD_OPACITY_MAX;
    const onPausedChange = async (paused) => {
        try {
            setState(await setPaused(paused));
        }
        catch (error) {
            const text = String(error?.message ?? error);
            setMessage(text.includes("game using the input server")
                ? "게임을 끈 뒤에 일시 중지할 수 있어요."
                : `설정하지 못했어요: ${text}`);
        }
    };
    const hangulMode = Boolean(state?.hangul_mode);
    const remotePlay = state?.remote_play != null;
    const onModeButton = async () => {
        setState({ ...state, hangul_mode: !hangulMode });
        modeChosenWhileClosed();
        try {
            // In Remote Play the host gets no keys while this panel is open: its
            // Right Alt goes once the panel closes.
            if (remotePlay)
                toggleHostWhenPanelCloses(panelTop?.ownerDocument);
            setState(await setHangulMode(!hangulMode));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    // Added from the library, not running: the launch option is read as it starts.
    const onAddGame = async (game) => {
        setMessage("");
        try {
            setState(await enableWithLaunchOption({ appid: game.appid, app_type: game.appType }, game.appid));
        }
        catch (error) {
            setMessage(`추가하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const openAddPicker = () => {
        if (modalEchoed(Date.now()))
            return;
        stylePicker();
        guardOpenEcho();
        DFL.showModal(h(AddGamePicker, { registered: new Set(registeredGames(state)), onPick: onAddGame }));
    };
    const onRemove = async (targetId) => {
        setMessage("");
        try {
            const overview = window.appStore?.GetAppOverviewByAppID?.(Number(targetId));
            await applyLaunchOptions({ appid: Number(targetId), app_type: overview?.app_type }, false);
        }
        catch (error) {
            setMessage(`실행 옵션을 빼지 못했어요. 게임 속성에서 XMODIFIERS=@im=hangulbridge를 직접 지워 주세요: ${error?.message ?? error}`);
        }
        try {
            setState(await removeGame(targetId));
        }
        catch (error) {
            setMessage(`제거하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const onBackspaceHoldChange = async (milliseconds) => {
        try {
            setState(await setBackspaceHold(milliseconds));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const onPasteGapChange = async (milliseconds) => {
        try {
            setState(await setPasteGap(milliseconds));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const onWakeWaitChange = async (milliseconds) => {
        try {
            setState(await setWakeWait(appId, milliseconds));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const onToggleKeyChange = async (name, enabled) => {
        try {
            setState(await setToggleKey(name, enabled));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const onMethodChange = async (method) => {
        setMessage("");
        try {
            setState(await setSendMethod(appId, method));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const onPasteModeChange = async (mode) => {
        setMessage("");
        try {
            setState(await setPasteMode(appId, mode));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const onOptionToggle = (option) => async (enabled) => {
        setMessage("");
        try {
            setState(await setGameInput(appId, option, enabled));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const onRestoreLaunchOption = async () => {
        setMessage("");
        try {
            await applyLaunchOptions(app, true);
            setState(await noteLaunchOptionAdded(appId));
        }
        catch (error) {
            setMessage(`복구하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const onUseToggle = async (enabled) => {
        if (modalEchoed(Date.now()))
            return;
        setMessage("");
        // Turned on for a game with no Wine program: asked once more, as it may not
        // be a Proton game (or one only starting).
        if (enabled && !isEnabled && !hasWineProgram(state?.processes ?? [], appId) && !await confirmWithoutWine())
            return;
        try {
            if (enabled && !isEnabled)
                setState(await enableWithLaunchOption(app, appId));
            else {
                if (enabled !== isEnabled)
                    await applyLaunchOptions(app, enabled);
                setState(await setGameEnabled(appId, enabled));
            }
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };
    return h("div", { ref: (element) => { panelTop = element; } }, h(DFL.PanelSection, { title: app?.display_name || "한글 입력" }, remotePlay ? RemotePlayRows({ hangulMode, onModeButton }) : null, remotePlay ? null : needsRestart
        ? h(DFL.PanelSectionRow, null, h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", color: STATUS_WARN_COLOR } }, h("div", null, RESTART_REASONS[restartReason] ?? RESTART_REASONS.server), h("div", null, "게임을 다시 실행해 주세요.")))
        : unlinked
            ? h(DFL.PanelSectionRow, null, h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", color: STATUS_WARN_COLOR } }, h("div", null, "실행 옵션이 적용되지 않았어요."), h("div", null, "복구 후 게임을 다시 실행해 주세요.")))
            : withoutWine
                ? h(DFL.PanelSectionRow, null, h("div", { style: { fontSize: "12px", color: STATUS_WARN_COLOR } }, h("div", null, "Proton(Wine) 프로그램을 찾지 못했어요."), h("div", null, "Proton 게임이 아니면 한글 입력이 제대로 되지 않아요.")))
                : h(DFL.PanelSectionRow, null, h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", color: "#8b929a" } }, statusText(state, isEnabled, app))), !remotePlay && unlinked && h(DFL.PanelSectionRow, null, h("div", { [TOP_ROW_ATTR]: "" }, h(DFL.ButtonItem, { layout: "below", onClick: onRestoreLaunchOption }, "실행 옵션 복구"))), message && h(DFL.PanelSectionRow, null, h("div", { style: { fontSize: "12px" } }, message)), !remotePlay && h(DFL.PanelSectionRow, null, TopRow(h(DFL.Field, {
        label: h("span", { style: { whiteSpace: "nowrap" } }, "이 게임에서 사용"),
        bottomSeparator: isEnabled ? "none" : "standard",
        ...VALUE_COLUMN,
    }, columnValue(h("div", { style: { position: "relative", left: "3px" } }, h(DFL.Toggle, {
        value: isEnabled,
        disabled: !app,
        onChange: onUseToggle,
    })))))), !remotePlay && isEnabled && h(ToggleRow, {
        label: labelWithNote("키보드 닫으면 영문으로", "조작키가 한글로 바뀌지 않게 해요.", "다시 열면 이전 한/영 상태로 돌아가요."),
        value: game?.english_on_close ?? true,
        onChange: onEnglishOnCloseChange,
    }), !remotePlay && isEnabled && h(DFL.PanelSectionRow, null, h("div", { style: { marginTop: "-8px" } }, h(DFL.Field, {
        // As tall as the button beside it, so the text sits at the top.
        label: h("div", { style: { height: "36px", whiteSpace: "nowrap", fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a" } }, ...toggleKeyHint(state).map((line) => h("div", { key: line }, line))),
        ...VALUE_COLUMN,
    }, columnValue(h(DFL.DialogButton, {
        // Off with no game using physical keys in focus: the mode
        // would not change, and the button would only flicker.
        disabled: !game?.physical || !state?.xim_running || !state?.mode_switchable,
        onClick: onModeButton,
        style: { minWidth: "56px", width: "56px", height: "36px", padding: 0, fontSize: "20px" },
    }, hangulMode ? "가" : "A"))))), !remotePlay && isEnabled && h(SendMethodRows, { state, game, isEnabled, ...{
            onMethodChange,
            onHoldChange: onBackspaceHoldChange,
            onEraseTextChange: onOptionToggle("erase_text"),
            onPasteGapChange,
            onPasteModeChange,
            onPastePreviewChange: onOptionToggle("paste_preview"),
            onImeWakeChange: onOptionToggle("ime_wake"),
            onEnterCommitChange: onOptionToggle("enter_commit"),
            onWakeWaitChange,
        } })), h("div", { style: SECTION_PULLED_UP }, h(DFL.PanelSection, { title: "편의 기능" }, h(DFL.PanelSectionRow, null, h(DFL.Field, {
        label: h("span", { style: { whiteSpace: "nowrap" } }, "엔터 눌러도 키보드 유지"),
        bottomSeparator: "none",
        ...VALUE_COLUMN,
    }, columnValue(h("div", { style: { position: "relative", left: "3px" } }, h(DFL.Toggle, {
        value: state?.keep_keyboard_on_enter ?? true,
        onChange: onKeepKeyboardChange,
    }))))), h(DFL.PanelSectionRow, null, h(DFL.SliderField, {
        label: `키보드 불투명도 (${opacity}%)`,
        value: opacity,
        min: KEYBOARD_OPACITY_MIN,
        max: KEYBOARD_OPACITY_MAX,
        step: KEYBOARD_OPACITY_STEP,
        bottomSeparator: opacityInUse ? "none" : "standard",
        onChange: onOpacityChange,
    })), 
    // Only while the keyboard is see-through, which is when it matters.
    opacityInUse && h(ToggleRow, {
        label: labelWithNote("데스크톱 모드에서 끄기", "키보드 불투명도를 게임 모드에만 적용해요."),
        value: Boolean(state?.opacity_off_on_desktop),
        onChange: onOpacityOffOnDesktopChange,
        // The line above the 고급 button, as the slider draws when this is hidden.
        separator: true,
    }))), h(AdvancedSections, {
        state,
        onPausedChange,
        onToggleKeyChange,
    }), h(GameSection, { state, runningAppId: appId, onRemove, onAdd: openAddPicker }));
}
// A game turned on: the launch option added, then the game registered. If the backend
// does not take it, the option added here is taken out again, so that the game is not
// left starting with the input method of a plugin that does not serve it; one that
// was there before is left. The error still goes to the panel.
async function enableWithLaunchOption(app, appId) {
    const added = await applyLaunchOptions(app, true);
    try {
        return await setGameEnabled(String(appId), true);
    }
    catch (error) {
        if (added)
            await applyLaunchOptions(app, false).catch(() => { });
        throw error;
    }
}
// Asked as a game with no Wine program is turned on: true to go on. Guarded as the
// picker is, as it opens (guardOpenEcho) and as it closes (modalEchoed); an answer
// that comes too soon after it appeared is the A that opened it, and turns nothing
// on.
function confirmWithoutWine() {
    return new Promise((resolve) => {
        const answer = (yes) => () => {
            noteModalClosed();
            resolve(yes && Date.now() - modalShownAt >= OPEN_ECHO_MS);
        };
        guardOpenEcho();
        DFL.showModal(h(DFL.ConfirmModal, {
            strTitle: "Proton 게임이 아닐 수 있어요",
            strDescription: "이 게임에서 Proton(Wine) 프로그램을 찾지 못했어요. Proton 게임이 아니면(Linux 게임, Flatpak 앱 등) 한글 입력이 제대로 되지 않을 수 있어요. 그래도 사용할까요?",
            strOKButtonText: "사용",
            strCancelButtonText: "취소",
            onOK: answer(true),
            onCancel: answer(false),
        }));
    });
}

// The plugin as Decky loads it: what starts and stops with it, and the account
// reporting that has to happen once.
let accountReporting = false;
let accountTimer = null; // a timer handle, or null before it starts
// Tell the backend whose games to use. Changing account restarts Steam and this
// plugin with it, so this is needed only until it has worked once. The older shared list goes by launch options,
// which each account keeps for itself: a game with the option is that account's.
async function reportAccount() {
    const account = window.App?.m_CurrentUser?.strSteamID;
    if (!isLoggedInSteamId(account) || accountReporting)
        return;
    accountReporting = true;
    try {
        const unclaimed = await setAccount(account);
        const options = await Promise.all(unclaimed.map((app) => readLaunchOptions(Number(app), Number(app) >= FIRST_SHORTCUT_APP_ID)));
        const claimed = unclaimed.filter((_, index) => XIM_OPTION_SET.test(options[index]));
        if (claimed.length)
            await claimGames(claimed);
        clearInterval(accountTimer);
    }
    catch {
        accountReporting = false; // the timer tries again
    }
}
function restoreKeyboardLook() {
    unwatchKeyboards();
    hideHangul();
    restoreHostToggleKeys();
    unpatchKeyboardClasses();
    for (const keyboard of keyboards)
        keyboard.forceUpdate?.();
    keyboards.clear();
}
var index = definePlugin(() => {
    resetKeyboardClasses();
    loadConvenienceSettings();
    const stopSteamEvents = followSteamEvents();
    // Loaded again, as after Steam restarts: the backend may be waiting for a wake.
    notifyChange().catch(() => { });
    onKeyboardShown(keyboardShowing);
    onKeyboardHidden(fitPages);
    patchKeyboards();
    const timer = setInterval(patchKeyboards, 3000);
    const keyboardTimer = setInterval(followKeyboardMode, KEYBOARD_MODE_POLL_MS);
    const batchTextTimer = setInterval(followBatchText, BATCH_TEXT_POLL_MS);
    const stopListening = [
        listen(KEYBOARD_MODE_EVENT, keyboardModeTold),
        listen(BATCH_TEXT_EVENT, (seq) => batchTextTold(seq)),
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
            for (const stop of stopListening)
                stop();
            clearInterval(accountTimer);
            restoreKeyboardLook();
            restoreKeyboards();
            removeKeyboardOpacity();
        },
    };
});

export { index as default };
//# sourceMappingURL=index.js.map
