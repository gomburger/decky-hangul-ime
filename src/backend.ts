// The plugin's backend, main.py, through Decky's loader (@decky/api, which finds the
// plugin by its name in plugin.json): each call it answers.

import { addEventListener, callable, removeEventListener } from "@decky/api";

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
    mode_switchable: boolean;
}

export interface KeyboardMode {
    active: boolean;
    hangul: boolean;
    english_on_close: boolean;
    batch?: boolean;
    remote?: boolean;
    // Whether the backend can tell of each change (main.py events_sent).
    events?: boolean;
    // A number that only grows (main.py next_seq): the newer of two has the greater.
    seq?: number;
}

// The text held for the input row, numbered as the mode is.
export interface BatchText {
    seq?: number;
    text: string;
}

export type AppId = string | number;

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
export const setPasteMode = callable<[AppId, string], PanelState>("set_paste_mode");
export const setPasteGap = callable<[number], PanelState>("set_paste_gap_ms");
export const setHangulMode = callable<[boolean], PanelState>("set_hangul_mode");
export const getKeyboardMode = callable<[], KeyboardMode>("get_keyboard_mode");
export const setKeyboardHangul = callable<[boolean], KeyboardMode>("set_keyboard_hangul");
export const noteHostToggle = callable<[], void>("note_host_toggle");
export const notifyChange = callable<[], void>("notify_change");
export const setAccount = callable<[string], string[]>("set_account");
export const claimGames = callable<[string[]], PanelState>("claim_games");
export const getBatchText = callable<[], BatchText>("get_batch_text");
export const setBatchRowMissing = callable<[boolean], void>("set_batch_row_missing");

// Events the backend sends as what they tell of changes (main.py has the same names):
// the keyboard mode, as getKeyboardMode answers, and that the input row's text
// changed, with only its number, the text then asked for with getBatchText.
export const KEYBOARD_MODE_EVENT = "keyboard_mode";
export const BATCH_TEXT_EVENT = "batch_text_changed";
// Decky's API 1 has no events: there, everything is asked for on timers. Where it
// has them, the backend still may not send them (keyboardMode.events), and what is
// counted on is both (toldOfChanges in keyboard.ts). Read as it is asked, not once.
export const eventsHeard = () => typeof addEventListener === "function";

// Listen to one of them, until the function it returns is called.
export function listen<Args extends unknown[]>(event: string, handle: (...args: Args) => void): () => void {
    if (!eventsHeard()) return () => {};
    const listener = addEventListener<Args>(event, handle);
    return () => removeEventListener(event, listener);
}
