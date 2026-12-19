// The Quick Access panel, in three tabs (tabs.ts): a game's settings with its send
// method, the convenience settings, and the advanced ones, with the focus handling
// Steam's controller navigation needs.
import { ButtonItem, ConfirmModal, DialogButton, Field, Focusable, ModalRoot, PanelSection, PanelSectionRow, Router, SliderField, Toggle, findSP, showModal } from "@decky/ui";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getState, noteLaunchOptionAdded, removeGame, setBackspaceHold, setGameEnabled, setGameInput, setGameSetting, setHangulMode, setKeepKeyboard, setOpacity, setOpacityOffOnDesktop, setPasteGap, setPasteMode, setPaused, setSendMethod, setToggleKey, setWakeWait } from "./backend";
import type { AppId, GameProcess, GameSettings, PanelState } from "./backend";
import { globeFallback, modeChosenWhileClosed, setEnglishOnClose, toggleHostWhenPanelCloses } from "./keyboard";
import { KEYBOARD_OPACITY_MAX, KEYBOARD_OPACITY_MIN, KEYBOARD_OPACITY_STEP, applyKeyboardOpacity, followOpacitySettings, setKeyboardOpacity } from "./opacity";
import { LOCALE_OPTION, gameToShow, gamesByRecent, hasWineProgram, pasteMode, runsWithoutWine } from "./pure";
import type { GameChoice } from "./pure";
import { SHORTCUT_APP_TYPE, h, lastPanelState, setKeepKeyboardOnEnter, setLastPanelState } from "./shared";
import { applyLaunchOptions, applyLocaleOption, followLaunchOption, gameStartedAt, loadedAt, protonGames, readLaunchOptions, steamDocuments, takeSteamFocus } from "./steam-internals";
import type { SteamApp } from "./steam-internals";
import { TabPage, TabRow, usePinnedTabs, useTab } from "./tabs";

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
export const XIM_OPTION_SET = /(^|\s)XMODIFIERS=@im=hangulbridge(?=\s|$)/;
export const ACCOUNT_RETRY_MS = 3000;
export const NOT_LOGGED_IN_STEAM_ID = "76561197960265728";  // Steam reports this until login ends
export const isLoggedInSteamId = (id: string | undefined): boolean => /^\d+$/.test(id ?? "") && BigInt(id!) > BigInt(NOT_LOGGED_IN_STEAM_ID);
export const FIRST_SHORTCUT_APP_ID = 0x80000000;
export const LOCALE_OPTION_SET = /(^|\s)HOST_LC_ALL=ko_KR\.UTF-8(?=\s|$)/;
// Notes are spaced as the descriptions of Steam's own rows: their lines, and the
// room between a name and the note under it.
export const NOTE_LINE_HEIGHT = "16px";
export const NOTE_MARGIN_TOP = "4px";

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

// What the card at the top of the game tab tells, of the running game only.
export interface CardContent {
    tone: "on" | "idle" | "warn";
    title: string;
    notes: string[];
    // With the mode's letter, or a sign in its place: where the mode tells nothing.
    letter: boolean;
    // Whether a press switches Hangul and English; the letter is faint where not.
    switches: boolean;
}

// why: what keeps the running game from working, where something does.
export function cardContent(state: State, { game, remotePlay, why }: {
    game: GameSettings | null; remotePlay: boolean;
    why: { restart?: string; unlinked?: boolean; withoutWine?: boolean };
}): CardContent {
    const sign = (tone: "idle" | "warn", title: string, ...notes: string[]): CardContent => ({ tone, title, notes, letter: false, switches: false });
    // The game runs on the host PC, which composes Hangul itself; here only the Steam
    // keyboard changes, the same for every game streamed, registered or not.
    if (remotePlay) return { tone: "on", title: "리모트 플레이 중", notes: ["호스트 PC가 한글을 조합해요.", "전환 키는 오른쪽 Alt로 보내요."], letter: true, switches: true };
    if (!state) return sign("idle", "상태 확인 중");
    if (why.restart) return sign("warn", "게임을 다시 실행해 주세요", RESTART_REASONS[why.restart] ?? RESTART_REASONS.server);
    if (!game) return sign("idle", "등록되지 않은 게임", "아래 버튼으로 등록할 수 있어요.");
    if (why.unlinked) return sign("warn", "실행 옵션이 빠져 있어요", "복구 후 게임을 다시 실행해 주세요.");
    if (why.withoutWine) return sign("warn", "Proton을 찾지 못했어요", "Proton 게임이 아니면 한글 입력이 제대로 되지 않아요.");
    // Not with no game using physical keys in focus: the mode would not change, and
    // the letter would only flicker.
    const switches = Boolean(game.physical && state.xim_running && state.mode_switchable);
    const card = (tone: "on" | "idle", title: string, ...notes: string[]): CardContent => ({ tone, title, notes, letter: true, switches });
    if (state.paused) return card("idle", "일시 중지 중");
    if (!state.xim_running) return card("idle", "입력 서버 준비 중");
    if (!state.active) return card("idle", "한글 입력 대기 중", "게임 화면으로 돌아가면 입력할 수 있어요.");
    return card("on", "한글 입력 동작 중", switches ? toggleKeyHint(state) : "여기서는 한/영을 바꿀 수 없어요.");
}

// With no game running: what comes next, and a pause, which lasts until it is taken
// back and would otherwise show only once a game runs. None of it is a fault, so
// the tab is not dotted.
export function idleCardContent(state: State, registered: number): CardContent {
    const sign = (title: string, ...notes: string[]): CardContent => ({ tone: "idle", title, notes, letter: false, switches: false });
    if (!state) return sign("상태 확인 중");
    if (state.paused) return sign("일시 중지 중", "고급 탭에서 해제할 수 있어요.");
    if (!registered) return sign("등록된 게임 없음", "게임을 추가하거나 실행해 주세요.");
    return sign("실행 중인 게임 없음");
}

// The card's tones, and its edge with focus on it: at full strength, and at 30%
// between breaths, as Screen Recorder's card has it.
const CARD_TONES = {
    on: { background: "rgba(26, 159, 255, 0.14)", edge: "#66c0f4", faint: "rgba(102, 192, 244, 0.3)" },
    idle: { background: "rgba(255, 255, 255, 0.06)", edge: "#c7d5e0", faint: "rgba(199, 213, 224, 0.3)" },
    warn: { background: "rgba(255, 193, 7, 0.12)", edge: STATUS_WARN_COLOR, faint: "rgba(255, 193, 7, 0.3)" },
};
const CARD_STYLE = `.hangul-ime-card { border: 2px solid transparent; }
.hangul-ime-card.gpfocus { border-color: var(--hangul-ime-card-edge); animation: hangul-ime-card-breathe 1.8s ease-in-out infinite; }
@keyframes hangul-ime-card-breathe { 50% { border-color: var(--hangul-ime-card-edge-faint); } }`;
const CARD_SIGNS = {
    idle: ["M12 1.5a10.5 10.5 0 1 0 0 21a10.5 10.5 0 1 0 0-21Z", "M12 11v6M12 7v.1"],
    warn: ["M12 2.5 23 21.5H1Z", "M12 9.5v5.5M12 18.2v.1"],
};

// How Hangul input goes in the running game; a press switches Hangul and English.
// focusable: not with no game running, where focus goes on to the rows under it.
export function StatusCard({ content, hangulMode, onSwitch, focusable = true }: { content: CardContent; hangulMode: boolean; onSwitch: () => void; focusable?: boolean }) {
    const { tone, title, notes, letter, switches } = content;
    const { background, edge, faint } = CARD_TONES[tone];
    const press = () => { if (switches) onSwitch(); };
    const box = {
        className: "hangul-ime-card",
        style: {
            display: "flex", alignItems: "center", gap: "12px", boxSizing: "border-box",
            minHeight: "64px", padding: "8px 12px 8px 10px", margin: "8px 0 4px", borderRadius: "8px",
            background, "--hangul-ime-card-edge": edge, "--hangul-ime-card-edge-faint": faint,
        },
    };
    return h(focusable ? Focusable : "div", !focusable ? box : {
        ...box,
        role: "button",
        "aria-disabled": !switches,
        noFocusRing: true,
        // Focusable even where a press does nothing: without anything to do on a press
        // Steam takes it for a mere box, and focus on it would be lost as that changed.
        focusable: true,
        onOKActionDescription: switches ? "한/영 전환" : undefined,
        onActivate: press,
        onClick: press,
    },
        h("style", null, CARD_STYLE),
        h("div", {
            style: {
                display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
                width: "38px", height: "38px", borderRadius: "6px", fontSize: "22px", fontWeight: "bold",
                ...(!letter ? { color: edge }
                    : switches ? { color: "#ffffff", background: "#1a9fff" }
                    : { color: "rgba(255, 255, 255, 0.4)", background: "rgba(255, 255, 255, 0.08)" }),
            },
        }, letter ? (hangulMode ? "가" : "A")
            : h("svg", { width: 24, height: 24, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
                ...CARD_SIGNS[tone === "warn" ? "warn" : "idle"].map((d) => h("path", { key: d, d })))),
        h("div", { style: { flex: 1, minWidth: 0 } },
            h("div", { style: { fontSize: "15px", lineHeight: "22px", fontWeight: "bold", color: tone === "warn" ? STATUS_WARN_COLOR : "#ffffff" } }, title),
            // By words: a line too long for the card does not break inside one.
            ...notes.map((note) => h("div", { key: note, style: { fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#b8bcbf", wordBreak: "keep-all" } }, note))));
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

// When the game was last played, as Steam has it (seconds); 0 where it does not say.
export function gameLastPlayed(appId: AppId): number {
    try {
        return Number(window.appStore?.GetAppOverviewByAppID?.(Number(appId))?.rt_last_time_played) || 0;
    }
    catch {
        return 0;
    }
}

export function processStatus(process: GameProcess, state: State): string {
    if (!state?.games?.[process.app_id]) return "등록 안 됨";
    // The input server is off: a game started now has to start again once it is on.
    if (state?.paused) return "일시 중지";
    if (state?.restart_games?.[process.app_id]) return "재시작 필요";
    return process.has_xim_option ? "적용됨" : "재시작 필요";
}

// Every row's value sits at the row's right end, where Steam's own rows have theirs.
export const VALUE_COLUMN = {
    childrenLayout: "inline",
    childrenContainerWidth: "min",
    inlineWrap: "keep-inline",
};

export function columnValue(value: unknown) {
    return h("div", {
        style: {
            display: "flex",
            justifyContent: "flex-end",
            alignItems: "center",
            whiteSpace: "nowrap",
        },
    }, value);
}

// Grey lines of small text, one under another.
function noteLines(...lines: string[]) {
    return h("div", { style: { whiteSpace: "nowrap", fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a" } },
        ...lines.map((line) => h("div", { key: line }, line)));
}

// A toggle's name with its grey note lines under it, all in the toggle's own row.
export function labelWithNote(title: string, ...lines: string[]) {
    return h("div", { style: { whiteSpace: "nowrap" } },
        h("div", null, title),
        h("div", { style: { fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color: "#8b929a", marginTop: NOTE_MARGIN_TOP } },
            ...lines.map((line) => h("div", { key: line }, line))));
}

// Grey note lines closing a section, with the section's dividing line under them.
export function ClosingNote(...lines: string[]) {
    return h(PanelSectionRow, null, h(Field, { label: noteLines(...lines) }));
}

// No line under it: the advanced tab's lines are beside its headings (GroupHeading).
export function InfoRow({ label, value }: { label: unknown; value: unknown }) {
    return h(PanelSectionRow, null,
        h(Field, { label, focusable: true, bottomSeparator: "none", ...VALUE_COLUMN }, columnValue(value)));
}

// A group's name within a tab, with the line that parts it from the group above
// going on beside it. The rows before and after it have 10px of their own.
export function GroupHeading({ title }: { title: string }) {
    return h(PanelSectionRow, null,
        h("div", { style: { display: "flex", alignItems: "center", gap: "8px", padding: "7px 0 1px", whiteSpace: "nowrap", fontSize: "12px", fontWeight: "bold", lineHeight: "15px", color: "#8b929a" } },
            title,
            h("div", { style: { flex: 1, height: "1px", background: "rgba(255, 255, 255, 0.1)" } })));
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

// A game as Steam's launch option calls take it: its id, and its type, which tells
// a non-Steam game's options from a Steam game's.
export function steamAppOf(appId: AppId): SteamApp {
    let overview = null;
    try {
        overview = window.appStore?.GetAppOverviewByAppID?.(Number(appId));
    }
    catch {
        /* taken as a Steam game */
    }
    return { appid: Number(appId), app_type: overview?.app_type };
}

const RESTART_NOTE = "게임을 다시 켜야 적용돼요.";

// 한국어 환경으로 실행, for the game the game tab shows: a launch option of the game's
// own, apart from the plugin's, so it is there for a game that is not registered too,
// and for a registered one that does not run.
// running: the game runs, and reads the option only as it starts again.
// last: the tab ends with these rows, as it does for a game that is not registered;
// a registered one's remove button comes after them.
export function LocaleOptionRows({ appId, running, last }: { appId: string; running: boolean; last: boolean }) {
    // Read from the game's launch options each time, so that it also shows an edit
    // made by hand. null until read.
    const [enabled, setEnabled] = useState<boolean | null>(null);
    const [changed, setChanged] = useState(false);
    useEffect(() => {
        let active = true;
        setEnabled(null);
        setChanged(false);
        const app = steamAppOf(appId);
        readLaunchOptions(app.appid, app.app_type === SHORTCUT_APP_TYPE)
            .then((options) => { if (active) setEnabled(LOCALE_OPTION_SET.test(options)); })
            .catch(() => {});
        return () => { active = false; };
    }, [appId]);
    const onChange = async (next: boolean) => {
        try {
            await applyLocaleOption(steamAppOf(appId), next);
            setEnabled(next);
            setChanged(true);
        }
        catch {
            /* the launch options stay as they were */
        }
    };
    const restartNote = running && changed;
    return h(Fragment, null,
        h(ToggleRow, {
            key: "locale",
            label: labelWithNote("한국어 환경으로 실행", LOCALE_OPTION, "글자가 깨지면 켜주세요. 이 게임에만 적용돼요."),
            value: enabled === true,
            disabled: enabled === null,
            onChange,
            // No line where the tab ends, or where the note under it draws its own.
            separator: !last && !restartNote,
        }),
        restartNote ? h(Fragment, { key: "restart" }, last ? noteRow(RESTART_NOTE) : ClosingNote(RESTART_NOTE)) : null);
}

// The game whose settings the game tab shows (gameToShow in pure.ts): the running
// one, or one chosen in the tab's picker or just added. The choice is kept here, as
// the panel is taken down while a dialog is over it, and forgotten as the panel is
// opened anew: the running game shows then, and with none running, none.
export let chosenGame: string | null = null;
// What could not be done, as last told: kept the same way, for the same time.
export let panelMessage = "";
// The panel that is drawn now. A change begun before a dialog (a game added,
// removed once confirmed) ends after the panel was built anew: its answer and its
// message go to the new one.
let livePanel: { state: (next: State) => void; message: (text: string) => void } | null = null;

// The games to choose from, as the picker lists them: the registered ones and the
// one that runs, that one first, then the one played last (gamesByRecent in pure.ts).
export function shownGameChoices(registered: string[], runningAppId: string | null): Choice[] {
    const ids = runningAppId === null || registered.includes(runningAppId) ? registered : [...registered, runningAppId];
    const games = ids.map((appId) => ({ appId, name: gameName(appId), playedAt: gameLastPlayed(appId) }));
    return gamesByRecent(games, runningAppId)
        .map((game) => ({ data: game.appId, label: game.name, about: game.appId === runningAppId ? ["실행 중"] : [] }));
}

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
    dialogReturnDue = true;
}

// The panel is built anew once a dialog over it has closed, within tens of ms: the
// first one built, this soon after, was not opened by hand. Any after it was, however
// soon: out to Decky's plugin list and back takes less than this.
export const DIALOG_REBUILD_MS = 2000;
let dialogReturnDue = false;

// Whether the panel being built is that first one; asked once for each panel built.
export function takeDialogReturn(now: number) {
    const due = dialogReturnDue;
    dialogReturnDue = false;
    return due && now - modalClosedAt < DIALOG_REBUILD_MS;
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
    // None in use yet (a game to choose): focus on the first.
    const focused = choices.some((choice) => choice.data === selected) ? selected : choices[0]?.data;
    return h(ModalRoot, { className: PICKER_CLASS, closeModal: close, onCancel: close },
        h("div", { style: { fontSize: "20px", fontWeight: "bold", marginBottom: "8px" } }, title),
        h(Focusable, { "flow-children": "column", style: { display: "flex", flexDirection: "column", gap: "4px" } },
            ...choices.map((choice) => h(DialogButton, {
                key: choice.data,
                style: { padding: "8px 12px", minWidth: 0, width: "100%", textAlign: "left" },
                autoFocus: choice.data === focused,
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

// Note lines in a row of their own, with no dividing line under it.
export function noteRow(...lines: string[]) {
    return h(PanelSectionRow, null, h(Field, { label: noteLines(...lines), bottomSeparator: "none" }));
}

// What went wrong, as a note in its own colour; lines too long for the panel wrap.
export function alertRow(color: string | undefined, ...lines: string[]) {
    return h(PanelSectionRow, null, h(Field, {
        label: h("div", { style: { fontSize: "12px", lineHeight: NOTE_LINE_HEIGHT, color } },
            ...lines.map((line) => h("div", { key: line }, line))),
        bottomSeparator: "none",
    }));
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
            h(Field, { childrenLayout: "below", childrenContainerWidth: "max", bottomSeparator: "none" },
                h(Focusable, {
                    "flow-children": "row",
                    style: { width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: "8px" },
                },
                    button("-", value! - step),
                    h("div", {
                        style: { width: "64px", textAlign: "center", fontSize: "16px", color: inUse ? undefined : "#8b929a" },
                    }, known ? `${value} ms` : "..."),
                    button("+", value! + step)))),
    ];
}

// A toggle with its name and note lines, in its own row.
// top: the first row of its tab to take focus, under some that take none (TopRow).
export function ToggleRow({ label, value, disabled, onChange, separator, top }: { label: unknown; value: boolean; disabled?: boolean; onChange: Handler<boolean>; separator?: boolean; top?: boolean }) {
    const row = h(Field, { label, bottomSeparator: separator ? "standard" : "none", ...VALUE_COLUMN },
        columnValue(h(Toggle, { value, disabled, onChange })));
    return h(PanelSectionRow, null, top ? TopRow(row) : row);
}

// A setting chosen from a list in a picker, with what the choice in use does under
// it. A picker over the Quick Access menu hides it, and the panel is taken down and
// built anew once it shows again; Steam then puts focus further down. The new
// button takes it back once the menu shows.
// note: what stands under it in place of the choice's own lines; none for [].
// placeholder: what the button says while `selected` is none of the choices; the
// picker then marks none. Without it, the first choice stands for an unknown one.
export function PickerRow({ title, choices, selected, disabled, note, placeholder, onPick }: { title: string; choices: Choice[]; selected: string; disabled: boolean; note?: string[]; placeholder?: string; onPick: Handler<string> }) {
    const found = choices.find((choice) => choice.data === selected);
    const none = !found && placeholder !== undefined;
    const chosen = found ?? choices[0];
    const lines = note ?? chosen.about;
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
            selected: none ? "" : chosen.data,
            onPick: (choice: string) => onPick(choice),
        }));
    };
    return h(PanelSectionRow, null,
        h(Field, {
            label: title,
            childrenLayout: "below",
            childrenContainerWidth: "max",
            bottomSeparator: "none",
            // What the chosen one does, and when it suits.
            description: lines.length ? noteLines(...lines) : undefined,
        },
            h("div", { ref: pickerButton, style: { width: "100%" } }, h(DialogButton, {
                style: PICKER_BUTTON,
                disabled,
                onClick: openPicker,
            },
                h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 } }, none ? placeholder : chosen.label),
                h("span", { style: { flexShrink: 0, opacity: 0.7 } }, h(Chevron, { up: false }))))));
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

// The card's hint: the keys that switch, as chosen.
export function toggleKeyHint(state: State): string {
    const chosen = chosenToggleKeys(state);
    const names = TOGGLE_KEY_LABELS.filter(([name]) => chosen.includes(name)).map(([, , short]) => short);
    return names.length ? names.join(", ") : "이 카드를 눌러 전환해요.";
}

export function ToggleKeyRows({ state, onToggleKeyChange }: { state: State; onToggleKeyChange: (name: string, enabled: boolean) => void }) {
    const chosen = chosenToggleKeys(state);
    return h(Fragment, null,
        h(GroupHeading, { key: "heading", title: "물리 키보드 한/영 전환 키" }),
        ...TOGGLE_KEY_LABELS.map(([name, label]) => h(ToggleRow, {
            key: name,
            label: h("span", { style: { whiteSpace: "nowrap" } }, label),
            value: chosen.includes(name),
            onChange: (enabled: boolean) => onToggleKeyChange(name, enabled),
        })),
        h(PanelSectionRow, { key: "note" },
            h(Field, {
                label: noteLines("꺼 둔 키는 게임에 그대로 들어가요.", "모두 끄면 게임 탭의 카드나 지구본 키로 바꿔요."),
                bottomSeparator: "none",
            })));
}

// How the Steam keyboard works: grey before any Hangul came in, green the usual way,
// yellow with a fallback in use: Steam's own composing read back, or the globe key's
// layout followed as it shows. A line under the lights then says which.
export function SteamKeyboardLight({ path, globe }: { path: string | undefined; globe: boolean }) {
    if (path === "readback" || globe) return h(StatusLight, { label: "Steam 가상 키보드 (예비)", color: STATUS_WARN_COLOR });
    return h(StatusLight, { label: "Steam 가상 키보드", color: path === "letters" ? STATUS_ON_COLOR : STATUS_IDLE_COLOR });
}

export function fallbackNote(path: string | undefined, globe: boolean): string | null {
    if (path === "readback") return globe ? "한글 입력과 지구본 키가 예비 방식이에요." : "한글 입력이 예비 방식이에요.";
    return globe ? "지구본 키가 예비 방식이에요." : null;
}

// An arrow for a button that folds rows away: up while they show.
export function Chevron({ up }: { up: boolean }) {
    return h("svg", { viewBox: "0 0 24 24", width: 18, height: 18, style: { display: "block" } },
        h("path", { d: up ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6", fill: "none", stroke: "currentColor",
            strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round" }));
}

// The plus is cut out of the disc, so that it shows the button's own colour.
const ADD_ICON_PATH = "M12 1.2a10.8 10.8 0 1 0 0 21.6a10.8 10.8 0 1 0 0-21.6ZM10.8 7.2a1.2 1.2 0 0 1 2.4 0v3.6h3.6a1.2 1.2 0 0 1 0 2.4h-3.6v3.6a1.2 1.2 0 0 1-2.4 0v-3.6H7.2a1.2 1.2 0 0 1 0-2.4h3.6Z";

// The name of a button that registers a game, with a plus before it: both are
// centred together, in the text's colour. The button that takes one out has none.
export function AddLabel({ name }: { name: string }) {
    return iconLabel(name, { fill: "currentColor" }, h("path", { d: ADD_ICON_PATH, fillRule: "evenodd" }));
}

// The name of the button that puts the launch option back, with an arrow turning back.
export function RestoreLabel() {
    return iconLabel("실행 옵션 복구",
        { fill: "none", stroke: "currentColor", strokeWidth: 2.6, strokeLinecap: "round", strokeLinejoin: "round" },
        h("path", { d: "M3.6 3.4V9.4H9.6M3.9 9.2A8.7 8.7 0 1 1 3.4 13.6" }));
}

function iconLabel(name: string, look: Record<string, unknown>, shape: unknown) {
    return h("div", { style: { display: "flex", alignItems: "center", justifyContent: "center", gap: "6px" } },
        h("svg", { viewBox: "0 0 24 24", width: 15, height: 15, ...look, style: { display: "block", flexShrink: 0 } }, shape),
        name);
}

// A chat bubble with "한" cut out of it, as one path so that no font is needed
// (the hole is the outline of Noto Sans CJK KR Bold). On the 24 grid the bubble
// is 21 wide with 1.5 free above it, and its tail goes down to the bottom edge.
const PLUGIN_ICON_PATH = "M6.86 1.5H17.14A5.36 5.36 0 0 1 22.5 6.86V14.24A5.36 5.36 0 0 1 17.14 19.6H11.63L6.67 23.79A0.9 0.9 0 0 1 5.21 22.95L5.81 19.5A5.36 5.36 0 0 1 1.5 14.24V6.86A5.36 5.36 0 0 1 6.86 1.5ZM9.88 7.5C8.03 7.5 6.71 8.51 6.71 9.97C6.71 11.45 8.03 12.45 9.88 12.45C11.72 12.45 13.04 11.45 13.04 9.97C13.04 8.51 11.72 7.5 9.88 7.5ZM9.88 8.9C10.7 8.9 11.27 9.28 11.27 9.97C11.27 10.68 10.7 11.05 9.88 11.05C9.06 11.05 8.49 10.68 8.49 9.97C8.49 9.28 9.06 8.9 9.88 8.9ZM14.36 4.25L14.36 13.86L16.21 13.86L16.21 9.7L17.92 9.7L17.92 8.17L16.21 8.17L16.21 4.25ZM8.96 4.22L8.96 5.6L6.09 5.6L6.09 7.05L13.66 7.05L13.66 5.6L10.79 5.6L10.79 4.22ZM7.92 13.14L7.92 16.9L16.67 16.9L16.67 15.41L9.78 15.41L9.78 13.14Z";

// Decky's plugin list draws this beside the name, 1em tall in the text's colour.
// The span is a flex box so that the icon has no line box around it: the list
// centres it on the name's line.
export function PluginListIcon() {
    return h("span", { style: { display: "flex" } },
        h("svg", { viewBox: "0 0 24 24", width: "1em", height: "1em", fill: "currentColor", style: { display: "block" } },
            h("path", { d: PLUGIN_ICON_PATH, fillRule: "evenodd" })));
}

// One section without a title, as the other tabs have, its groups under small
// headings; the first needs none, as its rows say what they are.
export function AdvancedRows({ state, globe, onPausedChange }: { state: State; globe: boolean; onPausedChange: Handler<boolean> }) {
    const fallback = fallbackNote(state?.steam_keyboard_path, globe);
    const processes = state?.processes ?? [];
    // Pausing stops the input servers, which a connected game cannot survive: it
    // can crash, or hang as it quits. Only with no such game running.
    const gameConnected = processes.some((process) => process.has_xim_option);
    // A game that ran through the pause lost the input server and has to start again.
    const resumedInGame = Object.values(state?.restart_games ?? {}).includes("resumed");
    return h(PanelSection, null,
        h(PanelSectionRow, { key: "status" },
            h(Field, {
                label: h("div", null,
                    h("div", { style: { display: "flex", gap: "20px", fontSize: "14px", color: "#969696", whiteSpace: "nowrap" } },
                        h(StatusLight, { label: "입력 서버", on: Boolean(state?.xim_running) }),
                        h(SteamKeyboardLight, { path: state?.steam_keyboard_path, globe })),
                    fallback && h("div", { style: { marginTop: NOTE_MARGIN_TOP } }, noteLines(fallback))),
                bottomSeparator: "none",
            })),
        h(ToggleRow, {
            key: "pause",
            label: labelWithNote("일시 중지", "입력 서버와 포커스 감지를 꺼요.",
                resumedInGame ? "해제했으니 게임을 다시 실행해 주세요." : "게임을 끈 상태에서만 켤 수 있어요."),
            value: Boolean(state?.paused),
            disabled: !state?.paused && gameConnected,
            onChange: onPausedChange,
            top: true,
        }),
        h(GroupHeading, { key: "processes", title: `현재 프로세스 (${processes.length})` }),
        processes.length === 0
            ? h(PanelSectionRow, { key: "none" }, h(Field, { label: noteLines("실행 중인 게임 프로세스가 없어요."), bottomSeparator: "none" }))
            : processes.map((process) => h(InfoRow, {
                key: process.pid,
                label: process.name,
                value: processStatus(process, state),
            })));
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

// Rows at the top of the panel, the tabs, the card and the button under it, and a tab's
// first toggle under a heading or the lights, which take no focus: with focus on one of
// them, the panel shows its top, with what is above the row. The row scrolls
// by itself: Steam's own scroll to a focused row would cut a smooth scroll of ours
// short, or jump past it.
export const TOP_ROW_ATTR = "data-hangul-ime-top";

export function TopRow(child: unknown) {
    return h("div", { [TOP_ROW_ATTR]: "" },
        h(Focusable, {
            "flow-children": "column",
            scrollIntoViewWhenChildFocused: "force",
            fnScrollIntoViewHandler: () => {
                findScroller(panelTop)?.scrollTo({ top: 0, behavior: "smooth" });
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
    // The game chosen in the game tab. Opened anew, not built anew after a dialog:
    // what was chosen and told in the last opening is forgotten, before either is read.
    const [chosen, setChosen] = useState<string | null>(() => {
        if (!takeDialogReturn(Date.now())) {
            chosenGame = null;
            panelMessage = "";
        }
        return chosenGame;
    });
    const chooseGame = (next: string) => {
        chosenGame = next;
        setChosen(next);
    };
    const [state, setStateHere] = useState<State>(() => lastPanelState);
    const [message, setMessageHere] = useState(() => panelMessage);
    // Also to the panel drawn now, where this one was taken down by a dialog since.
    const setState = (next: State) => {
        setLastPanelState(next);
        setStateHere(next);
        if (livePanel && livePanel.state !== setStateHere) livePanel.state(next);
    };
    const setMessage = (text: string) => {
        panelMessage = text;
        setMessageHere(text);
        if (livePanel && livePanel.message !== setMessageHere) livePanel.message(text);
    };
    useEffect(() => {
        const here = { state: setStateHere, message: setMessageHere };
        livePanel = here;
        return () => { if (livePanel === here) livePanel = null; };
    }, []);
    const [opacityDraft, setOpacityDraft] = useState<number | null>(null);
    const app = Router.MainRunningApp;
    const appId = app?.appid ? String(app.appid) : null;
    // The game the game tab shows: the running one, until another is chosen there;
    // with none running, none until one is chosen. Its settings can be changed while
    // it does not run; the card at the top tells of the running one all the same.
    // A game streamed in Remote Play runs on the host PC, under the same id as the
    // one registered here: none runs here then, and that one is listed as any other.
    const remotePlay = state?.remote_play != null;
    const runningHere = remotePlay ? null : appId;
    const registered = registeredGames(state);
    const shownId = gameToShow(runningHere, registered, chosen);
    const shownRunning = shownId !== null && shownId === runningHere;
    const game = shownId ? state?.games?.[shownId] : null;
    const isEnabled = Boolean(game);
    // Running without the launch option, which the game reads only as it starts:
    // added while it ran, it needs a restart; otherwise the option was lost.
    const runningGame = (appId ? state?.games?.[appId] : null) ?? null;
    const restartReason = appId ? state?.restart_games?.[appId] : undefined;
    const unlinked = runningGame !== null && !restartReason && state?.unlinked_game != null && String(state.unlinked_game) === String(appId);
    // Running long enough with no Wine program: not a Proton game, which the input
    // server cannot reach.
    const withoutWine = runningGame !== null && !restartReason && !unlinked && Boolean(state)
        && runsWithoutWine(state!.processes ?? [], appId!, gameStartedAt.get(appId!) ?? loadedAt, Date.now());
    const [tab, setTab] = useTab(() => panelTop);
    const pinnedTabs = usePinnedTabs(tab);
    // A registered game that does not run, and lacks the launch option in this account.
    const followedId = isEnabled && !shownRunning ? shownId : null;
    const [lackingId, setLackingId] = useState<string | null>(null);
    const lacking = followedId !== null && lackingId === followedId;

    useEffect(() => {
        let active = true;
        const refresh = () => getState()
            .then((next) => { if (active) setState(next); })
            .catch((error) => { if (active) setMessage(String(error)); });
        refresh();
        const timer = setInterval(refresh, 2000);
        return () => { active = false; clearInterval(timer); };
    }, []);
    useEffect(() => {
        if (followedId === null) return undefined;
        return followLaunchOption(steamAppOf(followedId), (lacks) => setLackingId(lacks ? followedId : null));
    }, [followedId]);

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
        // The keyboard's own copy is the running game's.
        if (shownRunning) setEnglishOnClose(enabled);
        try {
            setState(await setGameSetting(shownId!, "english_on_close", enabled));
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
        // Shown once it is registered, also by the panel built anew meanwhile.
        chooseGame(String(game.appid));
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
        if (modalEchoed(Date.now())) return;
        // Its settings go with it, and the launch option: asked once more.
        if (!await confirmRemove(gameName(targetId))) return;
        setMessage("");
        try {
            await applyLaunchOptions(steamAppOf(targetId), false);
        }
        catch (error) {
            setMessage(`실행 옵션을 빼지 못했어요. 게임 속성에서 XMODIFIERS=@im=hangulbridge를 직접 지워 주세요: ${error?.message ?? error}`);
        }
        try {
            setState(await removeGame(targetId));
        }
        catch (error) {
            setMessage(`등록을 해제하지 못했어요: ${error?.message ?? error}`);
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
            setState(await setWakeWait(shownId!, milliseconds));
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
            setState(await setSendMethod(shownId!, method));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const onPasteModeChange = async (mode: string) => {
        setMessage("");
        try {
            setState(await setPasteMode(shownId!, mode));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const onOptionToggle = (option: string) => async (enabled: boolean) => {
        setMessage("");
        try {
            setState(await setGameInput(shownId!, option, enabled));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const onRestoreLaunchOption = (target: SteamApp) => async () => {
        setMessage("");
        try {
            await applyLaunchOptions(target, true);
            setState(await noteLaunchOptionAdded(String(target.appid)));
        }
        catch (error) {
            setMessage(`복구하지 못했어요: ${error?.message ?? error}`);
        }
    };

    // Registers the running game, for both the Steam keyboard and a physical one.
    const onUse = async () => {
        if (modalEchoed(Date.now())) return;
        setMessage("");
        // A game with no Wine program: asked once more, as it may not be a Proton
        // game (or one only starting).
        if (!hasWineProgram(state?.processes ?? [], appId!) && !await confirmWithoutWine()) return;
        try {
            setState(await enableWithLaunchOption(app, appId!));
        }
        catch (error) {
            setMessage(`설정하지 못했어요: ${error?.message ?? error}`);
        }
    };

    const gameChoices = shownGameChoices(registered, runningHere);
    // The card at the game tab's top; the tab is dotted, whichever shows, while it warns.
    const gameRuns = remotePlay || appId !== null;
    const card = gameRuns
        ? cardContent(state, { game: runningGame, remotePlay, why: { restart: restartReason, unlinked, withoutWine } })
        : idleCardContent(state, registered.length);
    // The buttons for the running game, under its card: not in Remote Play, where the
    // host composes.
    const runningButtons = runningHere !== null;
    // A registered game's settings: the running one's, or another's while it does not run.
    const settingRows = isEnabled;
    const gameNote = shownId === null ? ["등록된 게임의 설정을 확인하고 바꿀 수 있어요."]
        : shownRunning || !isEnabled ? []
            : lacking ? ["이 계정에서 실행 옵션이 빠져 있어요."]
            : [remotePlay ? "이 기기에서 실행할 때 쓰는 설정이에요." : "실행 중이 아니에요. 설정은 바꿀 수 있어요."];
    const pages: Record<string, () => unknown> = {
        game: () => h(PanelSection, null,
            h(PanelSectionRow, { key: "card" }, TopRow(
                h(StatusCard, {
                    content: card,
                    hangulMode,
                    onSwitch: onModeButton,
                    focusable: gameRuns,
                }))),
            runningButtons && unlinked && h(PanelSectionRow, { key: "restore" }, TopRow(
                h(ButtonItem, { layout: "below", onClick: onRestoreLaunchOption(app) }, h(RestoreLabel, null)))),
            // Registered, the game's settings follow at once: it is taken out with the
            // button at the tab's end.
            runningButtons && state !== null && !runningGame && h(PanelSectionRow, { key: "use" }, TopRow(
                h(ButtonItem, { layout: "below", disabled: !app, onClick: onUse }, h(AddLabel, { name: "이 게임 등록" })))),
            gameChoices.length
                ? h(PickerRow, {
                    key: "game",
                    title: "게임",
                    choices: gameChoices,
                    selected: shownId ?? "",
                    // With no game running, none is shown until one is chosen.
                    placeholder: "설정할 게임 선택",
                    // Nothing else to choose: the running game's name only.
                    disabled: shownId !== null && gameChoices.length < 2,
                    note: gameNote,
                    onPick: chooseGame,
                })
                // With no game running the card says so.
                : gameRuns && noteRow("등록된 게임이 없어요.", "게임을 실행하면 여기서 등록할 수 있어요."),
            lacking && h(PanelSectionRow, { key: "restore-shown" },
                h(ButtonItem, { layout: "below", onClick: onRestoreLaunchOption(steamAppOf(shownId!)) }, h(RestoreLabel, null))),
            // With no game running: the running one is registered with its own button.
            !appId && h(PanelSectionRow, { key: "add" },
                h(ButtonItem, { layout: "below", disabled: !state, onClick: openAddPicker }, h(AddLabel, { name: "게임 추가" }))),
            settingRows && h(ToggleRow, {
                label: labelWithNote("키보드 닫으면 영문으로", "조작키가 한글로 바뀌지 않게 해요.", "다시 열면 이전 한/영 상태로 돌아가요."),
                value: game?.english_on_close ?? true,
                onChange: onEnglishOnCloseChange,
                separator: true,
            }),
            settingRows && h(SendMethodRows, { state, game, isEnabled, ...{
                    onMethodChange,
                    onHoldChange: onBackspaceHoldChange,
                    onEraseTextChange: onOptionToggle("erase_text"),
                    onPasteGapChange,
                    onPasteModeChange,
                    onPastePreviewChange: onOptionToggle("paste_preview"),
                    onImeWakeChange: onOptionToggle("ime_wake"),
                    onEnterCommitChange: onOptionToggle("enter_commit"),
                    onWakeWaitChange,
                } }),
            // For any game shown, registered or not.
            shownId !== null && h(LocaleOptionRows, { key: `locale-${shownId}`, appId: shownId, running: shownRunning, last: !settingRows }),
            // For the running game too, which is told to start again as it is taken out.
            settingRows && h(PanelSectionRow, { key: "remove" },
                h(ButtonItem, { layout: "below", bottomSeparator: "none", onClick: () => onRemove(shownId!) }, "이 게임 등록 해제"))),
        convenience: () => h(PanelSection, null,
            h(GroupHeading, { title: "Steam 가상 키보드" }),
            // No line under it: the headings of this tab have them.
            h(ToggleRow, {
                label: labelWithNote("Enter 눌러도 키보드 유지", "Enter를 눌러도 키보드를 닫지 않아요.", "채팅을 이어서 칠 때 편해요."),
                value: state?.keep_keyboard_on_enter ?? true,
                onChange: onKeepKeyboardChange,
                top: true,
            }),

            h(PanelSectionRow, null,
                h(SliderField, {
                    label: `키보드 불투명도 (${opacity}%)`,
                    value: opacity,
                    min: KEYBOARD_OPACITY_MIN,
                    max: KEYBOARD_OPACITY_MAX,
                    step: KEYBOARD_OPACITY_STEP,
                    bottomSeparator: "none",
                    onChange: onOpacityChange,
                })),
            // Only while the keyboard is see-through, which is when it matters.
            opacityInUse && h(ToggleRow, {
                label: labelWithNote("데스크톱 모드에서 끄기", "키보드 불투명도를 게임 모드에만 적용해요."),
                value: Boolean(state?.opacity_off_on_desktop),
                onChange: onOpacityOffOnDesktopChange,
            }),
            h(ToggleKeyRows, { key: "toggleKeys", state, onToggleKeyChange })),
        advanced: () => h(AdvancedRows, {
            globe: globeFallback,
            state,
            onPausedChange,
        }),
    };

    return h("div", { ref: (element: HTMLElement | null) => { panelTop = element; } },
        h(TabRow, { tab, onTab: setTab, shownAt: () => panelShownAt, group: TopRow, warned: card.tone === "warn" ? "game" : undefined, ...pinnedTabs }),
        // What could not be done, over any tab.
        message ? h(PanelSection, null, alertRow(undefined, message)) : null,
        h(TabPage, { tab }, pages[tab]()));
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

// Asked before a registered game is taken out: guarded as the question below is.
export function confirmRemove(name: string): Promise<boolean> {
    return new Promise((resolve) => {
        const answer = (yes: boolean) => () => {
            noteModalClosed();
            resolve(yes && Date.now() - modalShownAt >= OPEN_ECHO_MS);
        };
        guardOpenEcho();
        showModal(h(ConfirmModal, {
            strTitle: "이 게임의 등록을 해제할까요?",
            strDescription: `이 계정에서 ${name}의 등록과 실행 옵션의 XMODIFIERS를 지워요. 다른 계정에도 등록된 게임이면 설정은 남아요.`,
            strOKButtonText: "해제",
            strCancelButtonText: "취소",
            onOK: answer(true),
            onCancel: answer(false),
        }));
    });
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
            strDescription: "이 게임에서 Proton(Wine) 프로그램을 찾지 못했어요. Proton 게임이 아니면(Linux 게임, Flatpak 앱 등) 한글 입력이 제대로 되지 않을 수 있어요. 그래도 등록할까요?",
            strOKButtonText: "등록",
            strCancelButtonText: "취소",
            onOK: answer(true),
            onCancel: answer(false),
        }));
    });
}
