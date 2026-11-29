// Where the plugin reaches into Steam and Decky beyond their public API, and what
// happens when a Steam update breaks each: the place to look first after one.
// Every one of them fails towards Steam's own behaviour, never a broken keyboard.
// The functions named are in this module, unless another module is named: those
// hold more of the plugin's own behaviour than the access to Steam.
//
// Decky
// - __DECKY_SECRET_INTERNALS_..._deckyLoaderAPIInit, connect() (backend.ts): API 2, else 1;
//   with neither the plugin does not load.
// - DFL.findModule (findKeyboardClasses): the keyboard's hashed style classes.
//   None found: no opacity style, and the search backs off (nextClassSearchAt).
// - DFL.findSP (guardOpenEcho, panel.ts): none, and a picker's echoed A press is not dropped.
// - DFL.Router.MainRunningApp (LocaleOptionSection and the game toggle,
//   panel.ts): no app, and
//   the panel shows no game to set.
//
// SteamClient
// - Apps.RegisterForAppDetails, Set(Shortcut|App)LaunchOptions (readLaunchOptions,
//   applyLaunchOptions, applyLocaleOption): no answer in 5 s, and the panel says the options could
//   not be read.
// - GameSessions / Streaming Register... (followSteamEvents): missing ones are
//   skipped, and the backend's own looks find the game or stream later.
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
//   watchKeyboardShown): without Value, whether it shows is read from its element;
//   without Subscribe, an opening is found by the next 500 ms look.
// - VirtualKeyboardManager.m_ActiveElementProps, m_fnVROnTextEnteredOverride
//   (typingIntoGame): what tells the game apart from Steam's own text fields. If
//   they change, either the keyboard stays Steam's own in games, or this plugin's
//   handling reaches Steam's fields: check this first.
// - VirtualKeyboardManager.HandleVirtualKeyDown (sendLetter), KeyboardLocation
//   (keyboardAtTop; else measured from the element).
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
// - The panel's navigation node, TakeFocus (takeSteamFocus): else a browser focus.
import { noteHostToggle, notifyChange } from "./backend";
import { askKeyboardMode } from "./keyboard";
import { keepKeyboardOnEnter, setKeepKeyboardOnEnter } from "./opacity";
import { SHORTCUT_APP_TYPE, withLocaleOption } from "./panel";
import { addOption, isInputRowState, nextClassSearchAt, removeOption } from "./pure";

// Steam's own objects have no published types. These names say what each is; each
// is any, as nothing here can check what Steam hands over.
export type SteamKeyboard = any;  // the keyboard component: TypeKeyInternal, state, props
export type KeyboardManager = any;  // a window's VirtualKeyboardManager
export type InputRowHook = any;  // the input row's state hook in React's fiber
export type SteamApp = any;  // an app, as DFL.Router.MainRunningApp gives it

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
}

export function findKeyboardClasses(): string[] {
    if (keyboardClasses?.length) return keyboardClasses;
    if (keyboardClasses && Date.now() < keyboardClassRetryAt) return keyboardClasses;
    const found = new Set<string>();
    try {
        DFL.findModule((module: any) => {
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

export async function sendHostToggle() {
    try {
        await noteHostToggle();
    }
    catch {
        /* sent all the same */
    }
    try {
        SteamClient.Input.ControllerKeyboardSetKeyState(HOST_TOGGLE_KEY, true);
        setTimeout(() => SteamClient.Input.ControllerKeyboardSetKeyState(HOST_TOGGLE_KEY, false), HOST_TOGGLE_HOLD_MS);
    }
    catch {
        /* Steam changed: the layout switches all the same */
    }
}

export const keyboardShowWatches = new Map<KeyboardManager, { Unsubscribe?: () => void } | null>();  // keyboard manager -> its subscription, or null

// Steam tells as its keyboard opens, sooner than the next look finds it. Without
// that, as in a Steam that no longer tells it, the looks alone find it.
export function watchKeyboardShown(manager: KeyboardManager) {
    if (!manager || keyboardShowWatches.has(manager)) return;
    let subscription = null;
    try {
        subscription = manager.IsShowingVirtualKeyboard?.Subscribe?.((shown: boolean) => {
            if (shown) askKeyboardMode();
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
// own, which is where the text goes.
export function findInputRowHook(keyboard: SteamKeyboard): InputRowHook | null {
    const stack: any[] = [keyboard._reactInternals?.child];
    while (stack.length) {
        const fiber = stack.pop();
        if (!fiber) continue;
        stack.push(fiber.sibling, fiber.child);
        let hook = fiber.memoizedState;
        if (!hook || typeof hook !== "object" || !("queue" in hook)) continue;
        for (; hook; hook = hook.next) {
            if (isInputRowState(hook.memoizedState) && hook.queue?.dispatch) return hook;
        }
    }
    return null;
}

// Against what the row has now, as changing layout empties it.
export function setInputRow(hook: InputRowHook | null, text: string) {
    const shown = hook?.memoizedState;
    if (!shown || (shown.strText === text && shown.bVisible === (text !== ""))) return;
    hook.queue.dispatch({ strText: text, nCursorPos: text.length, bVisible: text !== "" });
}

// Steam keeps the row's text to a third of the width, cut off at the start so that
// the end shows. The cut stays, at the full width.
export function widenInputRow(keyboard: SteamKeyboard) {
    const text = keyboard.m_keyboardDiv?.querySelector(".Row_IME")?.firstElementChild;
    if (text && text.style.maxWidth !== "100%") text.style.maxWidth = "100%";
}

// At the top of the screen the keyboard grows downwards as the row comes, and the
// keys move under the finger: there the row stays, empty while nothing is held.
export function keyboardAtTop(keyboard: SteamKeyboard): boolean {
    if (keyboard.props?.VirtualKeyboardManager?.KeyboardLocation === "center-top") return true;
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

export async function applyLaunchOptions(app: SteamApp, enabled: boolean) {
    const isShortcut = app.app_type === SHORTCUT_APP_TYPE;
    const current = await readLaunchOptions(app.appid, isShortcut);
    const next = enabled ? addOption(current) : removeOption(current);
    if (next === current) return;
    if (isShortcut) SteamClient.Apps.SetShortcutLaunchOptions(app.appid, next);
    else SteamClient.Apps.SetAppLaunchOptions(app.appid, next);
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

// Steam tells when a game or a Remote Play stream starts or ends: the backend looks
// at once, rather than at its next idle look.
export function followSteamEvents() {
    const wake = () => notifyChange().catch(() => {});
    const registrations: { unregister: () => void }[] = [];
    const register = (source: any, name: string) => {
        try {
            const registration = source?.[name]?.(wake);
            if (registration?.unregister) registrations.push(registration);
        }
        catch {
            /* not in this Steam: the backend's own looks still find it */
        }
    };
    register(SteamClient.GameSessions, "RegisterForAppLifetimeNotifications");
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
