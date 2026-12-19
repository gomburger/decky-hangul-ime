// What the backend tells of, as src/ takes it: the keyboard mode, but not while a
// switch is on its way, and the input row's text, asked for as told and set again
// at each look. src/ runs here as it is (support/src-hooks.mjs), with a stand-in
// for @decky/api, and a Steam keyboard made of the parts src/ reads.

import "./support/src-hooks.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const anything = (base) => new Proxy(base, { get: (target, name) => target[name] ?? (() => null) });
globalThis.window = globalThis;
globalThis.document = { hasFocus: () => false, querySelector: () => null, getElementById: () => null };
globalThis.DFL = anything({ findModule: () => null, findSP: () => null, Router: {} });
globalThis.SP_REACT = anything({ createElement: (...parts) => parts });
globalThis.SteamClient = new Proxy({}, { get: () => new Proxy({}, { get: () => () => ({ unregister() {} }) }) });

const api = await import("./support/fake-decky-api.mjs");
const keyboard = await import("../../src/keyboard.ts");
const row = await import("../../src/batch-row.ts");
const internals = await import("../../src/steam-internals.ts");

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
// As the backend answers while it can tell of each change (main.py events_sent).
const mode = (fields) => ({ active: true, hangul: false, english_on_close: false, batch: false, events: true, ...fields });
// The backend's numbers (main.py next_seq), growing through the tests as through a
// backend's life: what src/ has seen is kept from one test to the next.
let lastSeq = 1000;
const nextSeq = () => ++lastSeq;

// A Steam keyboard open on the game, with its input row's state hook.
function steamKeyboard() {
    const manager = { IsShowingVirtualKeyboard: { Value: true }, m_ActiveElementProps: {}, KeyboardLocation: "bottom" };
    const hook = {
        memoizedState: { strText: "", nCursorPos: 0, bVisible: false },
        next: null,
        shown: [],  // each text set on it, in order
        queue: { dispatch: (update) => { hook.memoizedState = { ...hook.memoizedState, ...update }; hook.shown.push(update.strText); } },
    };
    const page = { defaultView: { MutationObserver: class { observe() {} disconnect() {} }, innerHeight: 800 }, addEventListener() {}, removeEventListener() {} };
    const root = {
        isConnected: true, ownerDocument: page, querySelector: () => null, querySelectorAll: () => [],
        getBoundingClientRect: () => ({ top: 500, height: 300 }), getClientRects: () => [{}],
    };
    return {
        props: { VirtualKeyboardManager: manager }, _reactInternals: { child: { memoizedState: hook } },
        m_keyboardDiv: root, state: { layoutState: 0, toggleStates: {} }, manager, hook,
    };
}

test("a mode the backend tells of is taken", () => {
    keyboard.keyboardModeTold(mode({ hangul: true }));
    assert.deepEqual(keyboard.keyboardMode, mode({ hangul: true }));
    assert.ok(Date.now() - keyboard.keyboardModeAskedAt < 1000);  // as good as asked
});

test("while a switch is on its way, its answer has the mode, not what is told meanwhile", async () => {
    keyboard.keyboardModeTold(mode({ hangul: false }));
    let answer;
    api.answers.set_keyboard_hangul = () => new Promise((resolve) => { answer = resolve; });
    const switching = keyboard.switchHangulMode(true);
    assert.equal(keyboard.hangulTarget, true);
    keyboard.keyboardModeTold(mode({ hangul: false, english_on_close: true }));  // from before the switch
    assert.deepEqual(keyboard.keyboardMode, mode({ hangul: false }));
    answer(mode({ hangul: true }));
    await switching;
    assert.equal(keyboard.hangulTarget, null);
    assert.deepEqual(keyboard.keyboardMode, mode({ hangul: true }));
    keyboard.keyboardModeTold(mode({ hangul: false }));  // and after it, taken again
    assert.deepEqual(keyboard.keyboardMode, mode({ hangul: false }));
    delete api.answers.set_keyboard_hangul;
});

test("the input row's text is asked for as told, and set again at each look", async () => {
    keyboard.keyboardModeTold(mode({ batch: true }));
    const steam = steamKeyboard();
    keyboard.keyboards.add(steam);
    let held = "가나";
    api.answers.get_batch_text = () => Promise.resolve({ text: held });
    const asks = () => api.asked.filter((name) => name === "get_batch_text").length;
    const before = asks();

    row.followBatchText();  // not asked for yet
    await settle();
    assert.equal(asks(), before + 1);
    assert.equal(steam.hook.memoizedState.strText, "가나");

    // Steam empties the row as its layout changes: set again, without asking.
    steam.hook.memoizedState = { strText: "", nCursorPos: 0, bVisible: false };
    row.followBatchText();
    await settle();
    assert.equal(asks(), before + 1);
    assert.equal(steam.hook.memoizedState.strText, "가나");

    // Told it changed: asked for at once.
    held = "가나다";
    row.batchTextTold();
    await settle();
    assert.equal(asks(), before + 2);
    assert.equal(steam.hook.memoizedState.strText, "가나다");

    // Closed with an ask on its way, then open again: nothing from before shows
    // until it is asked for anew, not even that answer.
    let late;
    api.answers.get_batch_text = () => new Promise((resolve) => { late = resolve; });
    row.batchTextTold();
    steam.manager.IsShowingVirtualKeyboard.Value = false;
    row.followBatchText();
    steam.hook.memoizedState = { strText: "", nCursorPos: 0, bVisible: false };
    steam.manager.IsShowingVirtualKeyboard.Value = true;
    let last;
    api.answers.get_batch_text = () => new Promise((resolve) => { last = resolve; });
    row.followBatchText();  // the old ask is still on its way: none sent yet
    assert.equal(asks(), before + 3);
    late({ seq: nextSeq(), text: "가나다라" });  // the answer to it comes now: newer, but from before the closing
    await settle();
    assert.equal(asks(), before + 4);  // asked anew
    assert.equal(steam.hook.memoizedState.strText, "");

    last({ text: "" });
    await settle();
    keyboard.keyboards.delete(steam);
    delete api.answers.get_batch_text;
});

test("going to English, the row is not set again, nor from an answer older than a change", async () => {
    keyboard.keyboardModeTold(mode({ batch: true, hangul: true }));
    const steam = steamKeyboard();
    keyboard.keyboards.add(steam);
    api.answers.get_batch_text = () => Promise.resolve({ text: "가나" });
    row.batchTextTold();
    await settle();
    assert.equal(steam.hook.memoizedState.strText, "가나");

    // The globe key: Steam empties the row as its layout changes, and the daemon is
    // about to send what is held.
    keyboard.keyboardState(steam).toEnglish = true;
    steam.hook.memoizedState = { strText: "", nCursorPos: 0, bVisible: false };
    steam.hook.shown.length = 0;
    row.followBatchText();
    await settle();
    // Told it was sent while an ask is on its way: that ask's answer is older, by its number.
    let older;
    api.answers.get_batch_text = () => new Promise((resolve) => { older = resolve; });
    row.batchTextTold(nextSeq());
    let read = nextSeq();  // as the ask reads the text, before it was sent
    api.answers.get_batch_text = () => Promise.resolve({ seq: nextSeq(), text: "" });
    row.batchTextTold(nextSeq());
    older({ seq: read, text: "가나" });
    await settle();
    keyboard.keyboardState(steam).toEnglish = false;
    row.followBatchText();
    await settle();
    // The same out of a switch.
    api.answers.get_batch_text = () => new Promise((resolve) => { older = resolve; });
    row.batchTextTold(nextSeq());
    read = nextSeq();
    api.answers.get_batch_text = () => Promise.resolve({ seq: nextSeq(), text: "" });
    row.batchTextTold(nextSeq());
    older({ seq: read, text: "가나" });
    await settle();
    assert.deepEqual(steam.hook.shown.filter((text) => text), []);  // never shown again
    steam.manager.IsShowingVirtualKeyboard.Value = false;
    keyboard.updateKeyboards();
    keyboard.keyboards.delete(steam);
    delete api.answers.get_batch_text;
});

test("the keyboards are matched to the mode at each look, though it is asked for less often", () => {
    keyboard.keyboardModeTold(mode({ active: true }));  // just told: not asked for at the next look
    const steam = steamKeyboard();
    keyboard.keyboards.add(steam);
    const asks = () => api.asked.filter((name) => name === "get_keyboard_mode").length;
    const before = asks();
    assert.equal(keyboard.keyboardOpenForGame, false);
    keyboard.followKeyboardMode();  // the keyboard opened since it was told
    assert.equal(asks(), before);
    assert.equal(keyboard.keyboardOpenForGame, true);

    // Not while a switch is on its way: as before, it waits for the switch's answer.
    steam.manager.IsShowingVirtualKeyboard.Value = false;
    api.answers.set_keyboard_hangul = () => new Promise(() => {});
    keyboard.switchHangulMode(true);
    keyboard.followKeyboardMode();
    assert.equal(keyboard.keyboardOpenForGame, true);
    keyboard.keyboards.delete(steam);
    delete api.answers.set_keyboard_hangul;
});

test("closed in Hangul, the keyboard opens in it again, unless the mode was chosen meanwhile", async () => {
    const switched = [];
    api.answers.set_keyboard_hangul = (on) => {
        switched.push(on);
        return Promise.resolve(mode({ hangul: on, english_on_close: true }));
    };
    await keyboard.switchHangulMode(false);  // done with any switch left on its way
    keyboard.keyboardModeTold(mode({ english_on_close: false }));
    keyboard.updateKeyboards();  // no keyboard open to begin with
    const steam = steamKeyboard();
    keyboard.keyboards.add(steam);
    const open = async (shown) => {
        steam.manager.IsShowingVirtualKeyboard.Value = shown;
        keyboard.updateKeyboards();
        await settle();
    };
    const closeInHangul = async () => {
        keyboard.keyboardModeTold(mode({ hangul: true, english_on_close: true }));
        await open(true);
        await open(false);  // closing goes to English
        assert.equal(keyboard.keyboardMode.hangul, false);
        switched.length = 0;
    };

    await closeInHangul();
    await open(true);
    assert.deepEqual(switched, [true]);  // nothing chosen: back to Hangul

    // A toggle key to Hangul and back to English, each told.
    await closeInHangul();
    keyboard.keyboardModeTold(mode({ hangul: true, english_on_close: true }));
    keyboard.keyboardModeTold(mode({ hangul: false, english_on_close: true }));
    await open(true);
    assert.deepEqual(switched, []);
    assert.equal(keyboard.keyboardMode.hangul, false);

    // The same, the backend telling only of where it ended: the panel's button says so.
    await closeInHangul();
    keyboard.modeChosenWhileClosed();
    await open(true);
    assert.deepEqual(switched, []);

    // Asked for rather than told.
    await closeInHangul();
    api.answers.get_keyboard_mode = () => Promise.resolve(mode({ hangul: true, english_on_close: true }));
    keyboard.askKeyboardMode();
    await settle();
    keyboard.keyboardModeTold(mode({ hangul: false, english_on_close: true }));
    await open(true);
    assert.deepEqual(switched, []);

    await open(false);
    keyboard.keyboards.delete(steam);
    delete api.answers.set_keyboard_hangul;
    delete api.answers.get_keyboard_mode;
});

test("the globe key pressed again while the layout switches goes back the other way", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const switched = [];
    api.answers.set_keyboard_hangul = (on) => {
        switched.push(on);
        return Promise.resolve(mode({ hangul: on }));
    };
    await keyboard.switchHangulMode(false);  // done with any switch left on its way
    // A Steam keyboard of its own class, as patched, whose globe key goes from one
    // layout to the other.
    class Keyboard {}
    let globes = 0;
    let showAfter = 0;  // how long Steam takes to show a globe key's layout
    const own = {
        TypeKeyInternal(key) {
            assert.equal(key.strKey, keyboard.GLOBE_KEY);
            globes += 1;
            const show = () => {
                const name = this.state.standardLayout.name === "english" ? keyboard.KOREAN_LAYOUT : "english";
                this.state = { ...this.state, standardLayout: { name } };
            };
            if (showAfter) setTimeout(show, showAfter);
            else show();
        },
    };
    keyboard.patchedKeyboardClasses.set(Keyboard.prototype, own);
    const steam = Object.assign(Object.create(Keyboard.prototype), steamKeyboard());
    steam.state.standardLayout = { name: "english" };
    const step = async () => {
        t.mock.timers.tick(keyboard.LAYOUT_SWITCH_STEP_MS);
        await new Promise((resolve) => setImmediate(resolve));  // setTimeout is the mock's
    };
    const press = async (times, korean, toHangul) => {
        keyboard.keyboardModeTold(mode({ hangul: steam.state.standardLayout.name === keyboard.KOREAN_LAYOUT }));
        globes = 0;
        switched.length = 0;
        for (let i = 0; i < times; i++) keyboard.pressGlobe(steam, own);  // before the next step looks
        if (!showAfter) assert.equal(globes, times);  // each at once, as Steam's own
        for (let i = 0; i < 20; i++) await step();
        assert.equal(keyboard.showsKorean(steam), korean, `${times} presses`);
        assert.equal(keyboard.keyboardState(steam).switching, false);
        assert.deepEqual(switched, toHangul === null ? [] : [toHangul]);
        return globes;
    };

    assert.equal(await press(1, true, true), 1);  // as before
    assert.equal(await press(1, false, false), 1);
    assert.equal(await press(2, false, null), 2);  // there and back: no switch asked for
    assert.equal(await press(3, true, true), 3);

    // Steam showing each a little late: not pressed again before it shows, which
    // would go one layout past.
    showAfter = 2 * keyboard.LAYOUT_SWITCH_STEP_MS;
    assert.equal(await press(1, false, false), 1);
    assert.equal(await press(2, false, null), 2);

    keyboard.patchedKeyboardClasses.delete(Keyboard.prototype);
    delete api.answers.set_keyboard_hangul;
});

// Steam's layouts by its numbers, in the order its globe key goes through them.
const LAYOUTS = [[0, "qwerty"], [27, "dvorak"], [12, "japanese"], [13, "korean"], [18, "russian"]]
    .map(([layout, name]) => ({ layout, name }));

// Steam's keyboard settings: one object, which src/ keeps once found.
let layoutSettings = null;

// A keyboard open on the game with these layouts chosen, its class patched as Steam's:
// the globe key tells it of the next one by setState, which shows `showAfter` ms later.
// `press` is a globe key, `type` another; what reaches the game is in `typed`, a
// letter for Hangul as it went out, a key left to Steam with the layout it was typed on.
// `steam.tells` off, it changes the layout some other way; `steam.takes` off, not at all.
async function cyclingKeyboard(t, { chosen, current = "qwerty", hangul = false, showAfter = 0, answerAfter = 10, fields = {}, tells = true }) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const { findModule } = globalThis.DFL;
    layoutSettings = chosen && { selectedLayouts: chosen, currentLayout: LAYOUTS.find(({ name }) => name === current).layout };
    globalThis.DFL.findModule = (filter) => filter({ store: { GetKeyboardLayoutSettings: () => layoutSettings } });
    internals.keyboardLayouts();  // found once, and kept
    const switched = [];
    const typed = [];
    let daemon = hangul;
    api.answers.set_keyboard_hangul = (on) => new Promise((resolve) => {
        switched.push(on);
        setTimeout(() => {
            daemon = on;
            resolve(mode({ ...fields, hangul: on }));
        }, answerAfter);
    });
    let at = current;
    let globes = 0;
    class Component {
        setState(update) {
            const commit = () => { this.state = { ...this.state, ...(typeof update === "function" ? update(this.state) : update) }; };
            if (update?.standardLayout && showAfter) setTimeout(commit, showAfter);
            else commit();
        }
    }
    class Keyboard extends Component {
        TypeKeyInternal(key) {
            if (key.strKey !== keyboard.GLOBE_KEY) {
                // As Steam's: through IBus where it has a context, with whatever engine is on.
                const by = this.context ? `steam ${this.context.engine}` : daemon ? "hangul" : "plain";
                typed.push(`${key.strKey}:${this.state.standardLayout.name}:${by}`);
                return;
            }
            globes += 1;
            if (!this.takes) return;
            const ring = LAYOUTS.filter(({ layout }) => !chosen?.length || chosen.includes(layout));
            const next = ring[(ring.findIndex(({ name }) => name === at) + 1) % ring.length];
            at = next.name;
            if (this.tells) this.setState({ standardLayout: next, bShowLayoutName: true });
            else setTimeout(() => { this.state = { ...this.state, standardLayout: next }; }, showAfter);
        }
    }
    const steam = Object.assign(new Keyboard(), steamKeyboard(), { tells, takes: true });
    steam.manager.HandleVirtualKeyDown = (letter) => typed.push(`${letter}:${daemon ? "hangul" : "plain"}`);
    steam.state.standardLayout = LAYOUTS.find(({ name }) => name === current);
    const flush = async () => {
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));  // setTimeout is the mock's
    };
    const wait = async (ms) => {
        for (let left = ms; left > 0; left -= 5) {
            t.mock.timers.tick(5);
            await flush();
        }
    };
    keyboard.switchHangulMode(false);  // done with any switch left on its way
    await wait(2 * answerAfter);
    daemon = hangul;
    keyboard.keyboardModeTold(mode({ ...fields, hangul }));
    keyboard.updateKeyboards();  // none open
    keyboard.patchKeyboardClass(steam);
    keyboard.keyboards.add(steam);
    keyboard.updateKeyboards();  // it opens
    await wait(600);
    switched.length = 0;
    globes = 0;
    return {
        steam, switched, typed, wait,
        globes: () => globes,
        shows: () => steam.state.standardLayout.name,
        press: () => steam.TypeKeyInternal({ strKey: keyboard.GLOBE_KEY }),
        type: (strKey, strKeycode) => steam.TypeKeyInternal({ strKey, strKeycode }),
        // A physical Hangul key, or the panel's card: the backend tells of the mode.
        hangulKey: () => {
            daemon = !daemon;
            keyboard.keyboardModeTold(mode({ ...fields, hangul: daemon }));
        },
        open: async (shown) => {
            steam.manager.IsShowingVirtualKeyboard.Value = shown;
            keyboard.updateKeyboards();
            await wait(600);
        },
        done: async () => {
            steam.manager.IsShowingVirtualKeyboard.Value = false;
            keyboard.updateKeyboards();
            await wait(600);
            keyboard.keyboards.delete(steam);
            keyboard.unpatchKeyboardClasses();
            layoutSettings = null;  // not read in the tests after
            globalThis.DFL.findModule = findModule;
            delete api.answers.set_keyboard_hangul;
            keyboard.keyboardModeTold(mode({}));
            t.mock.timers.reset();  // for another keyboard in the same test
        },
    };
}

test("with the Korean layout and two others the globe key goes one on at each press, the mode with what shows", async (t) => {
    const at = await cyclingKeyboard(t, { chosen: [0, 13, 18] });
    const seen = [];
    for (let i = 0; i < 4; i++) {
        at.press();
        await at.wait(600);
        seen.push([at.shows(), keyboard.keyboardMode.hangul]);
    }
    assert.deepEqual(seen, [["korean", true], ["russian", false], ["qwerty", false], ["korean", true]]);
    assert.equal(at.globes(), 4);
    assert.deepEqual(at.switched, [true, false, true]);  // none between two that are not Korean
    await at.done();
});

test("pressed quickly, the globe key counts each time, and the mode ends as the layout does", async (t) => {
    for (const showAfter of [0, 40]) {
        const at = await cyclingKeyboard(t, { chosen: [0, 13, 18], showAfter });
        for (const [presses, layout, hangul] of [[2, "russian", false], [2, "korean", true], [3, "korean", true], [1, "russian", false]]) {
            for (let i = 0; i < presses; i++) at.press();
            await at.wait(600);
            assert.equal(at.shows(), layout, `${presses} presses, shown after ${showAfter}`);
            assert.equal(keyboard.keyboardMode.hangul, hangul);
        }
        assert.equal(at.globes(), 8);
        await at.done();
    }
});

test("what is typed right after the globe key waits for the mode of the layout it goes to", async (t) => {
    const at = await cyclingKeyboard(t, { chosen: [0, 13, 18], answerAfter: 60 });
    at.press();  // to Korean: the daemon has not taken it yet
    at.type("ㄱ", "19");
    at.type("ㅏ", "37");
    assert.deepEqual(at.typed, []);
    await at.wait(600);
    assert.deepEqual(at.typed, ["r:hangul", "k:hangul"]);
    at.typed.length = 0;
    at.press();  // to Russian: typed as it shows, once nothing composes it
    at.type("ф", "30");
    assert.deepEqual(at.typed, []);
    await at.wait(600);
    assert.deepEqual(at.typed, ["ф:russian:plain"]);
    await at.done();
});

test("a look between the change being told and its showing does not turn the mode back", async (t) => {
    const at = await cyclingKeyboard(t, { chosen: [0, 13, 18], showAfter: 60, answerAfter: 5 });
    at.press();
    await at.wait(20);  // the mode's answer, which looks at the keyboards, has come
    assert.equal(at.shows(), "qwerty");
    keyboard.updateKeyboards();
    await at.wait(600);
    assert.equal(at.shows(), "korean");
    assert.deepEqual(at.switched, [true]);
    await at.done();
});

test("with three layouts the Hangul key goes between the Korean and the English one, past the others", async (t) => {
    const at = await cyclingKeyboard(t, { chosen: [0, 13, 18], current: "russian" });
    assert.equal(at.shows(), "russian");  // opened on it in English: left so
    at.hangulKey();
    await at.wait(600);
    assert.equal(at.shows(), "korean");
    at.hangulKey();
    await at.wait(600);
    assert.equal(at.shows(), "qwerty");
    assert.equal(keyboard.keyboardMode.hangul, false);
    assert.deepEqual(at.switched, []);  // the mode was changed already
    await at.done();
});

test("out of Hangul the Hangul key goes to the English layout typed on last, or with none to the next", async (t) => {
    const two = await cyclingKeyboard(t, { chosen: [0, 27, 13], current: "dvorak" });
    two.type("a", "30");
    two.hangulKey();
    await two.wait(600);
    two.hangulKey();
    await two.wait(600);
    assert.equal(two.shows(), "dvorak");
    await two.done();
    const none = await cyclingKeyboard(t, { chosen: [12, 13, 18], current: "korean", hangul: true });
    none.hangulKey();
    await none.wait(600);
    assert.equal(none.shows(), "russian");
    await none.done();
});

test("the globe key during a Hangul key's switch ends it, and goes one on", async (t) => {
    const at = await cyclingKeyboard(t, { chosen: [0, 12, 13, 18], current: "russian", showAfter: 20 });
    at.hangulKey();  // russian, qwerty, japanese, korean
    await at.wait(25);
    assert.equal(at.shows(), "qwerty");
    at.press();
    await at.wait(600);
    assert.equal(at.shows(), "japanese");  // not on to the Korean one
    assert.equal(keyboard.keyboardState(at.steam).switching, false);
    assert.equal(keyboard.keyboardMode.hangul, false);
    await at.done();
});

test("closed and opened again, a keyboard with three layouts is on the mode's", async (t) => {
    const at = await cyclingKeyboard(t, { chosen: [0, 13, 18], fields: { english_on_close: true } });
    at.press();
    await at.wait(600);
    await at.open(false);
    assert.equal(keyboard.keyboardMode.hangul, false);
    await at.open(true);
    assert.equal(at.shows(), "korean");
    assert.equal(keyboard.keyboardMode.hangul, true);
    at.press();
    await at.wait(600);
    await at.open(false);
    await at.open(true);
    assert.equal(at.shows(), "russian");
    assert.equal(keyboard.keyboardMode.hangul, false);
    await at.done();
});

test("with two layouts of which one is not English, ones that cannot be read, or in Remote Play, the globe key is Hangul and English alone", async (t) => {
    for (const [chosen, fields, cycles] of [[[13, 18], {}, false], [null, {}, false], [[0, 13], { remote: true }, false], [[0, 13, 18], { remote: true }, false], [[0, 13], {}, true], [[], {}, true], [[0, 12, 18], {}, false]]) {
        const at = await cyclingKeyboard(t, { chosen, fields, current: chosen?.includes(0) === false && chosen.length ? "russian" : "qwerty" });
        assert.equal(keyboard.cycledLayouts(at.steam) !== null, cycles, JSON.stringify([chosen, fields]));
        if (!cycles && !fields.remote && chosen?.length === 2) {
            at.press();
            at.press();  // before it looks: there and back, with no switch asked for
            await at.wait(600);
            assert.deepEqual([at.shows(), at.switched], ["russian", []]);
        }
        await at.done();
    }
});

test("with the Korean and an English layout the mode goes with the layout Steam tells of", async (t) => {
    const at = await cyclingKeyboard(t, { chosen: [0, 13], showAfter: 40 });
    assert.deepEqual(keyboard.cycledLayouts(at.steam), [0, 13]);
    for (const [layout, hangul] of [["korean", true], ["qwerty", false]]) {
        at.press();
        assert.equal(keyboard.hangulTarget, hangul);  // before it shows
        await at.wait(600);
        assert.equal(at.shows(), layout);
        assert.equal(keyboard.keyboardMode.hangul, hangul);
    }
    for (let i = 0; i < 5; i++) at.press();
    await at.wait(600);
    assert.deepEqual([at.shows(), keyboard.keyboardMode.hangul, at.globes()], ["korean", true, 7]);
    at.hangulKey();
    await at.wait(600);
    assert.equal(at.shows(), "qwerty");
    assert.equal(keyboard.globeFallback, false);
    await at.done();
});

// What the fallback says in Steam's console, kept out of the tests' output.
function warnings(t) {
    const said = t.mock.method(console, "warn", () => {});
    return () => said.mock.callCount();
}

test("a layout changed with Steam not telling of it is followed as it shows, with two as with three", async (t) => {
    const told = warnings(t);
    let times = 0;
    for (const showAfter of [0, 40, 100]) {
        for (const [chosen, round] of [
            [[0, 13], [["korean", true], ["qwerty", false], ["korean", true]]],
            [[0, 13, 18], [["korean", true], ["russian", false], ["qwerty", false], ["korean", true]]],
        ]) {
            const at = await cyclingKeyboard(t, { chosen, showAfter, tells: false });
            for (const [layout, hangul] of round) {
                at.press();
                await at.wait(showAfter + 60);  // sooner than the 500 ms look
                assert.deepEqual([at.shows(), keyboard.keyboardMode.hangul], [layout, hangul], `${chosen}, shown after ${showAfter}`);
                assert.equal(keyboard.globeFallback, true);
            }
            assert.equal(at.globes(), round.length);
            assert.equal(keyboard.cycledLayouts(at.steam) === null, chosen.length === 2);  // as before the layouts were gone through
            assert.equal(told(), times += 1);  // said once
            at.hangulKey();
            await at.wait(600);
            assert.equal(at.shows() === "korean", keyboard.keyboardMode.hangul);
            await at.done();
            assert.equal(keyboard.globeFallback, false);  // anew as the plugin is loaded again
        }
    }
});

test("with Steam not telling, quick presses end in the mode of the layout that shows", async (t) => {
    warnings(t);
    for (const chosen of [[0, 13], [0, 13, 18]]) {
        for (const showAfter of [0, 40]) {
            const at = await cyclingKeyboard(t, { chosen, showAfter, tells: false });
            for (const presses of [2, 3, 1, 4, 5]) {
                for (let i = 0; i < presses; i++) {
                    at.press();
                    await at.wait(10);
                }
                await at.wait(600);
                assert.equal(keyboard.keyboardMode.hangul, at.shows() === "korean", `${chosen}, ${presses} presses, shown after ${showAfter}`);
            }
            await at.done();
        }
    }
});

test("typed as soon as a layout not told of shows, a letter waits for its mode", async (t) => {
    warnings(t);
    for (const chosen of [[0, 13], [0, 13, 18]]) {
        const at = await cyclingKeyboard(t, { chosen, tells: false, answerAfter: 60 });
        at.press();
        await at.wait(5);  // it shows, before the next look
        assert.equal(at.shows(), "korean");
        at.type("ㄱ", "19");
        assert.deepEqual(at.typed, []);
        await at.wait(600);
        assert.deepEqual(at.typed, ["r:hangul"]);
        await at.done();
    }
});

test("a globe key that changes no layout is not taken for one Steam did not tell of", async (t) => {
    const told = warnings(t);
    for (const chosen of [[0, 13], [0, 13, 18]]) {
        const at = await cyclingKeyboard(t, { chosen });
        at.steam.takes = false;
        at.press();
        await at.wait(600);
        assert.deepEqual([at.shows(), keyboard.keyboardMode.hangul, keyboard.globeFallback], ["qwerty", false, false]);
        at.steam.takes = true;
        at.press();
        await at.wait(600);
        assert.deepEqual([at.shows(), keyboard.keyboardMode.hangul, keyboard.globeFallback], ["korean", true, false]);
        await at.done();
    }
    assert.equal(told(), 0);
});

test("a keyboard closed right after the globe key is looked at no more", async (t) => {
    const told = warnings(t);
    const at = await cyclingKeyboard(t, { chosen: [0, 13], showAfter: 60, tells: false });
    at.press();
    at.steam.manager.IsShowingVirtualKeyboard.Value = false;
    await at.wait(200);
    assert.equal(keyboard.globeFallback, false);
    assert.equal(told(), 0);
    assert.deepEqual(at.switched, []);
    await at.done();
});

// The backend's answers one by one, in the order the test gives them.
function answeredByHand() {
    const asks = [];
    api.answers.set_keyboard_hangul = (on) => new Promise((resolve) => {
        asks.push({ on, answer: () => resolve(mode({ hangul: on })) });
    });
    return asks;
}

test("Steam's Hangul engine left on under an English layout does not get what is typed into the game", async (t) => {
    for (const chosen of [[0, 13], [0, 13, 18]]) {
        const at = await cyclingKeyboard(t, { chosen });
        const context = at.steam.context = { engine: "hangul" };
        at.type("r", "19");
        assert.equal(at.steam.context, context);  // only for the key
        assert.deepEqual(at.typed, ["r:qwerty:plain"]);
        // In a text field of Steam's own, Steam's as it is.
        at.steam.manager.m_ActiveElementProps = { strEnterKeyLabel: "" };
        at.type("r", "19");
        assert.deepEqual(at.typed.splice(1), ["r:qwerty:steam hangul"]);
        at.steam.manager.m_ActiveElementProps = {};
        await at.done();
    }
});

test("a layout with an engine of its own still types through it, and one without does not", async (t) => {
    const at = await cyclingKeyboard(t, { chosen: [0, 12, 13, 18], current: "russian" });
    at.steam.context = { engine: "anthy" };
    at.type("ф", "30");
    at.press();
    await at.wait(100);
    at.press();
    await at.wait(100);
    assert.equal(at.shows(), "japanese");
    at.type("a", "30");
    assert.deepEqual(at.typed, ["ф:russian:plain", "a:japanese:steam anthy"]);
    await at.done();
});

test("a key held while switching to English goes as the layout it was typed on does, the context put back if it fails", async (t) => {
    const at = await cyclingKeyboard(t, { chosen: [0, 13], current: "korean", hangul: true, answerAfter: 60 });
    const context = at.steam.context = { engine: "hangul" };
    at.press();
    await at.wait(40);
    at.type("r", "19");
    assert.deepEqual(at.typed, []);
    await at.wait(100);
    assert.deepEqual(at.typed, ["r:qwerty:plain"]);
    const failing = { TypeKeyInternal() { assert.equal(this.context, null); throw new Error("no"); } };
    assert.throws(() => keyboard.typeAsShown(at.steam, failing, { strKey: "r" }), /no/);
    assert.equal(at.steam.context, context);
    await at.done();
});

test("pressed on before Hangul is answered for, what is typed waits for English all the same", async (t) => {
    const at = await cyclingKeyboard(t, { chosen: [0, 13, 18] });
    const asks = answeredByHand();
    at.press();
    at.press();  // Hangul may have come on meanwhile: its answer is not taken any more
    at.type("ф", "30");
    assert.deepEqual(asks.map(({ on }) => on), [true, false]);
    assert.deepEqual(at.typed, []);
    asks[0].answer();
    await at.wait(50);
    assert.deepEqual(at.typed, []);
    asks[1].answer();
    await at.wait(50);
    assert.deepEqual(at.typed, ["ф:russian:plain"]);
    await at.done();
});

test("an answer to an earlier switch the same way is not taken as the last one's", async (t) => {
    const at = await cyclingKeyboard(t, { chosen: [0, 13, 18] });
    const asks = answeredByHand();
    for (let i = 0; i < 4; i++) at.press();  // Korean, Russian, English, Korean
    at.type("ㄱ", "19");
    assert.deepEqual(asks.map(({ on }) => on), [true, false, true]);
    asks[0].answer();
    asks[1].answer();
    await at.wait(50);
    assert.equal(keyboard.hangulTarget, true);
    assert.deepEqual(at.typed, []);
    asks[2].answer();
    await at.wait(50);
    assert.equal(keyboard.hangulTarget, null);
    assert.equal(at.typed.length, 1);
    await at.done();
});

// Two layouts: the Korean and an English one, gone through as Steam tells of them, and
// the Korean and another, between which a switch looks until the layout shows.
const TWO_LAYOUTS = [[[0, 13], "qwerty"], [[13, 18], "russian"]];

test("with two layouts, back to Korean before the other is answered for, a letter waits for Hangul", async (t) => {
    for (const [chosen] of TWO_LAYOUTS) {
        const at = await cyclingKeyboard(t, { chosen, current: "korean", hangul: true });
        const asks = answeredByHand();
        at.press();
        await at.wait(40);  // seen to have left Korean
        at.press();
        at.type("ㄱ", "19");  // on the Korean layout, which a switch has yet to see
        asks[0].answer();
        await at.wait(50);
        assert.deepEqual(asks.map(({ on }) => on), [false, true]);
        assert.deepEqual(at.typed, []);
        asks[1].answer();
        await at.wait(50);
        assert.deepEqual(at.typed.map((typed) => typed.split(":")[0]), ["r"]);  // as a letter, not Steam's own Hangul
        await at.done();
    }
});

test("with two layouts, there and back while leaving Hangul is asked for, a key still waits for the last answer", async (t) => {
    for (const [chosen, other] of TWO_LAYOUTS) {
        const at = await cyclingKeyboard(t, { chosen, current: "korean", hangul: true });
        const asks = answeredByHand();
        at.press();
        await at.wait(40);
        at.type("r", "19");
        at.press();
        at.press();
        await at.wait(100);
        assert.equal(at.shows(), other);
        // Told of each layout, the mode is asked for with each.
        assert.deepEqual(asks.map(({ on }) => on), chosen.includes(0) ? [false, true, false] : [false]);
        for (const { answer } of asks) {
            assert.deepEqual(at.typed, []);
            answer();
            await at.wait(50);
        }
        assert.deepEqual(at.typed.map((typed) => typed.split(":").slice(0, 2)), [["r", other]]);
        await at.done();
    }
});

test("a letter typed on the way to Korean does not stay behind when pressed back at once", async (t) => {
    for (const [chosen, other] of TWO_LAYOUTS) {
        const at = await cyclingKeyboard(t, { chosen, current: other });
        at.press();
        at.type("ㄱ", "19");
        at.press();
        await at.wait(600);
        assert.equal(at.shows(), other);
        assert.deepEqual(at.typed, ["r:plain"]);
        assert.equal(keyboard.heldLetters.length + keyboard.heldKeys.length, 0);
        await at.done();
    }
});

test("a keyboard opening is matched to the mode as soon as it shows, not at the next look", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    const tick = async (ms) => {
        t.mock.timers.tick(ms);
        await flush();
    };
    api.answers.set_keyboard_hangul = (on) => Promise.resolve(mode({ hangul: on }));
    api.answers.get_keyboard_mode = () => Promise.resolve(mode({ hangul: false }));
    await keyboard.switchHangulMode(false);  // done with any switch left on its way
    keyboard.keyboardModeTold(mode({ hangul: false }));
    keyboard.updateKeyboards();  // none open
    // Closed on the Korean layout, then English chosen: Steam opens it on Korean.
    class Keyboard {}
    let globes = 0;
    const own = {
        TypeKeyInternal() {
            globes += 1;
            const name = this.state.standardLayout.name === "english" ? keyboard.KOREAN_LAYOUT : "english";
            this.state = { ...this.state, standardLayout: { name } };
        },
    };
    keyboard.patchedKeyboardClasses.set(Keyboard.prototype, own);
    const steam = Object.assign(Object.create(Keyboard.prototype), steamKeyboard());
    steam.state.standardLayout = { name: keyboard.KOREAN_LAYOUT };
    steam.manager.IsShowingVirtualKeyboard.Value = false;
    keyboard.keyboards.add(steam);

    keyboard.keyboardShowing();  // Steam tells of it before it shows
    await tick(2 * keyboard.OPENING_LOOK_MS);
    assert.equal(globes, 0);
    steam.manager.IsShowingVirtualKeyboard.Value = true;  // shown now
    for (let i = 0; i < 4; i++) await tick(keyboard.OPENING_LOOK_MS);
    assert.equal(keyboard.keyboardOpenForGame, true);
    assert.equal(steam.state.standardLayout.name, "english");
    assert.equal(globes, 1);
    assert.equal(keyboard.openingLook, undefined);  // no more looks once open

    // Opening for good: the looks give up.
    steam.manager.IsShowingVirtualKeyboard.Value = false;
    keyboard.updateKeyboards();
    keyboard.keyboardShowing();
    for (let i = 0; i < keyboard.OPENING_LOOKS; i++) await tick(keyboard.OPENING_LOOK_MS);
    assert.equal(keyboard.openingLook, undefined);

    keyboard.keyboards.delete(steam);
    keyboard.patchedKeyboardClasses.delete(Keyboard.prototype);
    delete api.answers.set_keyboard_hangul;
    delete api.answers.get_keyboard_mode;
});

test("Caps Lock pressed again quickly in Remote Play switches the host each time, but once per press", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let sent = 0;
    api.answers.note_host_toggle = () => {
        sent += 1;
        return Promise.resolve();
    };
    const send = async () => {
        t.mock.timers.tick(0);
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));  // setTimeout is the mock's
    };
    keyboard.pressCapsOnce();
    keyboard.pressCapsOnce();  // the same press, by a second path
    await send();
    assert.equal(sent, 1);
    for (let i = 0; i < 3; i++) {  // presses 118ms apart, the shortest measured
        t.mock.timers.tick(118);
        keyboard.pressCapsOnce();
        await send();
    }
    assert.equal(sent, 4);
    t.mock.timers.tick(internals.HOST_TOGGLE_HOLD_MS);  // the last let go
    await internals.hostToggles;
    delete api.answers.note_host_toggle;
});

test("Right Alt for the host is let go before it goes down again, however quickly it is sent", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const steam = globalThis.SteamClient;
    const keys = [];  // each change of Right Alt, in order
    globalThis.SteamClient = { Input: { ControllerKeyboardSetKeyState: (key, down) => keys.push(`${key}:${down}`) } };
    let answer = null;  // the backend's answer to the first note, held back
    api.answers.note_host_toggle = () => (answer ? Promise.resolve() : new Promise((resolve) => { answer = resolve; }));
    const flush = async () => {
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));  // setTimeout is the mock's
    };
    const sent = [internals.sendHostToggle(), internals.sendHostToggle()];
    await flush();
    assert.deepEqual(keys, []);  // waiting for the backend
    answer();
    await flush();
    internals.sendHostToggle();  // the third, while the first is held
    for (let i = 0; i < 10; i++) {
        t.mock.timers.tick(internals.HOST_TOGGLE_HOLD_MS);
        await flush();
    }
    const down = `${internals.HOST_TOGGLE_KEY}:true`;
    const up = `${internals.HOST_TOGGLE_KEY}:false`;
    assert.deepEqual(keys, [down, up, down, up, down, up]);
    await Promise.all(sent);

    // A backend that never answers holds the key back a little only.
    keys.length = 0;
    api.answers.note_host_toggle = () => new Promise(() => {});
    internals.sendHostToggle();
    await flush();
    t.mock.timers.tick(internals.HOST_TOGGLE_NOTE_WAIT_MS);
    await flush();
    t.mock.timers.tick(internals.HOST_TOGGLE_HOLD_MS);
    await flush();
    assert.deepEqual(keys, [down, up]);

    globalThis.SteamClient = steam;
    delete api.answers.note_host_toggle;
});

test("in Remote Play the globe key's layout switches once its Right Alt is let go", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const steamClient = globalThis.SteamClient;
    const events = [];  // Right Alt and Steam's globe key, in order
    globalThis.SteamClient = { Input: { ControllerKeyboardSetKeyState: (key, down) => events.push(down ? "alt down" : "alt up") } };
    api.answers.note_host_toggle = () => Promise.resolve();
    api.answers.set_keyboard_hangul = (on) => Promise.resolve(mode({ hangul: on, remote: true }));
    class Keyboard {}
    const own = {
        TypeKeyInternal() {
            events.push("globe");
            const name = this.state.standardLayout.name === "english" ? keyboard.KOREAN_LAYOUT : "english";
            this.state = { ...this.state, standardLayout: { name } };
        },
    };
    keyboard.patchedKeyboardClasses.set(Keyboard.prototype, own);
    const steam = Object.assign(Object.create(Keyboard.prototype), steamKeyboard());
    steam.state.standardLayout = { name: "english" };
    keyboard.keyboardModeTold(mode({ remote: true }));
    const flush = async () => {
        for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));  // setTimeout is the mock's
    };

    keyboard.pressGlobe(steam, own);
    keyboard.pressGlobe(steam, own);  // again at once: both sent, one after the other
    for (let i = 0; i < 20; i++) {
        t.mock.timers.tick(keyboard.LAYOUT_SWITCH_STEP_MS);
        await flush();
    }
    assert.deepEqual(events, ["alt down", "alt up", "globe", "alt down", "alt up", "globe"]);
    assert.equal(keyboard.showsKorean(steam), false);  // there and back

    keyboard.patchedKeyboardClasses.delete(Keyboard.prototype);
    globalThis.SteamClient = steamClient;
    delete api.answers.note_host_toggle;
    delete api.answers.set_keyboard_hangul;
    keyboard.keyboardModeTold(mode({}));
});

test("each game's start is noted as Steam tells, and forgotten as it ends", () => {
    const steamClient = globalThis.SteamClient;
    let lifetime = null;
    globalThis.SteamClient = {
        GameSessions: { RegisterForAppLifetimeNotifications: (handler) => { lifetime = handler; return { unregister() {} }; } },
        Streaming: {},
    };
    api.answers.notify_change = () => Promise.resolve();
    const stop = internals.followSteamEvents();
    const before = Date.now();
    lifetime({ unAppID: 2860478149, nInstanceID: 1, bRunning: true });
    assert.ok(internals.gameStartedAt.get("2860478149") >= before);
    assert.ok(api.asked.includes("notify_change"));  // the backend woken as before
    lifetime({ unAppID: 2860478149, nInstanceID: 1, bRunning: false });
    assert.equal(internals.gameStartedAt.has("2860478149"), false);
    stop();
    globalThis.SteamClient = steamClient;
    delete api.answers.notify_change;
});

test("turning a game with no Wine program on goes on only once confirmed", async () => {
    const panel = await import("../../src/panel.ts");
    const shown = [];
    const showModal = globalThis.DFL.showModal;
    globalThis.DFL.showModal = (element) => shown.push(element);
    const props = () => shown.at(-1)[1];  // SP_REACT.createElement here gives [type, props, ...]

    const ok = panel.confirmWithoutWine();
    props().onOK();
    assert.equal(await ok, true);
    const cancelled = panel.confirmWithoutWine();
    props().onCancel();
    assert.equal(await cancelled, false);
    assert.equal(shown.length, 2);

    // The A that closed it, coming back as the panel shows again: dropped from when
    // it closed or the panel showed, whichever is later, as for the picker.
    const closed = panel.modalClosedAt;
    assert.ok(closed > 0);
    assert.equal(panel.modalEchoed(closed + panel.MODAL_ECHO_MS - 1), true);
    assert.equal(panel.modalEchoed(closed + panel.MODAL_ECHO_MS), false);  // a hand's press
    assert.equal(panel.modalEchoed(closed + panel.MODAL_RETURN_MS), false);

    // The A that opened it, reaching it as it appears: no answer, and nothing on.
    const findSP = globalThis.DFL.findSP;
    const page = { listeners: [], addEventListener(type, listener) { this.listeners.push(type); }, removeEventListener() {} };
    globalThis.DFL.findSP = () => ({ document: page });
    const early = panel.confirmWithoutWine();
    assert.deepEqual(page.listeners, ["vgp_onok"]);  // the page-level guard, as for the picker
    props().onOK();
    assert.equal(await early, false);
    globalThis.DFL.findSP = findSP;

    globalThis.DFL.showModal = showModal;
});

test("a dialog's close starts the time in which the press echoed back is dropped", async () => {
    const panel = await import("../../src/panel.ts");
    const before = Date.now();
    panel.noteModalClosed();
    assert.ok(panel.modalClosedAt >= before);
    assert.equal(panel.modalEchoed(Date.now()), true);
    assert.equal(panel.modalEchoed(panel.modalClosedAt + panel.MODAL_ECHO_MS), false);
});

test("the games to add are the library's Proton ones, each tool read from Steam", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const steamClient = globalThis.SteamClient;
    const tools = { 1: "proton_11", 2: "", 3: "steamlinuxruntime", 4: "Proton-GE Latest" };  // 5 never answers
    const unregistered = [];
    globalThis.SteamClient = { Apps: { RegisterForAppDetails: (appId, handler) => {
        if (appId in tools) queueMicrotask(() => handler({ strCompatToolName: tools[appId] }));
        return { unregister: () => unregistered.push(appId) };
    } } };
    globalThis.collectionStore = {
        localGamesCollection: { allApps: [1, 2, 3, 5, 6].map((appid) => ({ appid, display_name: `Game ${appid}`, app_type: 1, rt_last_time_played_or_installed: appid })) },
        deckDesktopApps: { allApps: [{ appid: 4, display_name: "Shortcut", app_type: 1073741824, rt_last_time_played_or_installed: 10 }] },
    };
    const found = internals.protonGames(new Set(["6"]));
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(internals.COMPAT_TOOL_WAIT_MS);
    assert.deepEqual((await found).map((game) => game.appid), [4, 1]);
    t.mock.timers.tick(0);
    assert.deepEqual(unregistered.sort(), [1, 2, 3, 4, 5]);  // each let go, the one with no answer too

    delete globalThis.collectionStore;
    assert.deepEqual(await internals.protonGames(new Set()), []);  // no store: no game
    globalThis.SteamClient = steamClient;
});

// Where changes are not told of, everything is asked for on the timers: the input
// row's text at each 60 ms look, the mode at each 500 ms look while it may be
// needed, and every 5 s otherwise. Whether the backend says it cannot send events,
// or this Decky has none.
async function askedOnTheTimers(t, told) {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const modeAsks = () => api.asked.filter((name) => name === "get_keyboard_mode").length;
    const textAsks = () => api.asked.filter((name) => name === "get_batch_text").length;
    api.answers.get_batch_text = () => Promise.resolve({ text: "가" });
    keyboard.keyboardModeTold(told({ active: true, batch: true }));
    const steam = steamKeyboard();
    keyboard.keyboards.add(steam);
    try {
        let before = textAsks();
        for (let look = 0; look < 3; look += 1) {
            row.followBatchText();
            await settle();
            t.mock.timers.tick(60);
        }
        assert.equal(textAsks(), before + 3);  // each look, not only as told

        before = modeAsks();
        for (let look = 0; look < 3; look += 1) {
            keyboard.followKeyboardMode();
            t.mock.timers.tick(500);
        }
        assert.equal(modeAsks(), before + 3);  // each look while it may be needed

        // Closed, and no game using the bridge: every 5 s.
        steam.manager.IsShowingVirtualKeyboard.Value = false;
        keyboard.keyboardModeTold(told({ active: false }));
        before = modeAsks();
        t.mock.timers.tick(4999);
        keyboard.followKeyboardMode();
        assert.equal(modeAsks(), before);
        t.mock.timers.tick(1);
        keyboard.followKeyboardMode();
        assert.equal(modeAsks(), before + 1);
    }
    finally {
        keyboard.keyboards.delete(steam);
        delete api.answers.get_batch_text;
        keyboard.keyboardModeTold(mode({ active: false }));
    }
}

test("told of changes, the row's text and the mode are asked for only now and then, idle every 30 s", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    api.answers.get_batch_text = () => Promise.resolve({ text: "가" });
    keyboard.keyboardModeTold(mode({ active: true, batch: true }));
    const steam = steamKeyboard();
    keyboard.keyboards.add(steam);
    const modeAsks = () => api.asked.filter((name) => name === "get_keyboard_mode").length;
    const textAsks = () => api.asked.filter((name) => name === "get_batch_text").length;
    row.batchTextTold();
    await settle();
    let before = textAsks();
    for (let look = 0; look < 3; look += 1) {
        row.followBatchText();
        await settle();
        t.mock.timers.tick(60);
    }
    assert.equal(textAsks(), before);
    keyboard.keyboardModeTold(mode({ active: true, batch: true }));
    before = modeAsks();
    keyboard.followKeyboardMode();
    t.mock.timers.tick(500);
    keyboard.followKeyboardMode();
    assert.equal(modeAsks(), before);

    // Closed, and no game using the bridge: every 30 s.
    steam.manager.IsShowingVirtualKeyboard.Value = false;
    keyboard.keyboardModeTold(mode({ active: false }));
    before = modeAsks();
    t.mock.timers.tick(5000);
    keyboard.followKeyboardMode();
    t.mock.timers.tick(24999);
    keyboard.followKeyboardMode();
    assert.equal(modeAsks(), before);
    t.mock.timers.tick(1);
    keyboard.followKeyboardMode();
    assert.equal(modeAsks(), before + 1);
    keyboard.keyboards.delete(steam);
    delete api.answers.get_batch_text;
    keyboard.keyboardModeTold(mode({ active: false }));
});

test("where the backend says it cannot tell of changes, they are asked for on the timers", async (t) => {
    await askedOnTheTimers(t, (fields) => mode({ ...fields, events: false }));
});

test("an answer from a backend that does not say it tells of changes counts as one that does not", async (t) => {
    await askedOnTheTimers(t, (fields) => {
        const { events: _events, ...answer } = mode(fields);
        return answer;
    });
});

test("with no events in this Decky, as in its API 1, they are asked for on the timers all the same", async (t) => {
    const restore = api.withoutEvents();
    try {
        assert.equal(keyboard.toldOfChanges(), false);
        await askedOnTheTimers(t, mode);  // though the backend says it sends them
    }
    finally {
        restore();
    }
});

test("an answer to an ask does not undo a mode told of while it was on its way", async () => {
    keyboard.keyboardModeTold(mode({ hangul: false, seq: nextSeq() }));
    let answer;
    api.answers.get_keyboard_mode = () => new Promise((resolve) => { answer = resolve; });
    keyboard.askKeyboardMode();
    const read = nextSeq();  // as the backend reads the mode for the answer
    const told = mode({ hangul: true, seq: nextSeq() });  // a physical keyboard's switch
    keyboard.keyboardModeTold(told);
    answer(mode({ hangul: false, seq: read }));  // read before it
    await settle();
    assert.deepEqual(keyboard.keyboardMode, told);

    // Told of nothing meanwhile: the answer is taken.
    keyboard.askKeyboardMode();
    const newer = mode({ hangul: false, english_on_close: true, seq: nextSeq() });
    answer(newer);
    await settle();
    assert.deepEqual(keyboard.keyboardMode, newer);
    delete api.answers.get_keyboard_mode;
    keyboard.keyboardModeTold(mode({ active: false }));
});

test("of modes told or answered out of order, the newest stays, and one without a number is taken", async () => {
    // Two asks on their way, answered the other way round.
    const answers = [];
    api.answers.get_keyboard_mode = () => new Promise((resolve) => { answers.push(resolve); });
    keyboard.askKeyboardMode();
    const first = nextSeq();
    keyboard.askKeyboardMode();
    const second = mode({ hangul: true, seq: nextSeq() });
    answers[1](second);
    answers[0](mode({ hangul: false, seq: first }));
    await settle();
    assert.deepEqual(keyboard.keyboardMode, second);
    delete api.answers.get_keyboard_mode;

    // Two events, the other way round.
    const earlier = nextSeq();
    const later = mode({ hangul: false, batch: true, seq: nextSeq() });
    keyboard.keyboardModeTold(later);
    keyboard.keyboardModeTold(mode({ hangul: true, seq: earlier }));
    assert.deepEqual(keyboard.keyboardMode, later);

    // From a backend that numbers none: taken, told or answered.
    keyboard.keyboardModeTold(mode({ hangul: true }));
    assert.deepEqual(keyboard.keyboardMode, mode({ hangul: true }));
    api.answers.get_keyboard_mode = () => Promise.resolve(mode({ hangul: false }));
    keyboard.askKeyboardMode();
    await settle();
    assert.deepEqual(keyboard.keyboardMode, mode({ hangul: false }));
    delete api.answers.get_keyboard_mode;
    keyboard.keyboardModeTold(mode({ active: false }));
});

test("an answer for the row newer than the last change told is taken without asking again, an older one asked for anew", async () => {
    keyboard.keyboardModeTold(mode({ batch: true }));
    const steam = steamKeyboard();
    keyboard.keyboards.add(steam);
    const asks = () => api.asked.filter((name) => name === "get_batch_text").length;
    const answers = [];
    api.answers.get_batch_text = () => new Promise((resolve) => { answers.push(resolve); });
    try {
        row.batchTextTold(nextSeq());
        const before = asks();
        // Told again while the ask is on its way, which reads after that change.
        row.batchTextTold(nextSeq());
        answers.shift()({ seq: nextSeq(), text: "가나" });
        await settle();
        assert.equal(asks(), before);  // it has the change: not asked again
        assert.equal(steam.hook.memoizedState.strText, "가나");

        // An answer read before the last change: dropped, and asked for anew.
        row.batchTextTold(nextSeq());
        const read = nextSeq();
        row.batchTextTold(nextSeq());
        answers.shift()({ seq: read, text: "가" });
        await settle();
        assert.equal(asks(), before + 2);
        assert.notEqual(steam.hook.memoizedState.strText, "가");
        answers.shift()({ seq: nextSeq(), text: "가나다" });
        await settle();
        assert.equal(steam.hook.memoizedState.strText, "가나다");

        // A change told older than the text the row has: nothing to ask.
        row.batchTextTold(read);
        await settle();
        assert.equal(asks(), before + 2);
        assert.equal(steam.hook.memoizedState.strText, "가나다");

        // Closed with an ask on its way: its answer is dropped, however new.
        row.batchTextTold(nextSeq());
        steam.manager.IsShowingVirtualKeyboard.Value = false;
        row.followBatchText();
        answers.shift()({ seq: nextSeq(), text: "가나다라" });
        await settle();
        assert.equal(row.batchText, null);
        assert.notEqual(steam.hook.memoizedState.strText, "가나다라");
    }
    finally {
        steam.manager.IsShowingVirtualKeyboard.Value = false;
        keyboard.updateKeyboards();
        keyboard.keyboards.delete(steam);
        delete api.answers.get_batch_text;
        keyboard.keyboardModeTold(mode({ active: false }));
    }
});

test("where the keyboard is comes from Steam's setting, measured only without it", () => {
    const steam = steamKeyboard();
    let measured = 0;
    const measure = steam.m_keyboardDiv.getBoundingClientRect;
    steam.m_keyboardDiv.getBoundingClientRect = () => { measured += 1; return measure(); };
    steam.manager.KeyboardLocation = "center-bottom";
    assert.equal(internals.keyboardAtTop(steam), false);
    steam.manager.KeyboardLocation = "center-top";
    assert.equal(internals.keyboardAtTop(steam), true);
    assert.equal(measured, 0);

    // No setting, as after a Steam update might be: measured from the element.
    delete steam.manager.KeyboardLocation;
    assert.equal(internals.keyboardAtTop(steam), false);  // its middle in the lower half
    steam.m_keyboardDiv.getBoundingClientRect = () => { measured += 1; return { top: 0, height: 300 }; };
    assert.equal(internals.keyboardAtTop(steam), true);
    assert.equal(measured, 2);
});

test("the row is set again while either copy of its hook lacks the text, and not once both have it", () => {
    const steam = steamKeyboard();
    // The fiber walked is the copy drawn before: it still has the row as last set,
    // while the one on the screen was emptied.
    const drawn = { memoizedState: { strText: "", nCursorPos: 0, bVisible: false }, next: null };
    steam.hook.memoizedState = { strText: " ", nCursorPos: 1, bVisible: true };
    steam._reactInternals.child.alternate = { memoizedState: drawn };
    const row = internals.findInputRowHook(steam);
    assert.equal(row.hook, steam.hook);
    assert.equal(row.alternate, drawn);
    internals.setInputRow(row, " ");
    assert.deepEqual(steam.hook.shown, [" "]);  // set again
    drawn.memoizedState = { strText: " ", nCursorPos: 1, bVisible: true };
    internals.setInputRow(row, " ");
    assert.deepEqual(steam.hook.shown, [" "]);  // both have it: not again
});

test("at the top the row stays, empty, as the keyboard opens and as it goes to English", async () => {
    keyboard.keyboardModeTold(mode({ batch: true, hangul: true }));
    const steam = steamKeyboard();
    steam.manager.KeyboardLocation = "center-top";
    keyboard.keyboards.add(steam);
    let answer;
    api.answers.get_batch_text = () => new Promise((resolve) => { answer = resolve; });
    steam.manager.IsShowingVirtualKeyboard.Value = false;
    row.followBatchText();  // closed: what was held is forgotten
    steam.manager.IsShowingVirtualKeyboard.Value = true;
    row.followBatchText();  // just opened: nothing asked for has come yet
    assert.deepEqual(steam.hook.shown, [" "]);

    answer({ text: "가" });
    await settle();
    assert.deepEqual(steam.hook.shown, [" ", "가"]);
    // The globe key: going to English, what is held is not shown again, but the row stays.
    keyboard.keyboardState(steam).toEnglish = true;
    steam.hook.memoizedState = { strText: "", nCursorPos: 0, bVisible: false };
    row.followBatchText();
    assert.deepEqual(steam.hook.shown, [" ", "가", " "]);

    // At the bottom, as before: nothing while nothing is to show.
    keyboard.keyboardState(steam).toEnglish = false;
    steam.manager.KeyboardLocation = "center-bottom";
    steam.hook.memoizedState = { strText: "", nCursorPos: 0, bVisible: false };
    steam.hook.shown.length = 0;
    row.batchTextTold();
    assert.deepEqual(steam.hook.shown, []);
    answer({ text: "" });
    await settle();
    steam.manager.IsShowingVirtualKeyboard.Value = false;
    keyboard.updateKeyboards();
    keyboard.keyboards.delete(steam);
    delete api.answers.get_batch_text;
    keyboard.keyboardModeTold(mode({ active: false }));
});

test("the row Steam empties is put back as the page changes, drawn at once, while a game holds text for it", async () => {
    keyboard.keyboardModeTold(mode({ batch: true }));
    const steam = steamKeyboard();
    steam.manager.KeyboardLocation = "center-top";
    const watches = [];
    const page = globalThis.document;
    const { querySelector } = page;
    page.body = { isConnected: true };
    page.defaultView = {
        MutationObserver: class {
            constructor(changed) { this.changed = changed; this.connected = false; watches.push(this); }
            observe(target, options) { this.connected = true; this.options = options; }
            disconnect() { this.connected = false; }
        },
    };
    let drawn = 0;
    globalThis.SP_REACTDOM = { flushSync: (change) => { drawn += 1; change(); } };
    keyboard.keyboards.add(steam);
    api.answers.get_batch_text = () => Promise.resolve({ text: "" });
    try {
        row.followBatchText();
        await settle();
        assert.equal(watches.length, 1);
        assert.deepEqual(watches[0].options, { childList: true, subtree: true });
        steam.hook.shown.length = 0;

        // Steam's input engine empties it: put back within the change, drawn at once.
        steam.hook.memoizedState = { strText: "", nCursorPos: 0, bVisible: false };
        watches[0].changed();
        assert.deepEqual(steam.hook.shown, [" "]);
        assert.equal(drawn, 1);
        watches[0].changed();  // the change it made itself: nothing more
        assert.deepEqual(steam.hook.shown, [" "]);
        assert.equal(drawn, 1);

        // Without flushSync, put back all the same.
        delete globalThis.SP_REACTDOM;
        steam.hook.memoizedState = { strText: "", nCursorPos: 0, bVisible: false };
        watches[0].changed();
        assert.deepEqual(steam.hook.shown, [" ", " "]);

        // Closed, its element gone: a change of the page looks for no keyboard.
        let looked = 0;
        page.querySelector = (selector) => { looked += 1; return querySelector(selector); };
        steam.manager.IsShowingVirtualKeyboard.Value = false;
        steam.m_keyboardDiv.isConnected = false;
        watches[0].changed();
        assert.equal(looked, 0);

        // Opening, it is made anew: found as the page changes, its row set at once.
        class SteamKeyboardClass { TypeKeyInternal() {} }
        const opened = Object.assign(new SteamKeyboardClass(), steamKeyboard());
        opened.props.VirtualKeyboardManager = steam.manager;
        opened.manager = steam.manager;
        steam.manager.IsShowingVirtualKeyboard.Value = true;
        const key = { __reactFiber$test: { stateNode: opened } };
        page.querySelector = (selector) => { looked += 1; return selector === "[data-key]" ? key : null; };
        watches[0].changed();
        assert.ok(looked > 0);
        assert.ok(keyboard.keyboards.has(opened));
        assert.deepEqual(opened.hook.shown, [" "]);

        // No longer holding text for the row: no longer watched.
        keyboard.keyboardModeTold(mode({ batch: false }));
        row.followBatchText();
        assert.equal(watches[0].connected, false);
        assert.equal(row.pageWatches.size, 0);
        keyboard.keyboards.delete(opened);
    }
    finally {
        delete globalThis.SP_REACTDOM;
        delete page.body;
        delete page.defaultView;
        page.querySelector = querySelector;
        keyboard.unpatchKeyboardClasses();
        keyboard.keyboards.delete(steam);
        delete api.answers.get_batch_text;
        keyboard.keyboardModeTold(mode({ active: false }));
    }
});

test("a change of the page searches for a keyboard only where one may be opening, and not too often", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 2_000_000 });
    keyboard.keyboardModeTold(mode({ batch: true }));
    const watches = [];
    const page = globalThis.document;
    const { querySelector } = page;
    page.body = { isConnected: true };
    page.defaultView = {
        MutationObserver: class {
            constructor(changed) { this.changed = changed; watches.push(this); }
            observe() {}
            disconnect() {}
        },
    };
    let looked = 0;
    let key = null;
    page.querySelector = (selector) => {
        if (selector !== "[data-key]") return querySelector(selector);
        looked += 1;
        return key;
    };
    try {
        row.unwatchPages();  // no keyboard seen yet
        row.followBatchText();
        assert.equal(watches.length, 1);
        const changed = watches[0].changed;

        // No keyboard seen, so none known to be closed: searched for, but once in a while.
        changed();
        assert.equal(looked, 1);
        changed();
        t.mock.timers.tick(row.PAGE_SEARCH_MS - 1);
        changed();
        assert.equal(looked, 1);
        t.mock.timers.tick(1);
        changed();
        assert.equal(looked, 2);

        // Found open on a field of Steam's own: in the page already, not searched for again.
        class SteamKeyboardClass { TypeKeyInternal() {} }
        const own = Object.assign(new SteamKeyboardClass(), steamKeyboard());
        own.manager.m_ActiveElementProps = { field: true };
        key = { __reactFiber$test: { stateNode: own } };
        t.mock.timers.tick(row.PAGE_SEARCH_MS);
        changed();
        assert.equal(looked, 3);
        assert.ok(keyboard.keyboards.has(own));
        for (let change = 0; change < 3; change += 1) {
            t.mock.timers.tick(row.PAGE_SEARCH_MS);
            changed();
        }
        assert.equal(looked, 3);
        assert.deepEqual(own.hook.shown, []);

        // Closed and gone: its manager says so, and nothing is searched for.
        own.manager.IsShowingVirtualKeyboard.Value = false;
        own.m_keyboardDiv.isConnected = false;
        changed();
        assert.equal(looked, 3);
        keyboard.keyboards.delete(own);
    }
    finally {
        row.unwatchPages();
        delete page.body;
        delete page.defaultView;
        page.querySelector = querySelector;
        keyboard.unpatchKeyboardClasses();
        keyboard.keyboardModeTold(mode({ active: false }));
    }
});

test("a game the backend does not take is left without the launch option added for it", async () => {
    const panel = await import("../../src/panel.ts");
    const steamClient = globalThis.SteamClient;
    let options = "%command% -windowed";
    globalThis.SteamClient = { Apps: {
        RegisterForAppDetails: (_appId, handler) => {
            queueMicrotask(() => handler({ strLaunchOptions: options }));
            return { unregister() {} };
        },
        SetAppLaunchOptions: (_appId, next) => { options = next; },
    } };
    const game = { appid: 7, app_type: 1 };
    try {
        api.answers.set_game_enabled = () => Promise.reject(new Error("no account"));
        await assert.rejects(panel.enableWithLaunchOption(game, 7), /no account/);
        assert.equal(options, "%command% -windowed");

        // One set already, as by hand: left as it was.
        options = "XMODIFIERS=@im=hangulbridge %command%";
        await assert.rejects(panel.enableWithLaunchOption(game, 7), /no account/);
        assert.equal(options, "XMODIFIERS=@im=hangulbridge %command%");

        // Taken: the option stays.
        options = "%command%";
        api.answers.set_game_enabled = () => Promise.resolve({ games: { 7: {} } });
        assert.deepEqual(await panel.enableWithLaunchOption(game, 7), { games: { 7: {} } });
        assert.equal(options, "XMODIFIERS=@im=hangulbridge %command%");
    }
    finally {
        delete api.answers.set_game_enabled;
        globalThis.SteamClient = steamClient;
    }
});

test("where no style class is named, the keyboard's is learned from it as it opens, and its opacity set", async () => {
    const opacity = await import("../../src/opacity.ts");
    const navFiber = (navID, above = null) => ({ type: () => null, memoizedProps: { navID }, return: above });
    const element = (classes, parentElement, fiber) => ({ classList: classes, parentElement, ...(fiber ? { __reactFiber$test: fiber } : {}) });
    // The frame under "virtual keyboard", holding the theme also on the layout inside.
    const frame = (keyboardClass) => {
        const outer = element(["wrapper-"], null, { type: "div", memoizedProps: {}, return: navFiber("something else") });
        return element(["DEX", keyboardClass], outer, { type: "div", memoizedProps: {}, return: navFiber("virtual keyboard", outer.__reactFiber$test) });
    };
    const layoutIn = (parent) => element(["layout-", "DEX", "Panel"], element([], parent, { type: "div", memoizedProps: {}, return: null }));
    class SteamKeyboardClass { TypeKeyInternal() {} }
    const steam = Object.assign(new SteamKeyboardClass(), steamKeyboard());
    steam.m_keyboardDiv = Object.assign(layoutIn(frame("keyboard-")), { isConnected: true });
    const styles = new Map();
    const saved = { querySelector: document.querySelector, getElementById: document.getElementById };
    try {
        internals.resetKeyboardClasses();
        assert.deepEqual(internals.findKeyboardClasses(), []);  // findModule finds none
        Object.assign(document, {
            querySelector: (selector) => selector === "[data-key]" ? { __reactFiber$test: { stateNode: steam } } : null,
            getElementById: (id) => styles.get(id) ?? null,
            createElement: (tag) => {
                const attributes = new Map();
                const link = {
                    tag, getAttribute: (name) => attributes.get(name) ?? null, setAttribute: (name, value) => attributes.set(name, value),
                    remove: () => styles.delete(link.id),
                };
                return link;
            },
            head: { appendChild: (link) => styles.set(link.id, link) },
        });
        opacity.setKeyboardOpacity(60);
        keyboard.findKeyboards();
        assert.deepEqual(internals.findKeyboardClasses(), ["keyboard-"]);
        // As a stylesheet link, which Steam copies into each window it makes.
        const link = () => styles.get(opacity.OPACITY_STYLE_ID);
        assert.equal(link()?.tag, "link");
        assert.equal(link().rel, "stylesheet");
        assert.equal(link().getAttribute("href"), opacity.opacityStyleHref(".keyboard-{opacity:0.6 !important;}"));
        assert.equal(decodeURIComponent(link().getAttribute("href").replace(/^data:text\/css,/, "")), ".keyboard-{opacity:0.6 !important;}");
        opacity.setKeyboardOpacity(80);
        opacity.applyKeyboardOpacity();
        assert.equal(link().getAttribute("href"), opacity.opacityStyleHref(".keyboard-{opacity:0.8 !important;}"));
        opacity.setKeyboardOpacity(opacity.KEYBOARD_OPACITY_MAX);  // Steam's own: the link is gone
        opacity.applyKeyboardOpacity();
        assert.equal(link(), undefined);

        // The same keyboard looked at again: nothing more. The desktop's: its class added.
        assert.equal(internals.learnFromKeyboard(steam), false);
        const desktop = { m_keyboardDiv: layoutIn(frame("desktop-")) };
        assert.equal(internals.learnFromKeyboard(desktop), true);
        assert.deepEqual(internals.findKeyboardClasses(), ["keyboard-", "desktop-"]);

        // With no element under "virtual keyboard", nothing is learned.
        internals.resetKeyboardClasses();
        const unmarked = element(["DEX", "other-"], null, { type: "div", memoizedProps: {}, return: navFiber("something else") });
        assert.equal(internals.learnFromKeyboard({ m_keyboardDiv: layoutIn(unmarked) }), false);
        assert.deepEqual(internals.findKeyboardClasses(), []);
    }
    finally {
        delete document.createElement;
        delete document.head;
        Object.assign(document, saved);
        keyboard.unpatchKeyboardClasses();
        keyboard.keyboards.delete(steam);
        opacity.setKeyboardOpacity(opacity.KEYBOARD_OPACITY_MAX);
        internals.resetKeyboardClasses();
    }
});

test("what is listened to on Steam's pages is listened to once, and taken off as the plugin unloads", () => {
    // A page that keeps its listeners as a browser does: one for each type, function and capture.
    const steamPage = () => {
        const listening = [];
        const at = (type, listener, capture) => listening.findIndex(
            (entry) => entry.type === type && entry.listener === listener && entry.capture === Boolean(capture));
        return {
            defaultView: { MutationObserver: class { observe() {} disconnect() {} } },
            visibilityState: "visible",
            addEventListener: (type, listener, capture) => {
                if (at(type, listener, capture) < 0) listening.push({ type, listener, capture: Boolean(capture) });
            },
            removeEventListener: (type, listener, capture) => {
                const found = at(type, listener, capture);
                if (found >= 0) listening.splice(found, 1);
            },
            types: () => listening.map((entry) => entry.type).sort(),
        };
    };
    const page = steamPage();
    const root = { ownerDocument: page };
    keyboard.watchFocusMoves(page);
    keyboard.watchStickClick(root);
    keyboard.toggleHostWhenPanelCloses(page);
    keyboard.toggleHostWhenPanelCloses(page);  // pressed twice: nothing owed
    // Again, as at each look: no second listener.
    keyboard.watchFocusMoves(page);
    keyboard.watchStickClick(root);
    assert.deepEqual(page.types(), ["focusin", "touchstart", "vgp_onbuttondown", "vgp_onbuttonup", "visibilitychange"]);

    // A window closed meanwhile, as the desktop keyboard's at each closing, is forgotten.
    const closed = steamPage();
    keyboard.watchFocusMoves(closed);
    closed.defaultView = null;
    keyboard.watchFocusMoves(steamPage());
    assert.equal(keyboard.listeningOn(closed, "focus moves"), false);

    // Unloaded: none is left on the page, and a page is listened to anew after.
    keyboard.unlistenPages();
    assert.deepEqual(page.types(), []);
    assert.equal(keyboard.pageListeners.size, 0);
    keyboard.watchFocusMoves(page);
    assert.deepEqual(page.types(), ["focusin"]);
    keyboard.unlistenPages();
});

test("a field the keyboard over a Steam page would hide gives the page back Steam's own layout until it closes", async () => {
    const opacity = await import("../../src/opacity.ts");
    const pure = await import("../../src/pure.ts");
    assert.equal(pure.fieldUnderKeyboard(500, 480), true);
    assert.equal(pure.fieldUnderKeyboard(480, 480), false);

    const attributes = new Set();
    const root = {
        hasAttribute: (name) => attributes.has(name),
        setAttribute: (name) => attributes.add(name),
        removeAttribute: (name) => attributes.delete(name),
    };
    let styled = true;
    const scrolled = [];
    const page = {
        documentElement: root,
        getElementById: (id) => (styled && id === opacity.OPACITY_STYLE_ID ? {} : null),
        defaultView: { getComputedStyle: (element) => ({ backdropFilter: element.blurred ? "blur(8px)" : "none" }), requestAnimationFrame: (draw) => draw() },
        activeElement: null,
    };
    root.ownerDocument = page;
    const holder = { classList: ["holder-"], ownerDocument: page, getBoundingClientRect: () => ({ bottom: 800 }) };
    const frame = {
        classList: ["keyboard-"], ownerDocument: page, parentElement: holder, offsetHeight: 300,
        __reactFiber$test: { type: "div", memoizedProps: {}, return: { type: () => null, memoizedProps: { navID: "virtual keyboard" }, return: null } },
    };
    holder.children = [{ classList: ["backdrop-"], blurred: true }, frame];
    const inner = { classList: ["layout-"], ownerDocument: page, parentElement: frame, isConnected: true };
    const steam = { m_keyboardDiv: inner };
    const field = (bottom) => ({ tagName: "INPUT", getBoundingClientRect: () => ({ bottom }), scrollIntoView: () => scrolled.push(bottom) });
    const savedDocument = globalThis.document;
    globalThis.document = page;
    try {
        internals.resetKeyboardClasses();
        assert.equal(internals.learnFromKeyboard(steam), true);
        assert.deepEqual(internals.keyboardBackdropHolders, ["holder-"]);
        const pageAbove = () => attributes.has(opacity.PAGE_ABOVE_KEYBOARD_ATTRIBUTE);

        // A field at the top, as a search field: the keyboard lies over the page.
        page.activeElement = field(100);
        opacity.fitPagesToKeyboards([steam]);
        assert.equal(pageAbove(), false);

        // A field at the foot, below the keyboard's top (800 - 300): Steam's own layout, the field in sight.
        page.activeElement = field(560);
        opacity.fitPagesToKeyboards([steam]);
        assert.equal(pageAbove(), true);
        assert.deepEqual(scrolled, [560]);

        // Kept while the keyboard is open, whichever field has focus.
        page.activeElement = field(100);
        opacity.fitPagesToKeyboards([steam]);
        assert.equal(pageAbove(), true);

        // Closed: the next opening lies over the page again.
        opacity.fitPagesToKeyboards([]);
        assert.equal(pageAbove(), false);

        // Not where the style is off, as at full opacity, or nothing has focus.
        page.activeElement = field(560);
        styled = false;
        opacity.fitPagesToKeyboards([steam]);
        assert.equal(pageAbove(), false);
        styled = true;
        page.activeElement = null;
        opacity.fitPagesToKeyboards([steam]);
        assert.equal(pageAbove(), false);

        // A web page with the keys, as the store's: what holds it has focus, and reaches
        // below the keyboard's top. Steam's own layout, or the page would hide the
        // keyboard; not scrolled, as it is no field of Steam's.
        scrolled.length = 0;
        const view = (bottom) => ({ tagName: "DIV", getBoundingClientRect: () => ({ bottom }), scrollIntoView: () => scrolled.push(bottom) });
        page.activeElement = view(800);
        opacity.fitPagesToKeyboards([steam]);
        assert.equal(pageAbove(), true);
        assert.deepEqual(scrolled, []);
        opacity.fitPagesToKeyboards([]);
        page.activeElement = view(300);  // above the keyboard: it lies over the page
        opacity.fitPagesToKeyboards([steam]);
        assert.equal(pageAbove(), false);

        // Over a game, where no holder was learned, nothing is measured.
        page.activeElement = field(560);
        internals.resetKeyboardClasses();
        opacity.fitPagesToKeyboards([steam]);
        assert.equal(pageAbove(), false);
    }
    finally {
        globalThis.document = savedDocument;
        internals.resetKeyboardClasses();
    }
});

test("over Steam's own pages the keyboard lies over the page, its dark backdrop hidden, with its opacity", async () => {
    const opacity = await import("../../src/opacity.ts");
    const view = { getComputedStyle: (element) => ({ backdropFilter: element.blurred ? "blur(8px)" : "none" }) };
    const page = { defaultView: view };
    const element = (classes, extra = {}) => ({ classList: classes, ownerDocument: page, children: [], ...extra });
    const keyboardIn = (holderClasses, withBackdrop) => {
        const holder = element(holderClasses);
        const frame = element(["DEX", "keyboard-"], {
            parentElement: holder,
            __reactFiber$test: { type: "div", memoizedProps: {}, return: { type: () => null, memoizedProps: { navID: "virtual keyboard" }, return: null } },
        });
        holder.children = withBackdrop ? [element(["backdrop-", "shown-"], { blurred: true }), frame] : [frame];
        const inner = element(["layout-", "DEX"], { parentElement: frame });
        return { m_keyboardDiv: inner };
    };
    try {
        internals.resetKeyboardClasses();
        // Over a game: no backdrop beside it, nothing to hide.
        assert.equal(internals.learnFromKeyboard(keyboardIn(["game-holder-"], false)), true);  // its class
        assert.deepEqual(internals.keyboardBackdropHolders, []);
        assert.equal(opacity.opacityCss(internals.findKeyboardClasses(), internals.keyboardBackdropHolders, 65), ".keyboard-{opacity:0.65 !important;}");

        // Over Steam's pages: the holder learned by its first class, laid over the page's foot,
        // all in it but the keyboard hidden.
        assert.equal(internals.learnFromKeyboard(keyboardIn(["holder-", "upwards-"], true)), true);
        assert.deepEqual(internals.keyboardBackdropHolders, ["holder-"]);
        assert.equal(internals.learnFromKeyboard(keyboardIn(["holder-"], true)), false);  // known already

        // Over a game in the new Steam the frame sits straight in the window's root,
        // beside the blurred layers of dialogs and the page: not a holder, as the
        // style would hide the page and every dialog.
        const root = keyboardIn(["root-"], true);
        const rootHolder = root.m_keyboardDiv.parentElement.parentElement;
        rootHolder.children = [...rootHolder.children, element(["page-"]), element(["footer-"], { blurred: true })];
        assert.equal(internals.learnFromKeyboard(root), false);
        assert.deepEqual(internals.keyboardBackdropHolders, ["holder-"]);
        assert.equal(
            opacity.opacityCss(["keyboard-", "desktop-"], ["holder-"], 65),
            ".keyboard-,.desktop-{opacity:0.65 !important;}"
                + ":root:not([data-hangul-ime-page-above-keyboard]) .holder-:has(>.keyboard-,>.desktop-){position:absolute !important;left:0 !important;right:0 !important;bottom:0 !important;}"
                + ":root:not([data-hangul-ime-page-above-keyboard]) .holder-:has(>.keyboard-,>.desktop-)>:not(.keyboard-):not(.desktop-){opacity:0 !important;}",
        );

        // The holder's class may be another element's too, as a dialog's or the page's:
        // every selector naming a holder asks for the keyboard's frame as its own child,
        // so an element of that class without it is neither moved nor emptied.
        const css = opacity.opacityCss(["keyboard-", "desktop-"], ["holder-", "other-"], 65);
        const selectors = [...css.matchAll(/([^{}]+)\{[^}]*\}/g)].flatMap(([, list]) => list.split(/,(?![^(]*\))/));
        const naming = selectors.filter((selector) => /\.(holder|other)-/.test(selector));
        assert.equal(naming.length, 4);
        for (const selector of naming) assert.match(selector, /\.(holder|other)-:has\(>\.keyboard-,>\.desktop-\)/);

        // Where findModule names the classes, as in Steam before, the holder is learned all the same.
        internals.resetKeyboardClasses();
        const named = globalThis.DFL.findModule;
        globalThis.DFL.findModule = (filter) => { filter({ VirtualKeyboardContainer: "named-" }); return null; };
        try {
            assert.equal(internals.learnFromKeyboard(keyboardIn(["holder-"], true)), true);
            assert.deepEqual(internals.findKeyboardClasses(), ["named-"]);
            assert.deepEqual(internals.keyboardBackdropHolders, ["holder-"]);
        }
        finally {
            globalThis.DFL.findModule = named;
        }
    }
    finally {
        internals.resetKeyboardClasses();
    }
});
