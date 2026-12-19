// Functions that only compute, kept apart so tests can load them without Steam.

export const XIM_OPTION = "XMODIFIERS=@im=hangulbridge";
export const LOCALE_OPTION = "HOST_LC_ALL=ko_KR.UTF-8";
export const ANY_LOCALE_OPTION = /(^|\s)HOST_LC_ALL=\S*(?=\s|$)/g;

export function withLocaleOption(options: string, enabled: boolean): string {
    // A language set by hand is replaced, as two would clash.
    const others = options.replace(ANY_LOCALE_OPTION, "").trim();
    if (!enabled) return others === "%command%" ? "" : others;
    if (others.includes("%command%")) return `${LOCALE_OPTION} ${others}`;
    return others ? `${LOCALE_OPTION} %command% ${others}` : `${LOCALE_OPTION} %command%`;
}

export function addOption(options: string): string {
    if (options.includes("XMODIFIERS=")) return options;
    if (options.includes("%command%")) return `${XIM_OPTION} ${options}`;
    return options ? `${XIM_OPTION} %command% ${options}` : `${XIM_OPTION} %command%`;
}

export function removeOption(options: string): string {
    const cleaned = options.replace(/(^|\s)XMODIFIERS=@im=hangulbridge(?=\s|$)/, "").trim();
    return cleaned === "%command%" ? "" : cleaned;
}

export const KEYBOARD_CLASS_RETRY_MS = [3000, 30000, 300000];
// When the search may run again, after this many misses in a row: never, after the
// last of them.
export function nextClassSearchAt(misses: number, now: number): number {
    const wait = KEYBOARD_CLASS_RETRY_MS[misses - 1];
    return wait === undefined ? Infinity : now + wait;
}

export const KEYBOARD_MODE_IDLE_MS = 5000;
// Where the backend tells of each change (see events in backend.ts), it is asked
// only this often all the same, for a change it could not tell of.
export const TOLD_SAFETY_MS = 2000;
// And then, with no keyboard open and no game using the bridge, only this often:
// what may change then, a game coming into focus or a stream starting, comes as an
// event after the backend's sync. An event that failed goes again only at its next
// sync, which, idle, may not come until something wakes it: missed, the mode would
// stay idle and be asked for no more often than this.
export const KEYBOARD_MODE_TOLD_IDLE_MS = 30000;
// Steam's toggle states: the low bits say on for one key or locked, bit 4 held.
export const toggleOn = (state: number): boolean => (state & 7) !== 0;
export const afterOneKey = (state: number): number => ((state & 3) === 1 ? 0 : state & 3) | (state & 4);
// T: a state update of Steam's keyboard, as setState takes it.
export function withoutCapsLock<T extends { toggleStates?: Record<string, number> } | null | undefined>(update: T): T {
    if (!update?.toggleStates?.CapsLock) return update;
    return { ...update, toggleStates: { ...update.toggleStates, CapsLock: 0 } };
}

export function isInputRowState(value: any) {
    return value && typeof value === "object" && "strText" in value && "nCursorPos" in value
        && "bVisible" in value && !("vecCandidates" in value);
}

// Whether this look asks for the mode: always while it may be needed, otherwise once
// in a while. A keyboard opening is open, so it is asked for at once. Told of each
// change, the backend is asked only for what it missed.
export function keyboardModeDue(shown: boolean, active: boolean, sinceAskedMs: number, told = false): boolean {
    if (shown || active) return !told || sinceAskedMs >= TOLD_SAFETY_MS;
    return sinceAskedMs >= (told ? KEYBOARD_MODE_TOLD_IDLE_MS : KEYBOARD_MODE_IDLE_MS);
}

// Whether this look asks for the input row's text: each look where the backend does
// not tell of a change; where it does, as it tells, and once in a while all the same.
export function batchTextDue(changed: boolean, told: boolean, sinceAskedMs: number): boolean {
    return changed || !told || sinceAskedMs >= TOLD_SAFETY_MS;
}

// What was held for keyboards that still type into the game, in the order it was held.
export function stillTyping<Held extends { keyboard: unknown }>(held: Held[], typing: (keyboard: Held["keyboard"]) => boolean): Held[] {
    return held.filter((item) => typing(item.keyboard));
}

// A game runs as Wine programs the backend finds by their Steam app id (state.processes
// lists only those). With none, it is not a Proton game, as a Linux one or a Flatpak
// app, whose input never reaches the input server; told as it is turned on, and in
// the panel once it has run long enough to have started them.
export const NO_WINE_WAIT_MS = 10_000;

export function hasWineProgram(processes: { app_id: string }[], appId: string | number): boolean {
    return processes.some((process) => String(process.app_id) === String(appId));
}

export function runsWithoutWine(processes: { app_id: string }[], appId: string | number, startedAt: number, now: number): boolean {
    return now - startedAt >= NO_WINE_WAIT_MS && !hasWineProgram(processes, appId);
}

// The games to add without running them, from the library's apps: Steam games and
// non-Steam shortcuts, each once, none registered already, the last played or
// installed first. Which of them run with Proton is read for each (isProtonTool).
export const GAME_APP_TYPE = 1;

export interface LibraryApp {
    appid: number;
    display_name?: string;
    app_type?: number;
    rt_last_time_played_or_installed?: number;
}

export interface GameChoice {
    appid: number;
    name: string;
    appType: number;
}

export function gameChoices(apps: LibraryApp[], shortcutType: number, registered: Set<string>): GameChoice[] {
    const seen = new Map<number, LibraryApp>();
    for (const app of apps) {
        const appid = Number(app?.appid);
        if (!Number.isInteger(appid) || appid <= 0 || seen.has(appid) || registered.has(String(appid))) continue;
        if (app.app_type !== GAME_APP_TYPE && app.app_type !== shortcutType) continue;
        seen.set(appid, app);
    }
    return [...seen.values()]
        .sort((a, b) => (b.rt_last_time_played_or_installed ?? 0) - (a.rt_last_time_played_or_installed ?? 0)
            || (a.display_name ?? "").localeCompare(b.display_name ?? ""))
        .map((app) => ({ appid: Number(app.appid), name: app.display_name?.trim() || `앱 ID ${app.appid}`, appType: app.app_type! }));
}

// Whether the compatibility tool Steam runs a game with is a Proton (proton_11,
// proton_experimental, Proton-GE Latest, GE-Proton11-14): none for a Linux game, a
// Flatpak app or another program, steamlinuxruntime for a Linux game.
export function isProtonTool(name: string | null | undefined): boolean {
    return /proton/i.test(name ?? "");
}

// When a game's pasted text is sent (main.py PASTE_MODES). Holding until Enter wins,
// as in the backend; a game saved before there was a choice holds until Enter.
export function pasteMode(game: Record<string, boolean | number> | null | undefined): string {
    if (game?.paste_batch ?? true) return "batch";
    return game?.paste_word ? "word" : "char";
}

// Whether the keyboard, laid over the foot of a Steam page, would hide the element
// with focus, a text field or what holds a web page: its foot lower than the
// keyboard's top, in the window's pixels.
export function fieldUnderKeyboard(fieldBottom: number, keyboardTop: number): boolean {
    return fieldBottom > keyboardTop;
}

// The game whose settings the panel shows: one chosen in the panel, while it can be
// shown (registered, or running); else the running one. With no game running, none
// until one is chosen.
export function gameToShow(running: string | null, registered: string[], chosen: string | null): string | null {
    if (chosen !== null && (registered.includes(chosen) || chosen === running)) return chosen;
    return running;
}

// The games to choose from, in the order they show: the running one first, then
// the one played last (Steam's time for each, 0 where it has none), by name where
// that is the same.
export interface ListedGame {
    appId: string;
    name: string;
    playedAt: number;
}

export function gamesByRecent(games: ListedGame[], running: string | null): ListedGame[] {
    return [...games].sort((one, other) => Number(other.appId === running) - Number(one.appId === running)
        || other.playedAt - one.playedAt
        || one.name.localeCompare(other.name, "ko"));
}

// Steam's numbers for its keyboard layouts, as its settings keep them: Korean, and
// the English ones (QWERTY, QWERTY International, Dvorak, Colemak).
export const KOREAN_LAYOUT_ID = 13;
export const ENGLISH_LAYOUT_IDS = [0, 26, 27, 28];
// Those Steam types through an engine of IBus: Chinese (2, 3, 31, 32, 34), Japanese
// (12, 33) and Korean. Any other's letters are typed as they show.
export const ENGINE_LAYOUT_IDS = [2, 3, 12, KOREAN_LAYOUT_ID, 31, 32, 33, 34];

// Whether the keyboard has the Korean layout and one English layout, and no other:
// the globe key, through them all, then switches between Hangul and English. Not where
// the layouts could not be read (null), nor with none chosen, which is all of them to
// Steam.
export function koreanAndEnglishOnly(layouts: number[] | null): boolean {
    return layouts?.length === 2 && layouts.includes(KOREAN_LAYOUT_ID)
        && layouts.some((layout) => ENGLISH_LAYOUT_IDS.includes(layout));
}

// Whether the keyboard has the Korean layout and two others or more. None chosen is
// all of them. Not where they could not be read (null).
export function manyWithKorean(layouts: number[] | null): boolean {
    return layouts?.length === 0 || (layouts !== null && layouts.length > 2 && layouts.includes(KOREAN_LAYOUT_ID));
}

// Whether a layout, by Steam's number, is the one Hangul is left for with that many:
// the English one typed on last, or any while none was; with no English layout
// chosen, any but the Korean one.
export function leavesHangulFor(layout: number, layouts: number[], lastEnglish: number | null): boolean {
    const chosen = (one: number) => layouts.length === 0 || layouts.includes(one);
    if (lastEnglish !== null && chosen(lastEnglish)) return layout === lastEnglish;
    if (ENGLISH_LAYOUT_IDS.some(chosen)) return ENGLISH_LAYOUT_IDS.includes(layout);
    return layout !== KOREAN_LAYOUT_ID;
}

// How far the pinned tabs' names are folded away, 0 to 1: as far as the panel is
// scrolled, over the height that folds.
export function tabsFold(scrollTop: number, height: number): number {
    return Math.min(Math.max(scrollTop / height, 0), 1);
}
