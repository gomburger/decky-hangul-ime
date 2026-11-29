// The plugin's backend, main.py, through Decky's loader: each call it answers.

export const manifest = { name: "Hangul IME Bridge" };
export const API_VERSION = 2;
export const internalAPIConnection = window.__DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit;
if (!internalAPIConnection) {
    throw new Error("[Hangul IME Bridge] Decky Loader API is not available");
}
export let api: any;  // Decky's loader connection: no published types
try {
    api = internalAPIConnection.connect(API_VERSION, manifest.name);
}
catch {
    api = internalAPIConnection.connect(1, manifest.name);
}
// What the backend answers with, as main.py builds it (current_state, keyboard_mode).
export type GameSettings = Record<string, boolean | number>;

export interface GameProcess {
    pid: number;
    app_id: string;
    has_xim_option: boolean;
    [key: string]: unknown;
}

export interface PanelState {
    games: Record<string, GameSettings>;
    active: boolean;
    unlinked_game: string | null;
    xim_running: boolean;
    steam_keyboard_path: string;
    processes: GameProcess[];
    restart_games: Record<string, string>;
    remote_play: string | null;
    keep_keyboard_on_enter: boolean;
    keyboard_opacity: number;
    opacity_off_on_desktop: boolean;
    desktop_mode: boolean;
    backspace_hold_ms: number;
    paste_gap_ms: number;
    toggle_keys: string[];
    paused: boolean;
    hangul_mode: boolean;
}

export interface KeyboardMode {
    active: boolean;
    hangul: boolean;
    english_on_close: boolean;
    batch?: boolean;
    remote?: boolean;
}

type Call<Args extends unknown[], Result> = (...args: Args) => Promise<Result>;
export type AppId = string | number;

export const callable: <Args extends unknown[], Result>(name: string) => Call<Args, Result> = api.callable;
export const getState = callable<[], PanelState>("get_state");
export const setGameInput = callable<[AppId, string, boolean], PanelState>("set_game_input");
export const setGameEnabled = callable<[AppId, boolean], PanelState>("set_game_enabled");
export const setToggleKey = callable<[string, boolean], PanelState>("set_toggle_key");
export const setWakeWait = callable<[AppId, number], PanelState>("set_wake_wait_ms");
export const setGameSetting = callable<[AppId, string, boolean], PanelState>("set_game_setting");
export const removeGame = callable<[AppId], PanelState>("remove_game");
export const noteLaunchOptionAdded = callable<[AppId], PanelState>("note_launch_option_added");
export const setKeepKeyboard = callable<[boolean], PanelState>("set_keep_keyboard_on_enter");
export const setOpacity = callable<[number], PanelState>("set_keyboard_opacity");
export const setOpacityOffOnDesktop = callable<[boolean], PanelState>("set_opacity_off_on_desktop");
export const setPaused = callable<[boolean], PanelState>("set_paused");
export const setBackspaceHold = callable<[number], PanelState>("set_backspace_hold_ms");
export const setSendMethod = callable<[AppId, string], PanelState>("set_send_method");
export const setPasteGap = callable<[number], PanelState>("set_paste_gap_ms");
export const setHangulMode = callable<[boolean], PanelState>("set_hangul_mode");
export const getKeyboardMode = callable<[], KeyboardMode>("get_keyboard_mode");
export const setKeyboardHangul = callable<[boolean], KeyboardMode>("set_keyboard_hangul");
export const noteHostToggle = callable<[], void>("note_host_toggle");
export const notifyChange = callable<[], void>("notify_change");
export const setAccount = callable<[string], string[]>("set_account");
export const claimGames = callable<[string[]], PanelState>("claim_games");
export const getBatchText = callable<[], string>("get_batch_text");
export const setBatchRowMissing = callable<[boolean], void>("set_batch_row_missing");
