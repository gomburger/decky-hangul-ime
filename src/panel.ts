// The Quick Access panel: the game's settings, the send method, and the
// convenience settings, with the focus handling Steam's controller navigation needs.
import { ButtonItem, ConfirmModal, DialogButton, Field, Focusable, ModalRoot, PanelSection, PanelSectionRow, Router, SliderField, Toggle, findSP, showModal } from "@decky/ui";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getState, noteLaunchOptionAdded, removeGame, setBackspaceHold, setGameEnabled, setGameInput, setGameSetting, setHangulMode, setKeepKeyboard, setOpacity, setOpacityOffOnDesktop, setPasteGap, setPasteMode, setPaused, setSendMethod, setToggleKey, setWakeWait } from "./backend";
import type { AppId, GameProcess, GameSettings, PanelState } from "./backend";
import { modeChosenWhileClosed, setEnglishOnClose, toggleHostWhenPanelCloses } from "./keyboard";
import { KEYBOARD_OPACITY_MAX, KEYBOARD_OPACITY_MIN, KEYBOARD_OPACITY_STEP, applyKeyboardOpacity, followOpacitySettings, setKeyboardOpacity } from "./opacity";
import { LOCALE_OPTION, hasWineProgram, pasteMode, runsWithoutWine } from "./pure";
import type { GameChoice } from "./pure";
import { SHORTCUT_APP_TYPE, h, lastPanelState, setKeepKeyboardOnEnter, setLastPanelState } from "./shared";
import { applyLaunchOptions, applyLocaleOption, gameStartedAt, loadedAt, protonGames, readLaunchOptions, steamDocuments, takeSteamFocus } from "./steam-internals";
import type { SteamApp } from "./steam-internals";

// The panel's state: none until the backend first answers.
type State = PanelState | null;
// A change from a row, applied at once; the backend's answer comes later.
type Handler<T> = (value: T) => void | Promise<void>;

interface SendMethodRowsProps {
    state: State;
    game: GameSettings | null;
    isEnabled: boolean;
    onMethodChange: Handler<string>;
    onHoldChange: Handler<number>;
    onEraseTextChange: Handler<boolean>;
    onPasteGapChange: Handler<number>;
    onPasteModeChange: Handler<string>;
    onPastePreviewChange: Handler<boolean>;
    onImeWakeChange: Handler<boolean>;
    onWakeWaitChange: Handler<number>;
    onEnterCommitChange: Handler<boolean>;
}

export const BACKSPACE_HOLD_STEP_MS = 5;
export const BACKSPACE_HOLD_MIN_MS = 10;
export const BACKSPACE_HOLD_MAX_MS = 100;
export const BACKSPACE_HOLD_DEFAULT_MS = 50;
export const PASTE_GAP_STEP_MS = 5;
export const PASTE_GAP_MIN_MS = 20;
export const PASTE_GAP_MAX_MS = 70;
export const PASTE_GAP_DEFAULT_MS = 35;
export const WAKE_WAIT_STEP_MS = 50;
export const WAKE_WAIT_MIN_MS = 0;
export const WAKE_WAIT_MAX_MS = 1000;
export const WAKE_WAIT_DEFAULT_MS = 500;
export const STATUS_ON_COLOR = "#4caf50";
export const STATUS_OFF_COLOR = "#c62828";
export const STATUS_IDLE_COLOR = "#8b929a";
export const STATUS_WARN_COLOR = "#ffc107";
export const ADVANCED_OPEN_KEY = "hangul-ime-advanced-open";
export const XIM_OPTION_SET = /(^|\s)XMODIFIERS=@im=hangulbridge(?=\s|$)/;
export const ACCOUNT_RETRY_MS = 3000;
export const NOT_LOGGED_IN_STEAM_ID = "76561197960265728";  // Steam reports this until login ends
export const isLoggedInSteamId = (id: string | undefined): boolean => /^\d+$/.test(id ?? "") && BigInt(id!) > BigInt(NOT_LOGGED_IN_STEAM_ID);
export const FIRST_SHORTCUT_APP_ID = 0x80000000;
export const LOCALE_OPTION_SET = /(^|\s)HOST_LC_ALL=ko_KR\.UTF-8(?=\s|$)/;
// Leaves 16px between a section's dividing line and the next section's title.
export const SECTION_PULLED_UP = { marginTop: "-8.5px" };
// The section right under the 고급 button, which has no dividing line above it.
export const SECTION_UNDER_BUTTON = { marginTop: "-16px" };
// Notes of more than one line sit closer together than ordinary text.
export const NOTE_LINE_HEIGHT = "15px";

export function readAdvancedOpen() {
    try {
        return window.localStorage.getItem(ADVANCED_OPEN_KEY) === "1";
    }
    catch {
        return false;
    }
}

export function saveAdvancedOpen(open: boolean) {
    try {
        window.localStorage.setItem(ADVANCED_OPEN_KEY, open ? "1" : "0");
    }
    catch {
        /* it just opens closed next time */
    }
}

export function registeredGames(state: State) {
    return Object.keys(state?.games ?? {}).sort();
}

// Why the running game has to be started again, as the backend says.
export const RESTART_REASONS: Record<string, string> = {
    added: "실행 옵션을 추가했어요.",
    removed: "실행 옵션을 뺐어요.",
    server: "입력 서버를 다시 시작했어요.",
    resumed: "일시 중지를 해제했어요.",
};

// Remote Play: the game runs on the host PC, which composes Hangul itself; here
// only the Steam keyboard changes, the same for every game streamed.
export function RemotePlayRows({ hangulMode, onModeButton }: { hangulMode: boolean; onModeButton: () => void }) {
    return [
        h(PanelSectionRow, { key: "remoteStatus" },
            h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", color: "#8b929a" } },
                "리모트 플레이 중이에요.")),
        h(PanelSectionRow, { key: "remoteMode" }, TopRow(
            h(Field, {
                label: h("div", { style: { height: "36px", whiteSpace: "nowrap", fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a" } },
                    h("div", null, "호스트 PC가 한글을 조합해요."),
                    h("div", null, "전환 키는 오른쪽 Alt로 보내요.")),
                ...VALUE_COLUMN,
            },
                columnValue(h(DialogButton, {
                    onClick: onModeButton,
                    style: { minWidth: "56px", width: "56px", height: "36px", padding: 0, fontSize: "20px" },
                }, hangulMode ? "가" : "A"))))),
    ];
}

export function statusText(state: State, isEnabled: boolean, app: SteamApp): string {
    if (!app) return "게임을 실행하면 여기서 켤 수 있어요.";
    if (!isEnabled) return "꺼져 있어요.";
    if (state?.paused) return "일시 중지 중이에요.";
    if (state?.active && state?.xim_running) return "한글 입력 동작 중이에요.";
    if (!state?.xim_running) return "입력 서버를 준비하는 중이에요.";
    return "게임 화면으로 돌아가면 한글을 입력할 수 있어요.";
}

export function gameName(appId: AppId): string {
    let overview = null;
    try {
        overview = window.appStore?.GetAppOverviewByAppID?.(Number(appId));
    }
    catch {
        /* fall back to the id below */
    }
    return overview?.display_name || `앱 ID ${appId}`;
}

export function processStatus(process: GameProcess, state: State): string {
    if (!state?.games?.[process.app_id]) return "토글 꺼짐";
    // The input server is off: a game started now has to start again once it is on.
    if (state?.paused) return "일시 중지";
    if (state?.restart_games?.[process.app_id]) return "재시작 필요";
    return process.has_xim_option ? "적용됨" : "재시작 필요";
}

// Every row's value sits centred in one column on the right.
export const VALUE_COLUMN = {
    childrenLayout: "inline",
    childrenContainerWidth: "min",
    inlineWrap: "keep-inline",
};

export function columnValue(value: unknown) {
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
export function labelWithNote(title: string, ...lines: string[]) {
    return h("div", { style: { whiteSpace: "nowrap" } },
        h("div", null, title),
        h("div", { style: { fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a", marginTop: "2px" } },
            ...lines.map((line) => h("div", { key: line }, line))));
}

// Grey note lines closing a section, with the section's dividing line under them.
export function ClosingNote(...lines: string[]) {
    return h(PanelSectionRow, null,
        h(Field, {
            label: h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a" } },
                ...lines.map((line) => h("div", { key: line }, line))),
        }));
}

export function InfoRow({ label, value }: { label: unknown; value: unknown }) {
    return h(PanelSectionRow, null,
        h(Field, { label, focusable: true, ...VALUE_COLUMN }, columnValue(value)));
}

export function StatusLight({ label, on, color }: { label: string; on?: boolean; color?: string }) {
    return h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px" } },
        h("span", {
            style: {
                width: "10px",
                height: "10px",
                borderRadius: "50%",
                background: color ?? (on ? STATUS_ON_COLOR : STATUS_OFF_COLOR),
            },
        }),
        label);
}

export function LocaleOptionSection() {
    const app = Router.MainRunningApp;
    const appId = app?.appid;
    // Read from the game's launch options each time, so that it also shows an edit
    // made by hand. null until read, or when there is no game to read.
    const [enabled, setEnabled] = useState<boolean | null>(null);
    const [changed, setChanged] = useState(false);
    useEffect(() => {
        let active = true;
        setEnabled(null);
        setChanged(false);
        if (app) {
            readLaunchOptions(app.appid, app.app_type === SHORTCUT_APP_TYPE)
                .then((options) => { if (active) setEnabled(LOCALE_OPTION_SET.test(options)); })
                .catch(() => {});
        }
        return () => { active = false; };
    }, [appId]);
    const onChange = async (next: boolean) => {
        try {
            await applyLocaleOption(app, next);
            setEnabled(next);
            setChanged(true);
        }
        catch {
            /* the launch options stay as they were */
        }
    };
    return h(PanelSection, { title: "실행 옵션" },
        h(ToggleRow, {
            label: labelWithNote("한국어 환경으로 실행", LOCALE_OPTION, "글자가 깨지면 켜주세요. 현재 게임에만 적용돼요."),
            value: enabled === true,
            disabled: enabled === null,
            onChange,
            separator: !changed,
        }),
        changed && ClosingNote("게임을 다시 켜야 적용돼요."));
}

export function GameRow({ appId, running, onRemove }: { appId: string; running: boolean; onRemove: (appId: string) => void }) {
    return h(PanelSectionRow, null,
        h(Field, { label: gameName(appId), focusable: running, ...VALUE_COLUMN },
            columnValue(running
                ? "실행 중"
                : h(DialogButton, {
                    onClick: () => onRemove(appId),
                    style: { minWidth: "64px", width: "auto", height: "32px", padding: "0 12px" },
                }, "제거"))));
}

export function GameSection({ state, runningAppId, onRemove, onAdd }: { state: State; runningAppId: string | null; onRemove: (appId: string) => void; onAdd: () => void }) {
    const enabledApps = registeredGames(state);
    const runningApps = new Set((state?.processes ?? []).map((process) => process.app_id));
    if (runningAppId) runningApps.add(runningAppId);
    return h("div", { style: SECTION_PULLED_UP },
        h(PanelSection, { title: `등록된 게임 (${enabledApps.length})` },
            // With no game running, as the toggle above is for the running one.
            !runningAppId && h(PanelSectionRow, { key: "add" },
                h(ButtonItem, { layout: "below", disabled: !state, onClick: onAdd }, "게임 추가")),
            enabledApps.length === 0
                ? ClosingNote("등록된 게임이 없어요.")
                : enabledApps.map((appId) => h(GameRow, {
                    key: appId,
                    appId,
                    running: runningApps.has(appId),
                    onRemove,
                }))));
}

// The ways of sending text, as the picker lists them, each with what it does.
export const SEND_METHOD_CHOICES = [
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
export const PASTE_MODE_CHOICES = [
    { data: "batch", label: "모아서 입력", about: ["입력한 한글을 입력줄에 모아", "Enter로 한 번에 보내요."] },
    { data: "word", label: "단어 단위", about: ["스페이스를 누를 때마다 공백과 함께 보내요."] },
    { data: "char", label: "한 글자씩", about: ["글자가 완성될 때마다 바로 보내요.", "붙여넣기가 느린 게임에서는 글자가 빠질 수 있어요."] },
];

export interface Choice {
    data: string;
    label: string;
    about: string[];
}

// When the picker was opened, and how far the panel was scrolled then: the panel
// built anew after it goes back there and gives focus back to the button. Kept
// here, as the panel itself is taken down meanwhile.
export let pickerOpenedAt = 0;
// Which picker it was (its title), so that its own button takes focus back.
export let pickerOpenedFor = "";
export let pickerScrollTop: number | null = null;
export const PICKER_RETURN_MS = 60000;
// Steam puts focus somewhere 1 to 4 ms after the page shows; if that is not the
// button, it comes back to it at 20 ms.
export const FOCUS_SETTLE_MS = 20;
// The A that closes a dialog over the panel (the picker, the question of a game
// with no Wine program) reaches the menu once more as it shows again, within 90ms,
// and would press what opened it. A press within 150 ms of the dialog closing or
// of the panel showing again, whichever is later, is dropped: no hand presses that
// soon. B is dropped the same way, by dropEchoedBack.
export let modalClosedAt = 0;
export const MODAL_ECHO_MS = 150;
export const MODAL_RETURN_MS = 60000;

export function noteModalClosed() {
    modalClosedAt = Date.now();
}

export function modalEchoed(now: number) {
    return now - modalClosedAt < MODAL_RETURN_MS
        && now - Math.max(modalClosedAt, panelShownAt) < MODAL_ECHO_MS;
}
// When the panel last showed or was built. B that closes the picker also reaches
// the panel again (32 to 43 ms after it shows, measured in Screen Recorder), and
// Decky would take it as Back to the plugin list.
export let panelShownAt = 0;
export const BACK_ECHO_MS = 150;

// The A that opens a dialog can reach it once more as it appears and press the
// choice it focused first, closing it at once. As in AdGuard VPN 0.8.2 and Screen
// Recorder 0.10.2: an A within 150 ms of the dialog appearing is dropped, caught
// first in the page it is drawn in. B and touch are left alone; the B that closes
// it is handled on the panel's side.
export let modalShownAt = 0;
export const OPEN_ECHO_MS = 150;
export const OPEN_GUARD_MS = 1500;

export function markModalShown() {
    modalShownAt = Date.now();
}

export function guardOpenEcho() {
    let page;
    try {
        page = findSP?.()?.document;
    }
    catch {
        page = null;
    }
    if (!page) return;
    modalShownAt = Date.now();
    const dropEcho = (event: Event) => {
        if (Date.now() - modalShownAt >= OPEN_ECHO_MS) return;
        event.stopPropagation();
        event.preventDefault();
    };
    page.addEventListener("vgp_onok", dropEcho, true);
    // Long enough for the dialog to appear; the check above does the timing.
    setTimeout(() => page.removeEventListener("vgp_onok", dropEcho, true), OPEN_GUARD_MS);
}

export function pickerJustClosed() {
    return pickerOpenedAt > 0 && Date.now() - pickerOpenedAt < PICKER_RETURN_MS;
}

// Steam scrolls to a row only when focus moves to it; when Steam has already put
// focus back on this row by place, TakeFocus changes nothing and the row can stay
// out of sight.
export function showInPanel(element: Element | null) {
    const scroller = findScroller(element);
    if (!element || !scroller) return;
    const box = element.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    if (box.top >= view.top && box.bottom <= view.bottom) return;
    element.scrollIntoView({ block: "center", behavior: "auto" });
}

// Once the page shows, Steam picks where focus goes; this comes just after it.
export function focusOnceShown(element: Element | null) {
    const page = element?.ownerDocument;
    if (!page) return undefined;
    let timer: any = null;  // a timer handle
    const focusSoon = () => {
        panelShownAt = Date.now();
        // TakeFocus on the node that has focus already changes nothing.
        timer = setTimeout(() => {
            takeSteamFocus(element);
            showInPanel(element);
        }, FOCUS_SETTLE_MS);
    };
    const onShown = () => {
        if (page.visibilityState !== "visible") return;
        page.removeEventListener("visibilitychange", onShown);
        focusSoon();
    };
    if (page.visibilityState === "visible") focusSoon();
    else page.addEventListener("visibilitychange", onShown);
    return () => {
        page.removeEventListener("visibilitychange", onShown);
        clearTimeout(timer);
    };
}

// Steam sizes a dialog at 660px, much wider than three short choices need.
export const PICKER_CLASS = "hangul-ime-method-picker";
export const PICKER_STYLE_ID = "hangul-ime-method-picker-style";
export const PICKER_MARK_WIDTH = "22px";
// The game picker stays between Steam's top and bottom bars, where Steam places the
// dialog's frame (absolute, top 40 px and bottom 42 px on the Deck, with 24 px of
// padding): no taller than the frame, its list scrolling inside it. Each box down
// to the list may shrink below its content for that.
export const GAME_PICKER_CLASS = "hangul-ime-game-picker";
export const GAME_LIST_CLASS = "hangul-ime-game-list";
export const PICKER_CSS = `.${PICKER_CLASS}{width:440px !important;max-width:calc(100vw - 48px) !important;}`
    + `.${GAME_PICKER_CLASS}{max-height:100% !important;min-height:0 !important;}`
    + `.${GAME_PICKER_CLASS} > *,.${GAME_PICKER_CLASS} form{min-height:0 !important;}`
    + `.${GAME_LIST_CLASS}{flex:1 1 auto;min-height:0;overflow-y:auto;}`;

export function stylePicker() {
    for (const target of steamDocuments()) {
        if (target.getElementById(PICKER_STYLE_ID)) continue;
        const style = target.createElement("style");
        style.id = PICKER_STYLE_ID;
        style.textContent = PICKER_CSS;
        target.head.appendChild(style);
    }
}

export function removePickerStyle() {
    for (const target of steamDocuments()) target.getElementById(PICKER_STYLE_ID)?.remove();
}

export const PICKER_BUTTON = { padding: "8px 12px", minWidth: 0, width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" };

// Each choice with what it does, the one in use marked and focused first.
export function ChoicePicker({ closeModal, title, choices, selected, onPick }: { closeModal: () => void; title: string; choices: Choice[]; selected: string; onPick: (choice: string) => void }) {
    useEffect(markModalShown, []);
    // A second check inside the picker, from when it is drawn: an early press that
    // gets past the page-level guard still picks nothing.
    const drawnAt = useRef(0);
    useLayoutEffect(() => {
        drawnAt.current = Date.now();
    }, []);
    const close = () => {
        noteModalClosed();
        closeModal();
    };
    const pick = (choice: string) => {
        if (Date.now() - drawnAt.current < OPEN_ECHO_MS) return;
        close();
        if (choice !== selected) onPick(choice);
    };
    return h(ModalRoot, { className: PICKER_CLASS, closeModal: close, onCancel: close },
        h("div", { style: { fontSize: "20px", fontWeight: "bold", marginBottom: "8px" } }, title),
        h(Focusable, { "flow-children": "column", style: { display: "flex", flexDirection: "column", gap: "4px" } },
            ...choices.map((choice) => h(DialogButton, {
                key: choice.data,
                style: { padding: "8px 12px", minWidth: 0, width: "100%", textAlign: "left" },
                autoFocus: choice.data === selected,
                onClick: () => pick(choice.data),
            },
                // The mark has a place of its own on every choice, so the names line up.
                h("div", { style: { display: "flex", alignItems: "baseline" } },
                    h("span", { style: { width: PICKER_MARK_WIDTH, flexShrink: 0, color: STATUS_ON_COLOR } }, choice.data === selected ? "✓" : ""),
                    h("span", null, choice.label)),
                ...choice.about.map((line) => h("div", { key: line, style: { paddingLeft: PICKER_MARK_WIDTH, fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a" } }, line))))));
}

// The library's Proton games not registered yet, to add one without running it;
// guarded as the method picker is.
export function AddGamePicker({ closeModal, registered, onPick }: { closeModal: () => void; registered: Set<string>; onPick: (game: GameChoice) => void }) {
    useEffect(markModalShown, []);
    const drawnAt = useRef(0);
    useLayoutEffect(() => {
        drawnAt.current = Date.now();
    }, []);
    const [games, setGames] = useState<GameChoice[] | null>(null);
    useEffect(() => {
        let open = true;
        protonGames(registered).then((found) => { if (open) setGames(found); }, () => { if (open) setGames([]); });
        return () => { open = false; };
    }, []);
    const close = () => {
        noteModalClosed();
        closeModal();
    };
    const pick = (game: GameChoice) => {
        if (Date.now() - drawnAt.current < OPEN_ECHO_MS) return;
        close();
        onPick(game);
    };
    const note = (text: string) => h("div", { style: { fontSize: "14px", color: "#8b929a", padding: "8px 0" } }, text);
    return h(ModalRoot, { className: `${PICKER_CLASS} ${GAME_PICKER_CLASS}`, closeModal: close, onCancel: close },
        h("div", { style: { fontSize: "20px", fontWeight: "bold", marginBottom: "4px" } }, "게임 추가"),
        h("div", { style: { fontSize: "12px", color: "#8b929a", marginBottom: "8px" } }, "Proton으로 실행하는 게임만 보여요."),
        games === null ? note("불러오는 중…")
            : games.length === 0 ? note("추가할 Proton 게임이 없어요.")
            : h(Focusable, { className: GAME_LIST_CLASS, "flow-children": "column", style: { display: "flex", flexDirection: "column", gap: "4px" } },
                ...games.map((game, index) => h(DialogButton, {
                    key: game.appid,
                    style: { padding: "8px 12px", minWidth: 0, width: "100%", textAlign: "left", flexShrink: 0 },
                    autoFocus: index === 0,
                    onClick: () => pick(game),
                }, game.name))));
}

export function sendMethod(game: GameSettings | null | undefined): string {
    if (game?.paste) return "paste";
    return game?.direct ? "direct" : "ime";
}

export function noteRow(...lines: string[]) {
    return h(PanelSectionRow, null,
        h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a" } },
            ...lines.map((line) => h("div", { key: line }, line))));
}

// A setting in milliseconds, with - and + buttons on each side of its value.
export function MillisecondsStepper({ title, value, min, max, step, inUse, onChange }: { title: unknown; value: number | undefined; min: number; max: number; step: number; inUse?: boolean; onChange: Handler<number> }) {
    const known = typeof value === "number";
    const button = (label: string, next: number) => {
        const target = Math.min(max, Math.max(min, next));
        return h(DialogButton, {
            disabled: !inUse || !known || target === value,
            onClick: () => onChange(target),
            style: { minWidth: "44px", width: "44px", height: "36px", padding: 0 },
        }, label);
    };
    return [
        h(PanelSectionRow, { key: "title" },
            h(Field, {
                label: h("span", { style: { whiteSpace: "nowrap" } }, title),
                bottomSeparator: "none",
            })),
        h(PanelSectionRow, { key: "stepper" },
            h(Focusable, {
                "flow-children": "row",
                style: { display: "flex", alignItems: "center", justifyContent: "center", gap: "8px" },
            },
                button("-", value! - step),
                h("div", {
                    style: { width: "64px", textAlign: "center", fontSize: "16px", color: inUse ? undefined : "#8b929a" },
                }, known ? `${value} ms` : "..."),
                button("+", value! + step))),
    ];
}

// A toggle with its name and note lines, in its own row.
export function ToggleRow({ label, value, disabled, onChange, separator }: { label: unknown; value: boolean; disabled?: boolean; onChange: Handler<boolean>; separator?: boolean }) {
    return h(PanelSectionRow, null,
        h(Field, { label, bottomSeparator: separator ? "standard" : "none", ...VALUE_COLUMN },
            columnValue(h("div", { style: { position: "relative", left: "3px" } },
                h(Toggle, { value, disabled, onChange })))));
}

// A setting chosen from a list in a picker, with what the choice in use does under
// it. A picker over the Quick Access menu hides it, and the panel is taken down and
// built anew once it shows again; Steam then puts focus further down. The new
// button takes it back once the menu shows.
export function PickerRow({ title, choices, selected, disabled, onPick }: { title: string; choices: Choice[]; selected: string; disabled: boolean; onPick: Handler<string> }) {
    const chosen = choices.find((choice) => choice.data === selected) ?? choices[0];
    const pickerButton = useRef(null);
    useEffect(() => {
        if (!pickerJustClosed() || pickerOpenedFor !== title) return undefined;
        pickerOpenedAt = 0;
        return focusOnceShown(pickerButton.current);
    }, []);
    const openPicker = () => {
        if (modalEchoed(Date.now())) return;
        stylePicker();
        pickerOpenedAt = Date.now();
        pickerOpenedFor = title;
        pickerScrollTop = findScroller(pickerButton.current)?.scrollTop ?? null;
        guardOpenEcho();
        showModal(h(ChoicePicker, {
            title,
            choices,
            selected: chosen.data,
            onPick: (choice: string) => onPick(choice),
        }));
    };
    return h(Fragment, null,
        h(PanelSectionRow, { key: "picker" },
            h(Field, {
                label: title,
                childrenLayout: "below",
                childrenContainerWidth: "max",
                bottomSeparator: "none",
            },
                h("div", { ref: pickerButton, style: { width: "100%" } }, h(DialogButton, {
                    style: PICKER_BUTTON,
                    disabled,
                    onClick: openPicker,
                },
                    h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 } }, chosen.label),
                    h("span", { style: { flexShrink: 0, opacity: 0.7 } }, h(Chevron, { up: false })))))),
        // What the chosen one does, and when it suits.
        h(Fragment, { key: `about-${chosen.data}` }, noteRow(...chosen.about)));
}

// How the focused game gets the composition. Typing it as text and pasting are
// toggles that exclude each other; with both off, the IME is used. The settings of
// each show only while it is on.
export function SendMethodRows({ state, game, isEnabled, onMethodChange, onHoldChange, onEraseTextChange, onPasteGapChange, onPasteModeChange, onPastePreviewChange, onImeWakeChange, onWakeWaitChange, onEnterCommitChange }: SendMethodRowsProps) {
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
                value: game?.wake_wait_ms as number | undefined,
                min: WAKE_WAIT_MIN_MS,
                max: WAKE_WAIT_MAX_MS,
                step: WAKE_WAIT_STEP_MS,
                inUse: true,
                onChange: onWakeWaitChange,
            }),
            ClosingNote("입력창을 다시 열었을 때", "한글이 입력되지 않으면 늘려주세요.", `(기본값 ${WAKE_WAIT_DEFAULT_MS}ms)`),
        ] : []),
    ];
    return h(Fragment, null,
        h(PickerRow, {
            key: "method",
            title: "글자 보내는 방식",
            choices: SEND_METHOD_CHOICES,
            selected: method,
            disabled: !isEnabled,
            onPick: onMethodChange,
        }),
        // Each group has a place of its own: spread side by side, the steppers' row
        // keys would clash, and React would leave rows behind.
        h(Fragment, { key: "imeSettings" }, ...imeSettings),
        h(Fragment, { key: "directSettings" }, ...directSettings),
        h(Fragment, { key: "pasteSettings" }, ...pasteSettings),
        h(Fragment, { key: "wakeSettings" }, ...(paste ? [] : wakeSettings)));
}

// The keys that switch between Hangul and English, in the order they show.
export const TOGGLE_KEY_LABELS = [
    ["hangul", "한/영 키", "한/영 키"],
    ["right_alt", "오른쪽 Alt", "RAlt"],
    ["shift_space", "Shift + Space", "Shift+Space"],
];
export const ALL_TOGGLE_KEYS = TOGGLE_KEY_LABELS.map(([name]) => name);

export function chosenToggleKeys(state: State): string[] {
    return state?.toggle_keys ?? ALL_TOGGLE_KEYS;
}

// The hint beside the 가/A button: the keys that switch, as chosen.
export function toggleKeyHint(state: State): string[] {
    const chosen = chosenToggleKeys(state);
    const names = TOGGLE_KEY_LABELS.filter(([name]) => chosen.includes(name)).map(([, , short]) => short);
    return names.length ? ["전환 키", names.join(", ")] : ["가/A 버튼으로 전환해요."];
}

export function ToggleKeySection({ state, onToggleKeyChange }: { state: State; onToggleKeyChange: (name: string, enabled: boolean) => void }) {
    const chosen = chosenToggleKeys(state);
    return h("div", { style: SECTION_PULLED_UP }, h(PanelSection, { title: "한/영 전환 키" },
        ...TOGGLE_KEY_LABELS.map(([name, label]) => h(ToggleRow, {
            key: name,
            label: h("span", { style: { whiteSpace: "nowrap" } }, label),
            value: chosen.includes(name),
            onChange: (enabled: boolean) => onToggleKeyChange(name, enabled),
        })),
        ClosingNote("꺼 둔 키는 게임에 그대로 들어가요.", "모두 끄면 가/A 버튼이나 지구본 키로 바꿔요.",
            "Steam 가상 키보드는 한국어·영어 자판을", "함께 두면 지구본 키가 한/영 전환 키가 돼요.")));
}

// How the Steam keyboard's Hangul last came in: grey before any, green the usual
// way, yellow the fallback, where Steam's own composing is read back.
export function SteamKeyboardLight({ path }: { path: string }) {
    if (path === "readback") return h(StatusLight, { label: "Steam 가상 키보드 (예비)", color: STATUS_WARN_COLOR });
    return h(StatusLight, { label: "Steam 가상 키보드", color: path === "letters" ? STATUS_ON_COLOR : STATUS_IDLE_COLOR });
}

// An arrow for a button that folds rows away: up while they show.
export function Chevron({ up }: { up: boolean }) {
    return h("svg", { viewBox: "0 0 24 24", width: 18, height: 18, style: { display: "block" } },
        h("path", { d: up ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6", fill: "none", stroke: "currentColor",
            strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round" }));
}

export function AdvancedSections({ state, onPausedChange, onToggleKeyChange }: { state: State; onPausedChange: Handler<boolean>; onToggleKeyChange: (name: string, enabled: boolean) => void }) {
    const [open, setOpen] = useState(readAdvancedOpen);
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
    const toggle = h("div", { key: "toggle", style: { marginTop: "-24px" } },
        h(PanelSection, null,
            h(PanelSectionRow, null,
                h(ButtonItem, { layout: "below", bottomSeparator: open ? "none" : "standard", onClick: onToggle },
                    h("div", { style: { display: "flex", alignItems: "center", justifyContent: "center", gap: "6px" } },
                        "고급", h(Chevron, { up: open }))))));
    if (!open) return toggle;
    return [
        toggle,
        h("div", { key: "status", style: SECTION_UNDER_BUTTON }, h(PanelSection, { title: "상태" },
            h(PanelSectionRow, null,
                h("div", { style: { display: "flex", gap: "20px", fontSize: "14px" } },
                    h(StatusLight, { label: "입력 서버", on: Boolean(state?.xim_running) }),
                    h(SteamKeyboardLight, { path: state?.steam_keyboard_path }))),
            h(PanelSectionRow, null,
                h(Field, {
                    label: labelWithNote("일시 중지", "입력 서버와 포커스 감지를 꺼요.",
                        resumedInGame ? "해제했으니 게임을 다시 실행해 주세요." : "게임을 끈 상태에서만 켤 수 있어요."),
                    ...VALUE_COLUMN,
                },
                    columnValue(h("div", { style: { position: "relative", left: "3px" } },
                        h(Toggle, {
                            value: Boolean(state?.paused),
                            disabled: !state?.paused && gameConnected,
                            onChange: onPausedChange,
                        }))))))),
        h("div", { key: "localeOption", style: SECTION_PULLED_UP }, h(LocaleOptionSection)),
        h(ToggleKeySection, { key: "toggleKeys", state, onToggleKeyChange }),
        h("div", { key: "processes", style: SECTION_PULLED_UP }, h(PanelSection, { title: `현재 프로세스 (${processes.length})` },
            processes.length === 0
                ? h(PanelSectionRow, null,
                    h(Field, { label: h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", color: "#8b929a" } }, "실행 중인 게임 프로세스가 없어요.") }))
                : processes.map((process) => h(InfoRow, {
                    key: process.pid,
                    label: process.name,
                    value: processStatus(process, state),
                })))),
    ];
}

// The scrolling box around the panel: the Quick Access tab's, shared with Decky.
export function findScroller(element: Element | null): HTMLElement | null {
    const view = element?.ownerDocument?.defaultView;
    for (let node = element?.parentElement; node && view; node = node.parentElement) {
        const overflow = view.getComputedStyle(node).overflowY;
        if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight) return node;
    }
    return null;
}

// Focus on the 이 게임에서 사용 row shows the top of the panel, with the game's name
// and status above it. The row scrolls by itself: Steam's own scroll to a focused
// row would cut a smooth scroll of ours short, or jump past it.
export let useRowElement: HTMLElement | null = null;
// Rows at the top of the panel: with focus on one of them, the panel shows its top.
export const TOP_ROW_ATTR = "data-hangul-ime-top";

export function TopRow(child: unknown) {
    return h("div", { [TOP_ROW_ATTR]: "", ref: (element: HTMLElement | null) => { useRowElement = element; } },
        h(Focusable, {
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
export let panelTop: HTMLElement | null = null;

export function resetPanelScroll() {
    const timer = setTimeout(() => {
        const focused = panelTop?.querySelector(".gpfocus");
        if (focused && !focused.closest(`[${TOP_ROW_ATTR}]`)) return;
        const scroller = findScroller(panelTop);
        if (scroller) scroller.scrollTop = 0;
    }, 0);
    return () => clearTimeout(timer);
}

// B that closed the picker, echoed to the panel as it shows: dropped, the way a
// Focusable that handles B would. Caught on a plain element: one more navigation
// node around the panel would change where Steam puts focus back.
export function dropEchoedBack(event: Event) {
    if (Date.now() - panelShownAt >= BACK_ECHO_MS) return;
    event.stopPropagation();
    event.preventDefault();
}

export function App() {
    const [state, setStateHere] = useState<State>(() => lastPanelState);
    const setState = (next: State) => {
        setLastPanelState(next);
        setStateHere(next);
    };
    const [message, setMessage] = useState("");
    const [opacityDraft, setOpacityDraft] = useState<number | null>(null);
    const app = Router.MainRunningApp;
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
        && runsWithoutWine(state!.processes ?? [], appId, gameStartedAt.get(appId) ?? loadedAt, Date.now());

    useEffect(() => {
        let active = true;
        const refresh = () => getState()
            .then((next) => { if (active) setState(next); })
            .catch((error) => { if (active) setMessage(String(error)); });
        refresh();
        const timer = setInterval(refresh, 2000);
        return () => { active = false; clearInterval(timer); };
    }, []);

    // Note when the panel is built or shows again, and drop B echoed to it then.
    useEffect(() => {
        panelShownAt = Date.now();
        const panel = panelTop;
        const page = panel?.ownerDocument;
        if (!page) return undefined;
        const onVisibility = () => {
            if (page.visibilityState === "visible") panelShownAt = Date.now();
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
    const [backFromPicker] = useState(pickerJustClosed);
    useLayoutEffect(() => {
        const scroller = findScroller(panelTop);
        if (backFromPicker && scroller && pickerScrollTop !== null) scroller.scrollTop = pickerScrollTop;
    }, []);
    useEffect(() => {
        pickerScrollTop = null;
        return backFromPicker ? undefined : resetPanelScroll();
    }, []);

    const onEnglishOnCloseChange = async (enabled: boolean) => {
        setEnglishOnClose(enabled);
        try {
            setState(await setGameSetting(appId!, "english_on_close", enabled));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const onKeepKeyboardChange = async (enabled: boolean) => {
        setKeepKeyboardOnEnter(enabled);
        try {
            setState(await setKeepKeyboard(enabled));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const opacity = opacityDraft ?? state?.keyboard_opacity ?? KEYBOARD_OPACITY_MAX;

    const onOpacityChange = async (percent: number) => {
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

    const onOpacityOffOnDesktopChange = async (enabled: boolean) => {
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

    const onPausedChange = async (paused: boolean) => {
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
        setState({ ...state, hangul_mode: !hangulMode } as PanelState);
        modeChosenWhileClosed();
        try {
            // In Remote Play the host gets no keys while this panel is open: its
            // Right Alt goes once the panel closes.
            if (remotePlay) toggleHostWhenPanelCloses(panelTop?.ownerDocument);
            setState(await setHangulMode(!hangulMode));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    // Added from the library, not running: the launch option is read as it starts.
    const onAddGame = async (game: GameChoice) => {
        setMessage("");
        try {
            setState(await enableWithLaunchOption({ appid: game.appid, app_type: game.appType }, game.appid));
        }
        catch (error) {
            setMessage(`추가하지 못했어요: ${error?.message ?? error}`);
        }
    };
    const openAddPicker = () => {
        if (modalEchoed(Date.now())) return;
        stylePicker();
        guardOpenEcho();
        showModal(h(AddGamePicker, { registered: new Set(registeredGames(state)), onPick: onAddGame }));
    };

    const onRemove = async (targetId: string) => {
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

    const onBackspaceHoldChange = async (milliseconds: number) => {
        try {
            setState(await setBackspaceHold(milliseconds));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const onPasteGapChange = async (milliseconds: number) => {
        try {
            setState(await setPasteGap(milliseconds));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const onWakeWaitChange = async (milliseconds: number) => {
        try {
            setState(await setWakeWait(appId!, milliseconds));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const onToggleKeyChange = async (name: string, enabled: boolean) => {
        try {
            setState(await setToggleKey(name, enabled));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const onMethodChange = async (method: string) => {
        setMessage("");
        try {
            setState(await setSendMethod(appId!, method));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const onPasteModeChange = async (mode: string) => {
        setMessage("");
        try {
            setState(await setPasteMode(appId!, mode));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const onOptionToggle = (option: string) => async (enabled: boolean) => {
        setMessage("");
        try {
            setState(await setGameInput(appId!, option, enabled));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const onRestoreLaunchOption = async () => {
        setMessage("");
        try {
            await applyLaunchOptions(app, true);
            setState(await noteLaunchOptionAdded(appId!));
        }
        catch (error) {
            setMessage(`복구하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const onUseToggle = async (enabled: boolean) => {
        if (modalEchoed(Date.now())) return;
        setMessage("");
        // Turned on for a game with no Wine program: asked once more, as it may not
        // be a Proton game (or one only starting).
        if (enabled && !isEnabled && !hasWineProgram(state?.processes ?? [], appId!) && !await confirmWithoutWine()) return;
        try {
            if (enabled && !isEnabled) setState(await enableWithLaunchOption(app, appId!));
            else {
                if (enabled !== isEnabled) await applyLaunchOptions(app, enabled);
                setState(await setGameEnabled(appId!, enabled));
            }
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    return h("div", { ref: (element: HTMLElement | null) => { panelTop = element; } },
        h(PanelSection, { title: app?.display_name || "한글 입력" },
            remotePlay ? RemotePlayRows({ hangulMode, onModeButton }) : null,
            remotePlay ? null : needsRestart
                ? h(PanelSectionRow, null,
                    h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", color: STATUS_WARN_COLOR } },
                        h("div", null, RESTART_REASONS[restartReason!] ?? RESTART_REASONS.server),
                        h("div", null, "게임을 다시 실행해 주세요.")))
                : unlinked
                ? h(PanelSectionRow, null,
                    h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", color: STATUS_WARN_COLOR } },
                        h("div", null, "실행 옵션이 적용되지 않았어요."),
                        h("div", null, "복구 후 게임을 다시 실행해 주세요.")))
                : withoutWine
                ? h(PanelSectionRow, null,
                    h("div", { style: { fontSize: "12px", color: STATUS_WARN_COLOR } },
                        h("div", null, "Proton(Wine) 프로그램을 찾지 못했어요."),
                        h("div", null, "Proton 게임이 아니면 한글 입력이 제대로 되지 않아요.")))
                : h(PanelSectionRow, null,
                    h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", color: "#8b929a" } },
                        statusText(state, isEnabled, app))),
            !remotePlay && unlinked && h(PanelSectionRow, null,
                h("div", { [TOP_ROW_ATTR]: "" },
                    h(ButtonItem, { layout: "below", onClick: onRestoreLaunchOption }, "실행 옵션 복구"))),
            message && h(PanelSectionRow, null, h("div", { style: { fontSize: "12px" } }, message)),
            !remotePlay && h(PanelSectionRow, null, TopRow(
                h(Field, {
                    label: h("span", { style: { whiteSpace: "nowrap" } }, "이 게임에서 사용"),
                    bottomSeparator: isEnabled ? "none" : "standard",
                    ...VALUE_COLUMN,
                },
                    columnValue(h("div", { style: { position: "relative", left: "3px" } },
                        h(Toggle, {
                            value: isEnabled,
                            disabled: !app,
                            onChange: onUseToggle,
                        })))))),
            !remotePlay && isEnabled && h(ToggleRow, {
                label: labelWithNote("키보드 닫으면 영문으로", "조작키가 한글로 바뀌지 않게 해요.", "다시 열면 이전 한/영 상태로 돌아가요."),
                value: game?.english_on_close ?? true,
                onChange: onEnglishOnCloseChange,
            }),
            !remotePlay && isEnabled && h(PanelSectionRow, null,
                h("div", { style: { marginTop: "-8px" } },
                    h(Field, {
                        // As tall as the button beside it, so the text sits at the top.
                        label: h("div", { style: { height: "36px", whiteSpace: "nowrap", fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a" } },
                            ...toggleKeyHint(state).map((line) => h("div", { key: line }, line))),
                        ...VALUE_COLUMN,
                    },
                        columnValue(h(DialogButton, {
                            // Off with no game using physical keys in focus: the mode
                            // would not change, and the button would only flicker.
                            disabled: !game?.physical || !state?.xim_running || !state?.mode_switchable,
                            onClick: onModeButton,
                            style: { minWidth: "56px", width: "56px", height: "36px", padding: 0, fontSize: "20px" },
                        }, hangulMode ? "가" : "A"))))),
            !remotePlay && isEnabled && h(SendMethodRows, { state, game, isEnabled, ...{
                    onMethodChange,
                    onHoldChange: onBackspaceHoldChange,
                    onEraseTextChange: onOptionToggle("erase_text"),
                    onPasteGapChange,
                    onPasteModeChange,
                    onPastePreviewChange: onOptionToggle("paste_preview"),
                    onImeWakeChange: onOptionToggle("ime_wake"),
                    onEnterCommitChange: onOptionToggle("enter_commit"),
                    onWakeWaitChange,
                } })),
        h("div", { style: SECTION_PULLED_UP }, h(PanelSection, { title: "편의 기능" },
            h(PanelSectionRow, null,
                h(Field, {
                    label: h("span", { style: { whiteSpace: "nowrap" } }, "엔터 눌러도 키보드 유지"),
                    bottomSeparator: "none",
                    ...VALUE_COLUMN,
                },
                    columnValue(h("div", { style: { position: "relative", left: "3px" } },
                        h(Toggle, {
                            value: state?.keep_keyboard_on_enter ?? true,
                            onChange: onKeepKeyboardChange,
                        }))))),

            h(PanelSectionRow, null,
                h(SliderField, {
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
            }))),
        h(AdvancedSections, {
            state,
            onPausedChange,
            onToggleKeyChange,
        }),
        h(GameSection, { state, runningAppId: appId, onRemove, onAdd: openAddPicker }));
}

// A game turned on: the launch option added, then the game registered. If the backend
// does not take it, the option added here is taken out again, so that the game is not
// left starting with the input method of a plugin that does not serve it; one that
// was there before is left. The error still goes to the panel.
export async function enableWithLaunchOption(app: SteamApp, appId: AppId): Promise<PanelState> {
    const added = await applyLaunchOptions(app, true);
    try {
        return await setGameEnabled(String(appId), true);
    }
    catch (error) {
        if (added) await applyLaunchOptions(app, false).catch(() => {});
        throw error;
    }
}

// Asked as a game with no Wine program is turned on: true to go on. Guarded as the
// picker is, as it opens (guardOpenEcho) and as it closes (modalEchoed); an answer
// that comes too soon after it appeared is the A that opened it, and turns nothing
// on.
export function confirmWithoutWine(): Promise<boolean> {
    return new Promise((resolve) => {
        const answer = (yes: boolean) => () => {
            noteModalClosed();
            resolve(yes && Date.now() - modalShownAt >= OPEN_ECHO_MS);
        };
        guardOpenEcho();
        showModal(h(ConfirmModal, {
            strTitle: "Proton 게임이 아닐 수 있어요",
            strDescription: "이 게임에서 Proton(Wine) 프로그램을 찾지 못했어요. Proton 게임이 아니면(Linux 게임, Flatpak 앱 등) 한글 입력이 제대로 되지 않을 수 있어요. 그래도 사용할까요?",
            strOKButtonText: "사용",
            strCancelButtonText: "취소",
            onOK: answer(true),
            onCancel: answer(false),
        }));
    });
}
