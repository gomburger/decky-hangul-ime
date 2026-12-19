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
// - @decky/ui's Router.MainRunningApp (the game tab, panel.ts): no app, and the
//   panel shows no running game, only the registered ones to choose from.
//
// SteamClient
// - Apps.RegisterForAppDetails, Set(Shortcut|App)LaunchOptions (readLaunchOptions,
//   applyLaunchOptions, applyLocaleOption): no answer in 5 s, and the panel says the options could
//   not be read. Not told of a game's options (followLaunchOption), the panel shows
//   no button to put the option back for a game that does not run.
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
// - The keyboard's settings, the export with GetKeyboardLayoutSettings, searched for
//   with findModule (keyboardLayouts): not found, or its selectedLayouts and
//   currentLayout gone, the globe key goes between Hangul and English, looking at the
//   layout until it shows, however many there are (readLayouts in keyboard.ts).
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
// - Its setState({ standardLayout }) as the globe key changes the layout: what the
//   mode follows (noteLayoutChange, keyboard.ts). Not called so, the mode goes with the
//   layout as it shows, a moment later (lookAfterGlobe), and the panel's light for the
//   Steam keyboard turns yellow.
// - Its state: standardLayout.name and .layout, layoutState, toggleStates (layoutName,
//   hangulShowing, typeLetter, followLayout, all in keyboard.ts). No fallback of its own: renamed,
//   the layout is not followed and Hangul is not seen as showing. Look here when
//   the keyboard opens on the wrong layout.
// - Its context, the IBus input context its TypeKeyInternal types through, read before
//   it first waits: without it, Steam types the letter itself (typeAsShown, keyboard.ts).
//   Kept elsewhere, an English layout may type Hangul after the globe key is pressed
//   quickly, as without the plugin.
// - The input row's hook, found by its state's shape (findInputRowHook;
//   isInputRowState in pure.ts): not found, the backend is told (setBatchRowMissing), and
//   the Steam keyboard's text is pasted as it is typed rather than held.
// - SP_REACTDOM.flushSync (drawNow, as the input row is put back in batch-row.ts):
//   without it, the row put back shows a frame later, and flickers.
// - The panel's navigation node, TakeFocus (takeSteamFocus): else a browser focus.
// - A tab's navigation node, which its Focusable hands down as a React context, and
//   its BTakeFocus (takeTabFocus): else takeSteamFocus.
//
// The panel's tabs (tabs.ts)
// - SteamUIStore.GamepadUIAudio.PlayNavSound (playTabSound): L1 and R1 change the
//   panel's tab in silence.
// - The vgp_onbuttondown DOM event on the panel's element (useTab in tabs.ts): L1 and
//   R1 do not change its tab; focus on a tab still does.
// - /steaminputglyphs/sd_l1.svg and sd_r1.svg on steamloopback.host (BumperGlyph in
//   tabs.ts): L1 and R1 beside the tabs show by name.
// - The Quick Access scroller, found by its overflow style, and its
//   scroll-padding-top (usePinnedTabs in tabs.ts): not found, the tabs scroll away
//   with the panel, their names unfolded.
// - appStore.GetAppOverviewByAppID's display_name and rt_last_time_played (gameName,
//   gameLastPlayed in panel.ts; the game tab's picker): no name, the app's id shows;
//   no time, the registered games are listed by name. Its app_type (steamAppOf in
//   panel.ts): none, and a non-Steam game's launch options are read and set
//   through the calls for a Steam game's, which may not reach them.
import { findModule } from "@decky/ui";
import { noteHostToggle, notifyChange } from "./backend";
import { addOption, gameChoices, isInputRowState, isProtonTool, nextClassSearchAt, removeOption, withLocaleOption } from "./pure";
import type { GameChoice, LibraryApp } from "./pure";
import { SHORTCUT_APP_TYPE, keepKeyboardOnEnter, setKeepKeyboardOnEnter } from "./shared";

// Steam's own objects have no published types. These names say what each is; each
// is any, as nothing here can check what Steam hands over.
export type SteamKeyboard = any;  // the keyboard component: TypeKeyInternal, state, props
export type KeyboardManager = any;  // a window's VirtualKeyboardManager
export type InputRowHook = any;  // the input row's state hook in React's fiber
// The hook, and the same hook in the fiber's other copy (React keeps the one drawn
// and the one drawn next): either may be the one on the screen.
export interface InputRow {
    hook: InputRowHook;
    alternate: InputRowHook | null;
}
export type SteamApp = any;  // an app, as @decky/ui's Router.MainRunningApp gives it

// Steam closes its keyboard on Enter through this flag on each window's keyboard
// manager, and sets the flag for single-line text. While the setting is on, the flag
// reads as false everywhere, so the keyboard stays open for the next line.
export const keptOpen = new Set<KeyboardManager>();

export function keepKeyboardOpen(manager: KeyboardManager) {
    if (!manager || keptOpen.has(manager)) return;
    let stored = Boolean(manager.m_bDismissOnEnter);
    Object.defineProperty(manager, "m_bDismissOnEnter", {
        configurable: true,
        get() {
            return keepKeyboardOnEnter ? false : stored;
        },
        set(value: boolean) {
            stored = value;
        },
    });
    keptOpen.add(manager);
}

export function restoreKeyboards() {
    for (const manager of keptOpen) {
        setKeepKeyboardOnEnter(false);
        const stored = manager.m_bDismissOnEnter;
        delete manager.m_bDismissOnEnter;
        manager.m_bDismissOnEnter = stored;
    }
    keptOpen.clear();
}

// The layouts chosen in Steam's keyboard settings, by Steam's numbers; null where they
// cannot be read. As Steam does, the one in use counts though it is not among those
// chosen. What holds them is searched for once, through every module.
let keyboardSettings: any = null;

export function keyboardLayouts(): number[] | null {
    try {
        if (!keyboardSettings) findModule((module: any) => {
            for (const name of Object.keys(module ?? {})) {
                try {
                    if (typeof module[name]?.GetKeyboardLayoutSettings !== "function") continue;
                    keyboardSettings = module[name];
                    return true;
                }
                catch {
                    /* an export that cannot be read is not the one */
                }
            }
            return false;
        });
        const { selectedLayouts, currentLayout } = keyboardSettings.GetKeyboardLayoutSettings();
        const chosen: number[] = Array.from(selectedLayouts);
        return chosen.length ? [...new Set([...chosen, currentLayout])] : [];
    }
    catch {
        return null;
    }
}

// The keyboard's style classes are hashed and change with Steam updates, so they
// are looked up rather than written down. findModule stops at the first match, and
// several modules define the class, so the search never reports one.
// The search goes through every module, so one that finds nothing, as after a
// Steam update renames the class, is not run again every few seconds: each miss
// waits longer before the next, and after the last one the search waits for the
// plugin to load again, which it does as Steam's interface does.
export let keyboardClasses: string[] | null = null;
export let keyboardClassMisses = 0;
export let keyboardClassRetryAt = 0;

export function resetKeyboardClasses() {
    keyboardClasses = null;
    keyboardClassMisses = 0;
    keyboardClassRetryAt = 0;
    keyboardClassesLearned = false;
    keyboardBackdropHolders = [];
}

export function findKeyboardClasses(): string[] {
    if (keyboardClasses?.length) return keyboardClasses;
    if (keyboardClasses && Date.now() < keyboardClassRetryAt) return keyboardClasses;
    const found = new Set<string>();
    try {
        findModule((module: any) => {
            if (module && typeof module === "object") {
                if (typeof module.VirtualKeyboardContainer === "string") found.add(module.VirtualKeyboardContainer);
                if (typeof module.ModalVirtualKeyboardContainer === "string") found.add(module.ModalVirtualKeyboardContainer);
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
export const KEYBOARD_NAV_ID = "virtual keyboard";
export let keyboardClassesLearned = false;
export let keyboardBackdropHolders: string[] = [];
export const keyboardDivsLookedAt = new WeakSet<Element>();

// Whether anything new was learned from this keyboard; each one looked at once.
export function learnFromKeyboard(keyboard: SteamKeyboard): boolean {
    const inner: Element | undefined = keyboard?.m_keyboardDiv;
    if (!inner || keyboardDivsLookedAt.has(inner)) return false;
    keyboardDivsLookedAt.add(inner);
    const frame = keyboardFrame(inner);
    if (!frame) return false;
    const classes = learnKeyboardClasses(frame, inner);
    const backdrop = learnKeyboardBackdrop(frame);
    return classes || backdrop;
}

export function keyboardFrame(inner: Element): Element | null {
    for (let element = inner.parentElement; element; element = element.parentElement) {
        if (madeUnderNavId(element, KEYBOARD_NAV_ID)) return element;
    }
    return null;
}

export function learnKeyboardClasses(frame: Element, inner: Element): boolean {
    if (findKeyboardClasses().length > 0 && !keyboardClassesLearned) return false;
    const innerClasses = new Set(Array.from(inner.classList ?? []));
    const known = keyboardClasses ?? [];
    const learned = Array.from(frame.classList).filter((name) => !innerClasses.has(name) && !known.includes(name));
    if (learned.length === 0) return false;
    keyboardClasses = [...known, ...learned];
    keyboardClassesLearned = true;
    return true;
}

export function learnKeyboardBackdrop(frame: Element): boolean {
    const holder = frame.parentElement;
    const view = frame.ownerDocument?.defaultView;
    const name = holder?.classList?.[0];
    if (!holder || !view || !name || keyboardBackdropHolders.includes(name)) return false;
    const blurred = (element: Element) => !["", "none"].includes(view.getComputedStyle(element).backdropFilter ?? "");
    const others = Array.from(holder.children).filter((element) => element !== frame);
    if (others.length === 0 || !others.every(blurred)) return false;
    keyboardBackdropHolders = [...keyboardBackdropHolders, name];
    return true;
}

// Over Steam's pages, where the opacity style lays the keyboard's holder over the
// page's foot (opacityCss), the element with focus in its window and where it and
// the keyboard are: the foot of the element, and the keyboard's top as the holder's
// foot less the frame's height, which a sliding frame keeps as it moves. The element
// is a text field of Steam's own, or what holds a web page, as the store's, whose
// own field has the keys: Steam fits that page above the keyboard only as it shrinks
// its own, and lays the page over the keyboard otherwise. Null where the keyboard is
// not in a holder learned, nothing there has focus, or the frame has no height yet.
export interface FieldBelowKeyboard {
    page: Document;
    field: HTMLElement;
    textField: boolean;
    fieldBottom: number;
    keyboardTop: number;
}

export function measureFieldBelowKeyboard(keyboard: SteamKeyboard): FieldBelowKeyboard | null {
    const inner: Element | undefined = keyboard?.m_keyboardDiv;
    const frame = inner?.isConnected ? keyboardFrame(inner) as HTMLElement | null : null;
    const holder = frame?.parentElement;
    const page = frame?.ownerDocument;
    if (!frame || !holder || !page || !keyboardBackdropHolders.includes(holder.classList?.[0])) return null;
    const field = page.activeElement as HTMLElement | null;
    if (!field) return null;
    const height = frame.offsetHeight;
    if (!height) return null;
    return {
        page,
        field,
        textField: Boolean(field.isContentEditable || ["INPUT", "TEXTAREA"].includes(field.tagName)),
        fieldBottom: field.getBoundingClientRect().bottom,
        keyboardTop: holder.getBoundingClientRect().bottom - height,
    };
}

// Whether a component between this element and the element above it has the navID.
export function madeUnderNavId(element: Element, navId: string): boolean {
    const fiberKey = Object.keys(element).find((key) => key.startsWith("__reactFiber$"));
    const own = fiberKey ? (element as any)[fiberKey] : null;
    for (let fiber = own; fiber; fiber = fiber.return) {
        if (fiber !== own && typeof fiber.type === "string") return false;
        if (fiber.memoizedProps?.navID === navId) return true;
    }
    return false;
}

export function steamDocuments() {
    const documents = new Set([document]);
    window.SteamUIStore?.WindowStore?.SteamUIWindows?.forEach((steamWindow: any) => {
        const windowDocument = steamWindow.BrowserWindow?.document;
        if (windowDocument) documents.add(windowDocument);
    });
    return documents;
}

export function reactInstanceWithMethod(element: Element, method: string): SteamKeyboard | null {
    const fiberKey = Object.keys(element).find((key) => key.startsWith("__reactFiber$"));
    for (let fiber = fiberKey ? (element as any)[fiberKey] : null; fiber; fiber = fiber.return) {
        if (typeof fiber.stateNode?.[method] === "function") return fiber.stateNode;
    }
    return null;
}

// Whether the keyboard types into the game. Typing into the game, Steam still sets
// a keyboard target, but one with no settings, and no text field has focus; a text
// field of Steam's own, as in the overlay's chat or browser, brings settings of its
// own, or has focus.
export function typingIntoGame(keyboard: SteamKeyboard): boolean {
    const manager = keyboard.props?.VirtualKeyboardManager;
    if (!manager || manager.m_fnVROnTextEnteredOverride) return false;
    const props = manager.m_ActiveElementProps;
    if (props && Object.keys(props).length > 0) return false;
    for (const target of steamDocuments()) {
        const focused = target.hasFocus?.() ? target.activeElement as HTMLElement | null : null;
        if (focused && (focused.isContentEditable || ["INPUT", "TEXTAREA"].includes(focused.tagName))) return false;
    }
    return true;
}

// Whether the keyboard is open. Switching its layout while closed would open it.
export function keyboardShown(keyboard: SteamKeyboard): boolean {
    const showing = keyboard.props?.VirtualKeyboardManager?.IsShowingVirtualKeyboard;
    if (showing && "Value" in showing) return Boolean(showing.Value);
    const root = keyboard.m_keyboardDiv;
    return Boolean(root?.isConnected && root.getClientRects().length > 0);
}

export function sendLetter(keyboard: SteamKeyboard, letter: string, shift: boolean) {
    keyboard.props.VirtualKeyboardManager.HandleVirtualKeyDown(shift ? letter.toUpperCase() : letter, shift);
}

// Remote Play: the host PC composes Hangul in its own IME, which Right Alt switches
// (Steam has no Hangul key to send). Its state cannot be read from here. While
// keys are typed fast the switch can be lost on the way: the stream carries this
// keyboard's keys apart from Right Alt, and one landing on the other makes it a
// modifier (measured; no wait here could keep them apart). The key watch sees this
// Right Alt come back as if from a physical keyboard, so it is told first.
export const HOST_TOGGLE_KEY = 104;  // Right Alt, in Steam's keyboard key list
export const HOST_TOGGLE_HOLD_MS = 50;

// One after another: pressed again quickly, the next would otherwise go down
// before the last is let go, as the backend's answer and a busy Steam move them
// apart, and two presses would come as one held key (measured with the globe key).
// The backend is waited for a little only, so one call never holds the rest back.
export const HOST_TOGGLE_NOTE_WAIT_MS = 200;
export let hostToggles: Promise<void> = Promise.resolve();

export function sendHostToggle() {
    hostToggles = hostToggles.then(pressHostToggle);
    return hostToggles;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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
        return;  // Steam changed: the layout switches all the same
    }
    await wait(HOST_TOGGLE_HOLD_MS);
    try {
        SteamClient.Input.ControllerKeyboardSetKeyState(HOST_TOGGLE_KEY, false);
    }
    catch {
        /* as above */
    }
}

export const keyboardShowWatches = new Map<KeyboardManager, { Unsubscribe?: () => void } | null>();  // keyboard manager -> its subscription, or null

// Steam tells as its keyboard opens, sooner than the next look finds it. Without
// that, as in a Steam that no longer tells it, the looks alone find it.
// What to do as a keyboard opens, and closes: told by the modules that keep the
// keyboard, as this one imports none of the plugin's own behaviour.
export let keyboardShownHandler = () => {};
export let keyboardHiddenHandler = () => {};

export function onKeyboardShown(handler: () => void) {
    keyboardShownHandler = handler;
}

export function onKeyboardHidden(handler: () => void) {
    keyboardHiddenHandler = handler;
}

export function watchKeyboardShown(manager: KeyboardManager) {
    if (!manager || keyboardShowWatches.has(manager)) return;
    let subscription = null;
    try {
        subscription = manager.IsShowingVirtualKeyboard?.Subscribe?.((shown: boolean) => {
            if (shown) keyboardShownHandler();
            else keyboardHiddenHandler();
        }) ?? null;
    }
    catch {
        /* the looks find it */
    }
    keyboardShowWatches.set(manager, subscription);
}

export function unwatchKeyboardShown() {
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
export function findInputRowHook(keyboard: SteamKeyboard): InputRow | null {
    const stack: any[] = [keyboard._reactInternals?.child];
    while (stack.length) {
        const fiber = stack.pop();
        if (!fiber) continue;
        stack.push(fiber.sibling, fiber.child);
        let hook = fiber.memoizedState;
        if (!hook || typeof hook !== "object" || !("queue" in hook)) continue;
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
export function setInputRow(row: InputRow | null, text: string) {
    if (!row?.hook?.memoizedState || inputRowHas(row, text)) return;
    row.hook.queue.dispatch({ strText: text, nCursorPos: text.length, bVisible: text !== "" });
}

export function inputRowHas(row: InputRow, text: string) {
    const has = (hook: InputRowHook | null) => !hook || (hook.memoizedState?.strText === text && hook.memoizedState?.bVisible === (text !== ""));
    return has(row.hook) && has(row.alternate);
}

// Has React draw what change makes at once, before the page is painted, rather
// than at its next turn.
export function drawNow(change: () => void) {
    const flushSync = (window as any).SP_REACTDOM?.flushSync;
    if (typeof flushSync !== "function") {
        change();
        return;
    }
    try {
        flushSync(change);
    }
    catch {
        change();  // not while React draws: at its next turn, as without it
    }
}

// Steam keeps the row's text to a third of the width, cut off at the start so that
// the end shows. The cut stays, at the full width.
export function widenInputRow(keyboard: SteamKeyboard) {
    const text = keyboard.m_keyboardDiv?.querySelector(".Row_IME")?.firstElementChild;
    if (text && text.style.maxWidth !== "100%") text.style.maxWidth = "100%";
}

// At the top of the screen the keyboard grows downwards as the row comes, and the
// keys move under the finger: there the row stays, empty while nothing is held.
// Asked at each look: Steam's setting says where it is, one of its locations
// ("center-bottom", "center-top"), read as cheaply as it changes. Measuring the
// element instead could force a layout each time, as after a letter (measured up
// to 3.6 ms), so only without the setting.
export function keyboardAtTop(keyboard: SteamKeyboard): boolean {
    const location = keyboard.props?.VirtualKeyboardManager?.KeyboardLocation;
    if (typeof location === "string") return location.includes("top");
    const root = keyboard.m_keyboardDiv;
    const view = root?.ownerDocument?.defaultView;
    if (!root || !view) return false;
    const box = root.getBoundingClientRect();
    return box.height > 0 && box.top + box.height / 2 < view.innerHeight / 2;
}

export function readLaunchOptions(appId: number, isShortcut: boolean): Promise<string> {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            registration?.unregister();
            reject(new Error("실행 옵션을 읽지 못했어요"));
        }, 5000);
        const registration = SteamClient.Apps.RegisterForAppDetails(appId, (details: any) => {
            clearTimeout(timeout);
            setTimeout(() => registration?.unregister(), 0);
            resolve((isShortcut ? details.strShortcutLaunchOptions : details.strLaunchOptions) || "");
        });
    });
}

// Tells whether the game lacks the launch option and can be given it, at first and
// each time its details change, until stopped. Never told where Steam does not answer.
// Of a game not in the library, as a non-Steam one taken out of it, Steam answers with
// no options at all, not even empty ones: nothing to put back there.
export function followLaunchOption(app: SteamApp, tell: (lacking: boolean) => void): () => void {
    try {
        const registration = SteamClient.Apps.RegisterForAppDetails(app.appid, (details: any) => {
            const options = app.app_type === SHORTCUT_APP_TYPE ? details?.strShortcutLaunchOptions : details?.strLaunchOptions;
            tell(typeof options === "string" && addOption(options) !== options);
        });
        return () => registration?.unregister?.();
    }
    catch {
        return () => {};  // Steam changed: the panel goes on without the button
    }
}

// Returns whether the options changed: false where they had it, or did not, already.
export async function applyLaunchOptions(app: SteamApp, enabled: boolean): Promise<boolean> {
    const isShortcut = app.app_type === SHORTCUT_APP_TYPE;
    const current = await readLaunchOptions(app.appid, isShortcut);
    const next = enabled ? addOption(current) : removeOption(current);
    if (next === current) return false;
    if (isShortcut) SteamClient.Apps.SetShortcutLaunchOptions(app.appid, next);
    else SteamClient.Apps.SetAppLaunchOptions(app.appid, next);
    return true;
}

export async function applyLocaleOption(app: SteamApp, enabled: boolean) {
    const isShortcut = app.app_type === SHORTCUT_APP_TYPE;
    const current = await readLaunchOptions(app.appid, isShortcut);
    const next = withLocaleOption(current, enabled);
    if (next === current) return;
    if (isShortcut) SteamClient.Apps.SetShortcutLaunchOptions(app.appid, next);
    else SteamClient.Apps.SetAppLaunchOptions(app.appid, next);
}

// Give focus to what is in an element the way the controller would, through the
// navigation node Steam keeps for it: a browser focus moves the highlight, but not
// where the next press of up or down starts from.
export function takeSteamFocus(element: Element | null | undefined) {
    const target: any = element?.querySelector?.("button, [tabindex]") ?? element;
    if (!target) return;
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

// Focus on one of the panel's tabs, as L1 or R1 shows it: through the node its
// Focusable hands down as a context, found on the element's fibers as a value that
// can take focus. Steam hears of a browser focus only as it changes: where the two
// had come apart, the next tab showed and the focus stayed on the last one (Screen
// Recorder, 2026-12-15).
const FOCUS_FROM_APPLICATION = 2;

export function takeTabFocus(element: Element | null | undefined) {
    const target: any = element;
    if (!target) return;
    const fiberKey = Object.keys(target).find((key) => key.startsWith("__reactFiber$"));
    for (let fiber = fiberKey ? target[fiberKey] : null, level = 0; fiber && level < 30; fiber = fiber.return, level++) {
        const node = fiber.memoizedProps?.value;
        if (typeof node?.BTakeFocus !== "function") continue;
        if (node.BTakeFocus(FOCUS_FROM_APPLICATION)) return;
        break;
    }
    takeSteamFocus(element);
}

// The sound of Steam's own tabs as L1 or R1 changes them, or finds no more that way.
const TAB_SOUND = 20;
const NO_TAB_SOUND = 25;

export function playTabSound(changed: boolean) {
    try {
        window.SteamUIStore?.GamepadUIAudio?.PlayNavSound?.(changed ? TAB_SOUND : NO_TAB_SOUND);
    }
    catch {
        // Steam changed: no sound.
    }
}

// Steam tells when a game or a Remote Play stream starts or ends: the backend looks
// at once, rather than at its next idle look.
// When each game started, as Steam told, and when the plugin loaded, for a game that
// was running already.
export const gameStartedAt = new Map<string, number>();
export const loadedAt = Date.now();

function noteAppLifetime(notification: any) {
    const appId = notification?.unAppID;
    if (appId == null) return;
    if (notification.bRunning) gameStartedAt.set(String(appId), Date.now());
    else gameStartedAt.delete(String(appId));
}

export function followSteamEvents() {
    const wake = () => notifyChange().catch(() => {});
    const registrations: { unregister: () => void }[] = [];
    const register = (source: any, name: string, handler: (...args: any[]) => void = wake) => {
        try {
            const registration = source?.[name]?.(handler);
            if (registration?.unregister) registrations.push(registration);
        }
        catch {
            /* not in this Steam: the backend's own looks still find it */
        }
    };
    register(SteamClient.GameSessions, "RegisterForAppLifetimeNotifications", (notification: any) => {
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
export function libraryApps(): LibraryApp[] {
    const store = (window as any).collectionStore;
    return [...(store?.localGamesCollection?.allApps ?? []), ...(store?.deckDesktopApps?.allApps ?? [])];
}

// The compatibility tool Steam runs an app with, "" for none, or null with no
// answer in time.
export const COMPAT_TOOL_WAIT_MS = 3000;

export function readCompatTool(appId: number): Promise<string | null> {
    return new Promise((resolve) => {
        let registration: any = null;
        const timeout = setTimeout(() => {
            registration?.unregister?.();
            resolve(null);
        }, COMPAT_TOOL_WAIT_MS);
        try {
            registration = SteamClient.Apps.RegisterForAppDetails(appId, (details: any) => {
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
export async function protonGames(registered: Set<string>): Promise<GameChoice[]> {
    const choices = gameChoices(libraryApps(), SHORTCUT_APP_TYPE, registered);
    const tools = await Promise.all(choices.map((choice) => readCompatTool(choice.appid)));
    return choices.filter((_choice, index) => isProtonTool(tools[index]));
}
