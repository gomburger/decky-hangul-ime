// Functions that only compute, kept apart so tests can load them without Steam.

export const XIM_OPTION = "XMODIFIERS=@im=hangulbridge";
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
// in a while. A keyboard opening is open, so it is asked for at once.
export function keyboardModeDue(shown: boolean, active: boolean, sinceAskedMs: number): boolean {
    return shown || active || sinceAskedMs >= KEYBOARD_MODE_IDLE_MS;
}

// What was held for keyboards that still type into the game, in the order it was held.
export function stillTyping<Held extends { keyboard: unknown }>(held: Held[], typing: (keyboard: Held["keyboard"]) => boolean): Held[] {
    return held.filter((item) => typing(item.keyboard));
}
