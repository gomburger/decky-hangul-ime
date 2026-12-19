// The panel's tabs (src/tabs.ts) and the game the game tab shows (src/panel.ts):
// L1 and R1, focus on a tab, what is kept from one opening to the next. src/ runs
// here as it is (support/src-hooks.mjs). React's hooks are stand-ins that run a
// component's function once: what it draws comes back as [type, props, ...children].

import "./support/src-hooks.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const anything = (base) => new Proxy(base, { get: (target, name) => target[name] ?? (() => null) });
globalThis.window = globalThis;
// The picker's style is added to this page, as to each of Steam's.
globalThis.document = {
    hasFocus: () => false, querySelector: () => null, getElementById: () => null,
    createElement: () => ({}), head: { appendChild() {} },
};
globalThis.DFL = anything({ findModule: () => null, findSP: () => null, Router: {} });
globalThis.SteamClient = new Proxy({}, { get: () => new Proxy({}, { get: () => () => ({ unregister() {} }) }) });

// What a component kept and asked to be run, since `drawn` was last emptied.
const drawn = { states: [], effects: [] };
globalThis.SP_REACT = {
    createElement: (...parts) => parts,
    useState: (first) => {
        const state = { value: typeof first === "function" ? first() : first, set: [] };
        drawn.states.push(state);
        return [state.value, (next) => state.set.push(next)];
    },
    useEffect: (run) => drawn.effects.push(run),
    useLayoutEffect: (run) => drawn.effects.push(run),
    useRef: (current) => ({ current }),
};
const draw = (component, props) => {
    drawn.states = [];
    drawn.effects = [];
    return component(props);
};

const stored = new Map();
Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, String(value)) },
});
const sounds = [];
globalThis.SteamUIStore = { GamepadUIAudio: { PlayNavSound: (sound) => sounds.push(sound) } };

const tabs = await import("../../src/tabs.ts");
const panel = await import("../../src/panel.ts");
const shared = await import("../../src/shared.ts");
const pure = await import("../../src/pure.ts");
const internals = await import("../../src/steam-internals.ts");
const api = await import("./support/fake-decky-api.mjs");
const { GamepadButton } = await import("./support/fake-decky-ui.mjs");

// Every element drawn with this role, at any depth.
function withRole(tree, role, found = []) {
    if (!Array.isArray(tree)) return found;
    if (tree[1]?.role === role) found.push(tree);
    for (const part of tree) withRole(part, role, found);
    return found;
}

// The row drawn, each tab's element in place as React would hand it over.
function drawRow(props) {
    const row = draw(tabs.TabRow, { onTab() {}, shownAt: () => 0, group: (inner) => inner, ...props });
    const focused = [];
    const drawnTabs = withRole(row, "tab");
    drawnTabs.forEach(([, tabProps], at) => tabProps.ref({ focus: () => focused.push(tabs.TABS[at]) }));
    return { row, drawnTabs, focused };
}

// The panel's element, and a press of a button as Steam tells of it there.
function panelElement() {
    const listeners = new Map();
    return {
        addEventListener: (type, listener) => listeners.set(type, listener),
        removeEventListener: (type, listener) => { if (listeners.get(type) === listener) listeners.delete(type); },
        listeners,
        press(button) {
            const event = { detail: { button }, stopped: false, stopPropagation() { this.stopped = true; }, preventDefault() {} };
            listeners.get("vgp_onbuttondown")?.(event);
            return event;
        },
    };
}

test("the tabs are the game's, the conveniences and the advanced settings, the shown one marked", () => {
    assert.deepEqual(tabs.TABS, ["game", "convenience", "advanced"]);
    const { row, drawnTabs } = drawRow({ tab: "convenience" });
    assert.deepEqual(drawnTabs.map(([, props]) => props["aria-selected"]), [false, true, false]);
    assert.deepEqual(drawnTabs.map(([, props]) => props.preferredFocus), [false, true, false]);
    // Each with its name under its picture.
    assert.deepEqual(drawnTabs.map((tab) => tab.at(-1).at(-1)), ["게임", "설정", "고급"]);
    // In one row, entered at the tab that is shown.
    const [list] = withRole(row, "tablist");
    assert.equal(list[1]["flow-children"], "row");
    assert.equal(list[1].navEntryPreferPosition, 4);
});

test("the tab warned of has a dot on its picture, whichever tab shows, and no other has", () => {
    const dotted = (props) => drawRow(props).drawnTabs.map((tab) => withRole(tab, "img").length);
    for (const tab of tabs.TABS) {
        assert.deepEqual(dotted({ tab, warned: "game" }), [1, 0, 0]);
        assert.deepEqual(dotted({ tab }), [0, 0, 0]);
    }
});

test("the tab last shown is the one shown next, the first where none or an unknown one was", () => {
    stored.delete(tabs.TAB_KEY);
    assert.equal(tabs.loadTab(), "game");
    stored.set(tabs.TAB_KEY, "advanced");
    assert.equal(tabs.loadTab(), "advanced");
    stored.set(tabs.TAB_KEY, "list");  // a tab of another version
    assert.equal(tabs.loadTab(), "game");
});

test("L1 and R1 go to the next tab with Steam's sound, up to the ends", () => {
    const element = panelElement();
    const from = (tab) => {
        stored.set(tabs.TAB_KEY, tab);
        const { focused } = drawRow({ tab });
        const [shown] = draw(tabs.useTab, () => element);
        assert.equal(shown, tab);
        const [state] = drawn.states;
        const stop = drawn.effects[0]();
        return { focused, state, stop };
    };

    let at = from("game");
    sounds.length = 0;
    let event = element.press(GamepadButton.BUMPER_RIGHT);
    assert.equal(event.stopped, true);
    assert.deepEqual(at.state.set, ["convenience"]);
    assert.equal(stored.get(tabs.TAB_KEY), "convenience");
    // Focus goes with the tab: the row that had it is no longer drawn.
    assert.deepEqual(at.focused, ["convenience"]);
    assert.deepEqual(sounds, [20]);
    // No tab before the first: Steam's sound for that, and nothing changes.
    at.stop();
    at = from("game");
    sounds.length = 0;
    event = element.press(GamepadButton.BUMPER_LEFT);
    assert.equal(event.stopped, true);
    assert.deepEqual(at.state.set, []);
    assert.deepEqual(at.focused, []);
    assert.deepEqual(sounds, [25]);
    at.stop();

    at = from("advanced");
    sounds.length = 0;
    element.press(GamepadButton.BUMPER_LEFT);
    assert.deepEqual(at.state.set, ["convenience"]);
    element.press(GamepadButton.BUMPER_RIGHT);
    assert.deepEqual(at.state.set, ["convenience"]);  // none after the last
    assert.deepEqual(sounds, [20, 25]);

    // Any other button is left to Steam.
    event = element.press(1);
    assert.equal(event.stopped, false);
    assert.deepEqual(at.state.set, ["convenience"]);

    // Listened to only while the panel is drawn.
    at.stop();
    assert.equal(element.listeners.size, 0);
});

test("focus on a tab shows it, though not as the panel comes up", (context) => {
    context.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const shown = [];
    let panelShownAt = 0;
    const { drawnTabs } = drawRow({ tab: "game", onTab: (tab) => shown.push(tab), shownAt: () => panelShownAt });
    const focus = (at) => drawnTabs[at][1].onGamepadFocus();

    // Steam puts focus somewhere by place as the panel is drawn: no choice of a tab.
    focus(2);
    context.mock.timers.tick(tabs.FOCUS_GUARD_MS - 1);
    focus(2);
    assert.deepEqual(shown, []);
    context.mock.timers.tick(1);
    focus(2);
    assert.deepEqual(shown, ["advanced"]);
    // Nor as the panel shows again, back from a picker.
    panelShownAt = Date.now();
    focus(1);
    assert.deepEqual(shown, ["advanced"]);
    context.mock.timers.tick(tabs.FOCUS_GUARD_MS);
    focus(1);
    assert.deepEqual(shown, ["advanced", "convenience"]);
    // Focus on the one that is shown changes nothing; a press or a touch shows at once.
    focus(0);
    assert.deepEqual(shown, ["advanced", "convenience"]);
    panelShownAt = Date.now();
    drawnTabs[2][1].onActivate();
    drawnTabs[0][1].onClick();
    assert.deepEqual(shown, ["advanced", "convenience", "advanced", "game"]);
});

test("a tab's contents come in from its side, only as the tab changes", () => {
    const moves = [];
    const page = { animate: (frames) => moves.push(frames[0].transform) };
    const cells = [];
    const useRef = globalThis.SP_REACT.useRef;
    // The same two refs at each drawing, as React keeps them.
    let asked = 0;
    globalThis.SP_REACT.useRef = (current) => (cells[asked++] ??= { current });
    const show = (tab) => {
        asked = 0;
        draw(tabs.TabPage, { tab });
        cells[0].current = page;
        drawn.effects[0]();
    };
    show("game");  // the panel coming up
    assert.deepEqual(moves, []);
    show("advanced");
    show("advanced");  // drawn again, as the state is asked for
    show("convenience");
    assert.deepEqual(moves, ["translateX(40%)", "translateX(-40%)"]);
    globalThis.SP_REACT.useRef = useRef;
});

// Before any dialog of these tests has closed.
test("the first panel built just after a dialog closed is the same opening, any other a new opening", () => {
    assert.equal(panel.takeDialogReturn(Date.now()), false);  // no dialog yet
    panel.noteModalClosed();
    assert.equal(panel.takeDialogReturn(panel.modalClosedAt + 40), true);
    assert.equal(panel.takeDialogReturn(panel.modalClosedAt + 80), false);  // built once more: opened by hand
    panel.noteModalClosed();
    assert.equal(panel.takeDialogReturn(panel.modalClosedAt + panel.DIALOG_REBUILD_MS), false);
});

test("a game chosen, and what was told, outlast the picker's closing but not a quick way out to the list and back", async (context) => {
    // In the past, so that what is noted of a dialog here is long ago for later tests.
    context.mock.timers.enable({ apis: ["Date"], now: Date.now() - 1000000 });
    api.answers.set_game_setting = () => Promise.reject(new Error("없음"));
    globalThis.appStore = { GetAppOverviewByAppID: (appId) => ({ display_name: `게임 ${appId}`, rt_last_time_played: 0 }) };
    shared.setLastPanelState({ games: { 200: { send_method: "ime" } }, processes: [], active: false, xim_running: true });
    stored.set("hangul-ime-tab", "game");
    // The panel built anew: its game row, its first toggle, and whether it tells of a
    // setting not made.
    const build = () => {
        const tree = draw(panel.App, {});
        let row = null;
        let toggle = null;
        let told = false;
        (function find(part) {
            if (!Array.isArray(part)) return;
            if (part[0] === panel.PickerRow && part[1].title === "게임") row = part[1];
            if (part[0] === panel.ToggleRow) toggle ??= part[1];
            if (part[0] === "Field") told ||= JSON.stringify(part[1].label).includes("설정하지 못했어요");
            part.forEach(find);
        })(tree);
        return { selected: row.selected, pick: row.onPick, toggle, told };
    };
    try {
        for (const away of [600, 1500, 2500]) {
            context.mock.timers.tick(100000);
            const opened = build();
            assert.deepEqual([opened.selected, opened.told], ["", false]);
            context.mock.timers.tick(5000);
            panel.noteModalClosed();
            opened.pick("200");
            context.mock.timers.tick(40);
            const chosen = build();
            assert.deepEqual([chosen.selected, chosen.told], ["200", false]);
            // A setting not made, then another dialog closed: both are still there.
            await chosen.toggle.onChange(false);
            panel.noteModalClosed();
            context.mock.timers.tick(40);
            const back = build();
            assert.deepEqual([back.selected, back.told], ["200", true]);
            context.mock.timers.tick(away);
            const anew = build();
            assert.deepEqual([anew.selected, anew.told], ["", false], `back from the list after ${away} ms`);
        }
    }
    finally {
        delete globalThis.appStore;
        delete api.answers.set_game_setting;
        shared.setLastPanelState(null);
    }
});

test("the games to choose from are the registered ones and the running one, that one first, then the one played last", () => {
    const games = { 100: ["다람쥐", 300], 200: ["가재", 100], 300: ["나비", 200] };
    globalThis.appStore = { GetAppOverviewByAppID: (appId) => (games[appId] ? { display_name: games[appId][0], rt_last_time_played: games[appId][1] } : null) };
    assert.deepEqual(panel.shownGameChoices(["100", "200"], "300"), [
        { data: "300", label: "나비", about: ["실행 중"] },
        { data: "100", label: "다람쥐", about: [] },
        { data: "200", label: "가재", about: [] },
    ]);
    // With none running, by when each was last played. Registered and running: once.
    assert.deepEqual(panel.shownGameChoices(["200", "100", "300"], null).map((choice) => choice.data), ["100", "300", "200"]);
    assert.deepEqual(panel.shownGameChoices(["100", "200"], "200").map((choice) => [choice.data, choice.about.length]), [["200", 1], ["100", 0]]);
    // A game Steam no longer knows keeps a name to choose it by, after the others.
    assert.deepEqual(panel.shownGameChoices(["999", "200"], null), [
        { data: "200", label: "가재", about: [] },
        { data: "999", label: "앱 ID 999", about: [] },
    ]);
    assert.equal(panel.gameLastPlayed("999"), 0);
    delete globalThis.appStore;
});

// A picker's row drawn: its button, and the picker it opens.
function drawPicker(props) {
    const shown = [];
    const showModal = globalThis.DFL.showModal;
    globalThis.DFL.showModal = (element) => shown.push(element);
    const row = draw(panel.PickerRow, { title: "게임", disabled: false, onPick() {}, ...props });
    const button = [];
    (function find(tree) {
        if (!Array.isArray(tree)) return;
        if (tree[0] === "DialogButton") button.push(tree);
        tree.forEach(find);
    })(row);
    button[0][1].onClick();
    globalThis.DFL.showModal = showModal;
    const picker = draw(shown[0][0], shown[0][1]);
    const choices = [];
    (function find(tree) {
        if (!Array.isArray(tree)) return;
        if (tree[0] === "DialogButton") choices.push(tree);
        tree.forEach(find);
    })(picker);
    // The button's name is its first span's text.
    return { label: button[0][2][2], row, choices };
}

test("with no game shown the picker's button asks for one, and its list marks none", async () => {
    // A press this soon after a dialog closed is taken as its echo: a hand's comes later.
    await new Promise((resolve) => setTimeout(resolve, panel.MODAL_ECHO_MS + 20));
    const choices = [{ data: "100", label: "다람쥐", about: [] }, { data: "200", label: "가재", about: [] }];
    const none = drawPicker({ choices, selected: "", placeholder: "설정할 게임 선택", note: ["안내"] });
    assert.equal(none.label, "설정할 게임 선택");
    // Focus on the first, no mark on either.
    assert.deepEqual(none.choices.map(([, props]) => props.autoFocus), [true, false]);
    assert.equal(JSON.stringify(none.choices).includes("✓"), false);

    const one = drawPicker({ choices, selected: "200", placeholder: "설정할 게임 선택", note: [] });
    assert.equal(one.label, "가재");
    assert.deepEqual(one.choices.map(([, props]) => props.autoFocus), [false, true]);
    assert.equal(JSON.stringify(one.choices[1]).includes("✓"), true);
    // No note under the button where there is none to give.
    assert.equal(JSON.stringify(one.row).includes("안내"), false);
    assert.equal(JSON.stringify(none.row).includes("안내"), true);
});

test("a registered game is removed only once that is confirmed", async () => {
    const shown = [];
    const showModal = globalThis.DFL.showModal;
    globalThis.DFL.showModal = (element) => shown.push(element);
    const props = () => shown.at(-1)[1];

    const cancelled = panel.confirmRemove("가재");
    assert.ok(props().strDescription.includes("가재"));
    props().onCancel();
    assert.equal(await cancelled, false);

    // The A that opened it, reaching it as it appears, confirms nothing.
    const early = panel.confirmRemove("가재");
    panel.markModalShown();
    props().onOK();
    assert.equal(await early, false);

    const confirmed = panel.confirmRemove("가재");
    await new Promise((resolve) => setTimeout(resolve, panel.OPEN_ECHO_MS + 20));
    props().onOK();
    assert.equal(await confirmed, true);
    assert.equal(shown.length, 3);
    globalThis.DFL.showModal = showModal;
});

test("한국어 환경으로 실행 is read from and set in the shown game's own launch options, running or not", async () => {
    const SHORTCUT = 1073741824;
    const types = { 100: 1, 3000000000: SHORTCUT };
    const options = { 100: "PROTON_LOG=1 %command%", 3000000000: "HOST_LC_ALL=ko_KR.UTF-8 %command%" };
    globalThis.appStore = { GetAppOverviewByAppID: (appId) => ({ display_name: "게임", app_type: types[appId] }) };
    const steamClient = globalThis.SteamClient;
    const written = [];
    globalThis.SteamClient = { Apps: {
        // A non-Steam game's options are in a field of their own.
        RegisterForAppDetails: (appId, tell) => {
            setTimeout(() => tell(types[appId] === SHORTCUT ? { strShortcutLaunchOptions: options[appId] } : { strLaunchOptions: options[appId] }), 0);
            return { unregister() {} };
        },
        SetAppLaunchOptions: (appId, text) => { written.push(["app", appId]); options[appId] = text; },
        SetShortcutLaunchOptions: (appId, text) => { written.push(["shortcut", appId]); options[appId] = text; },
    } };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
    // The rows drawn for a game, with what its states were set to since.
    const rowsFor = async (appId, running, last) => {
        const rows = draw(panel.LocaleOptionRows, { appId, running, last });
        const [enabled, changed] = drawn.states;
        drawn.effects[0]();
        await settle();
        const toggle = rows.find((part) => Array.isArray(part) && part[0] === panel.ToggleRow);
        return { toggle: toggle[1], enabled, changed };
    };
    // Drawn once more as changed: the toggle's line, and the note under it.
    const changedRows = (appId, running, last) => {
        const useState = globalThis.SP_REACT.useState;
        const states = [true, true];
        globalThis.SP_REACT.useState = () => [states.shift(), () => {}];
        const rows = draw(panel.LocaleOptionRows, { appId, running, last });
        globalThis.SP_REACT.useState = useState;
        const toggle = rows.find((part) => Array.isArray(part) && part[0] === panel.ToggleRow);
        return { separator: toggle[1].separator, note: JSON.stringify(rows).includes("게임을 다시 켜야 적용돼요.") };
    };

    // A Steam game that runs, without the option: read as off, and set on.
    const running = await rowsFor("100", true, true);
    assert.deepEqual(running.enabled.set, [null, false]);
    assert.equal(running.toggle.separator, false);  // the tab ends with it
    assert.ok(JSON.stringify(running.toggle.label).includes("이 게임에만 적용돼요"));
    await running.toggle.onChange(true);
    assert.deepEqual(written, [["app", 100]]);
    assert.equal(options[100], "HOST_LC_ALL=ko_KR.UTF-8 PROTON_LOG=1 %command%");
    assert.deepEqual(running.enabled.set, [null, false, true]);
    assert.deepEqual(running.changed.set, [false, true]);

    // A non-Steam game that does not run, with it: read as on, and taken out.
    const other = await rowsFor("3000000000", false, false);
    assert.deepEqual(other.enabled.set, [null, true]);
    assert.equal(other.toggle.separator, true);  // its remove button comes after
    await other.toggle.onChange(false);
    assert.deepEqual(written.at(-1), ["shortcut", 3000000000]);
    assert.equal(options[3000000000], "");  // nothing but the command left: no options

    // Told to start again only where the game runs; the note takes the toggle's line.
    assert.deepEqual(changedRows("100", true, true), { separator: false, note: true });
    assert.deepEqual(changedRows("100", true, false), { separator: false, note: true });
    assert.deepEqual(changedRows("100", false, false), { separator: true, note: false });

    globalThis.SteamClient = steamClient;
    delete globalThis.appStore;
});

// The game tab drawn for a running game and the games registered: its buttons by
// name, in order, its toggles' names, what stands under the game's name, and its card.
function drawGameTab({ running, registered, state = {}, tab = "game" }) {
    globalThis.DFL.Router = running ? { MainRunningApp: { appid: Number(running), display_name: "게임" } } : {};
    globalThis.appStore = { GetAppOverviewByAppID: (appId) => ({ display_name: `게임 ${appId}`, rt_last_time_played: 0 }) };
    shared.setLastPanelState({
        games: Object.fromEntries(registered.map((appId) => [appId, { send_method: "ime" }])),
        processes: running ? [{ app_id: running, wine: true, has_xim_option: true }] : [],
        active: true, xim_running: true, ...state,
    });
    stored.set("hangul-ime-tab", tab);
    const tree = draw(panel.App, {});
    const buttons = [];
    const texts = [];
    let game = null;
    let picker = null;
    let card = null;
    let warned;
    (function find(part) {
        if (typeof part === "string") texts.push(part);
        if (!Array.isArray(part)) return;
        if (part[0] === panel.PickerRow && part[1].title === "게임") { picker = part[1]; game = part[1].note; }
        if (part[0] === panel.StatusCard) card = part[1];
        if (part[0] === tabs.TabRow) warned = part[1].warned;
        if (part[0] === "ButtonItem") {
            const plus = part[2][0] === panel.AddLabel;
            const name = plus ? part[2][1].name : part[2][0] === panel.RestoreLabel ? panel.RestoreLabel().at(-1) : part[2];
            buttons.push({ name, plus, onClick: part[1].onClick });
        }
        // A row's name is among its props; the launch option's rows draw their own.
        if (part[0] === panel.LocaleOptionRows) find(part[0](part[1]));
        if (part[1] && typeof part[1] === "object" && !Array.isArray(part[1])) find(part[1].label);
        part.forEach(find);
    })(tree);
    delete globalThis.appStore;
    globalThis.DFL.Router = {};
    shared.setLastPanelState(null);
    return { buttons: buttons.map((button) => button.name), plus: buttons.filter((button) => button.plus).map((button) => button.name), texts, game, picker, card, warned, tree, press: (name) => buttons.find((button) => button.name === name).onClick() };
}

test("a running game is registered with a button, and a registered one taken out with the button at the tab's end", () => {
    // Not registered: the button to use the bridge in it, no settings, nothing to remove.
    const unregistered = drawGameTab({ running: "100", registered: ["200"] });
    assert.deepEqual(unregistered.buttons, ["이 게임 등록"]);
    assert.equal(unregistered.card.content.title, "등록되지 않은 게임");
    assert.deepEqual(unregistered.game, []);
    assert.ok(unregistered.texts.includes("한국어 환경으로 실행"));
    assert.equal(unregistered.texts.includes("키보드 닫으면 영문으로"), false);

    // Registered and running: its settings at once, and the remove button last.
    const registered = drawGameTab({ running: "100", registered: ["100", "200"] });
    assert.equal(registered.buttons.includes("이 게임 등록"), false);
    assert.equal(registered.buttons.at(-1), "이 게임 등록 해제");
    assert.ok(registered.texts.includes("키보드 닫으면 영문으로"));
    assert.ok(registered.texts.indexOf("한국어 환경으로 실행") > registered.texts.indexOf("키보드 닫으면 영문으로"));

    // No game running: none shown, and only a game to add.
    assert.deepEqual(drawGameTab({ running: null, registered: ["200"] }).buttons, ["게임 추가"]);
});

test("the buttons that register a game have a plus before their name, and the one that takes it out has none", () => {
    assert.deepEqual(drawGameTab({ running: null, registered: ["200"] }).plus, ["게임 추가"]);
    assert.deepEqual(drawGameTab({ running: "100", registered: ["200"] }).plus, ["이 게임 등록"]);
    const registered = drawGameTab({ running: "100", registered: ["100"] });
    assert.ok(registered.buttons.includes("이 게임 등록 해제"));
    assert.deepEqual(registered.plus, []);
    const [, , icon, name] = panel.AddLabel({ name: "게임 추가" });
    assert.equal(icon[0], "svg");
    assert.equal(icon[1].fill, "currentColor");
    assert.equal(name, "게임 추가");
});

test("notes, warnings, steppers and pickers are spaced by Steam's own rows", () => {
    const fieldOf = (row) => {
        assert.equal(row[0], "PanelSectionRow");
        assert.equal(row[2][0], "Field");
        return row[2];
    };
    for (const row of [panel.noteRow("하나", "둘"), panel.alertRow("red", "하나", "둘")]) {
        const [, props] = fieldOf(row);
        assert.equal(props.bottomSeparator, "none");
        assert.equal(props.label[1].style.lineHeight, "16px");
    }
    // A toggle's note is as far under its name as a description of Steam's.
    assert.equal(panel.labelWithNote("이름", "설명")[3][1].style.marginTop, "4px");
    const [, stepper] = panel.MillisecondsStepper({ title: "시간", value: 10, min: 0, max: 20, step: 5, inUse: true, onChange() {} });
    assert.equal(fieldOf(stepper)[1].childrenLayout, "below");
    // What a choice does is its picker's description; no empty one is left without it.
    const choices = [{ data: "a", label: "가", about: ["설명"] }, { data: "b", label: "나", about: [] }];
    const description = (selected) => fieldOf(draw(panel.PickerRow, { title: "제목", choices, selected, disabled: false, onPick() {} }))[1].description;
    assert.ok(JSON.stringify(description("a")).includes("설명"));
    assert.equal(description("b"), undefined);
});

test("the advanced tab is one section, its groups under small headings and no line but theirs", () => {
    const props = { onPausedChange() {} };
    const drawAdvanced = (processes) => {
        const tree = draw(panel.AdvancedRows, { ...props, globe: false, state: { games: {}, processes, toggle_keys: [] } });
        const found = { sections: [], headings: [], fields: [], texts: [] };
        (function find(part) {
            if (typeof part === "string") found.texts.push(part);
            if (!Array.isArray(part)) return;
            if (part[0] === "PanelSection") found.sections.push(part[1]);
            if (part[0] === panel.GroupHeading) found.headings.push(part[1].title);
            if (part[0] === "Field") { found.fields.push(part[1].bottomSeparator); find(part[1].label); }
            if (typeof part[0] === "function") return find(part[0](part[1] ?? {}));
            part.forEach(find);
        })(tree);
        return found;
    };
    const one = drawAdvanced([{ pid: 1, app_id: "100", name: "game.exe" }]);
    assert.deepEqual(one.sections, [null]);
    assert.deepEqual(one.headings, ["현재 프로세스 (1)"]);
    assert.equal(one.fields.length, 3);  // the lights, pause, the process
    assert.ok(one.fields.every((separator) => separator === "none"));
    const none = drawAdvanced([]);
    assert.deepEqual(none.headings, ["현재 프로세스 (0)"]);
    assert.ok(none.texts.includes("실행 중인 게임 프로세스가 없어요."));
    assert.ok(none.fields.every((separator) => separator === "none"));
});

test("the Steam keyboard's light is yellow with a fallback in use, and a line under it says which", () => {
    const { STATUS_IDLE_COLOR: grey, STATUS_ON_COLOR: green, STATUS_WARN_COLOR: yellow } = panel;
    for (const [path, globe, color, name, note] of [
        ["", false, grey, "Steam 가상 키보드", null],
        ["letters", false, green, "Steam 가상 키보드", null],
        ["readback", false, yellow, "Steam 가상 키보드 (예비)", "한글 입력이 예비 방식이에요."],
        ["", true, yellow, "Steam 가상 키보드 (예비)", "지구본 키가 예비 방식이에요."],
        ["letters", true, yellow, "Steam 가상 키보드 (예비)", "지구본 키가 예비 방식이에요."],
        ["readback", true, yellow, "Steam 가상 키보드 (예비)", "한글 입력과 지구본 키가 예비 방식이에요."],
    ]) {
        const tree = draw(panel.AdvancedRows, { onPausedChange() {}, globe, state: { games: {}, processes: [], steam_keyboard_path: path } });
        const lights = [];
        const texts = [];
        (function find(part) {
            if (typeof part === "string") texts.push(part);
            if (!Array.isArray(part)) return;
            if (part[0] === panel.SteamKeyboardLight) lights.push(draw(panel.SteamKeyboardLight, part[1])[1]);
            if (part[0] === "Field") find(part[1].label);
            part.forEach(find);
        })(tree);
        assert.deepEqual(lights, [{ label: name, color }], `${path}, ${globe}`);
        assert.deepEqual(texts.filter((text) => text.includes("예비")), note ? [note] : []);
    }
});

test("the card tells how the running game goes, whichever game is shown, and with none running what comes next", () => {
    const tab = (state, registered = ["100", "200"]) => drawGameTab({ running: "100", registered, state });
    const going = tab({});
    assert.equal(going.card.content.title, "한글 입력 동작 중");
    // There alone, not under the game's name too.
    assert.deepEqual(going.game, []);
    assert.equal(tab({ restart_games: { 100: "added" } }).card.content.title, "게임을 다시 실행해 주세요");
    const unlinked = tab({ unlinked_game: 100 });
    assert.equal(unlinked.card.content.tone, "warn");
    assert.equal(unlinked.buttons[0], "실행 옵션 복구");

    const none = drawGameTab({ running: null, registered: ["200"] });
    assert.deepEqual([none.card.content.title, none.card.content.notes], ["실행 중인 게임 없음", []]);
    // Nothing to press: focus goes by it.
    assert.equal(none.card.focusable, false);
    assert.equal(going.card.focusable, true);
    assert.equal(panel.StatusCard(none.card)[0], "div");
    assert.notEqual(panel.StatusCard(going.card)[0], "div");
    // None registered: the card says so in place of the row, and a game can be added.
    const empty = drawGameTab({ running: null, registered: [] });
    assert.equal(empty.card.content.title, "등록된 게임 없음");
    assert.equal(empty.picker, null);
    assert.equal(empty.texts.includes("등록된 게임이 없어요."), false);
    assert.deepEqual(empty.buttons, ["게임 추가"]);
    // A pause is told before a game runs, games registered or not; none of these dots the tab.
    for (const registered of [[], ["200"]]) {
        const paused = drawGameTab({ running: null, registered, state: { paused: true } });
        assert.deepEqual([paused.card.content.title, paused.card.content.notes], ["일시 중지 중", ["고급 탭에서 해제할 수 있어요."]]);
        assert.equal(paused.warned, undefined);
    }
    assert.equal(none.warned, undefined);
    assert.equal(empty.warned, undefined);
    assert.equal(panel.idleCardContent(null, 0).title, "상태 확인 중");
    assert.deepEqual(none.game, ["등록된 게임의 설정을 확인하고 바꿀 수 있어요."]);

    // Another game chosen: the card and its button are still the running one's.
    const first = globalThis.SP_REACT.useState;
    let at = 0;
    globalThis.SP_REACT.useState = (value) => first(at++ === 0 ? "200" : value);
    try {
        const other = tab({ unlinked_game: 100 });
        assert.deepEqual(other.game, ["실행 중이 아니에요. 설정은 바꿀 수 있어요."]);
        assert.equal(other.card.content.tone, "warn");
        assert.equal(other.buttons[0], "실행 옵션 복구");
    }
    finally {
        globalThis.SP_REACT.useState = first;
    }

    // Streamed, the host composes: a card for any game, with none of its buttons.
    const streamed = tab({ remote_play: "100" }, []);
    assert.equal(streamed.card.content.title, "리모트 플레이 중");
    assert.equal(streamed.card.content.switches, true);
    assert.equal(streamed.card.focusable, true);
    assert.ok(streamed.texts.includes("등록된 게임이 없어요."));
    assert.deepEqual(streamed.buttons, []);
});

test("a registered game that does not run and lacks the launch option has a button that puts it back", async () => {
    const SHORTCUT = 1073741824;
    const XIM = "XMODIFIERS=@im=hangulbridge";
    const { useState } = globalThis.SP_REACT;
    const steamClient = globalThis.SteamClient;
    const written = [];
    let told = null;
    globalThis.SteamClient = { Apps: {
        RegisterForAppDetails: (appId, tell) => {
            const here = { appId, tell, stopped: false };
            told = here;
            return { unregister: () => { here.stopped = true; } };
        },
        SetAppLaunchOptions: (appId, text) => written.push([appId, text]),
    } };
    // The tab with a game chosen, its states as given by their place.
    const shown = (game, states = {}) => {
        let at = 0;
        globalThis.SP_REACT.useState = (value) => { const place = at++; return useState(place === 0 ? "200" : place in states ? states[place] : value); };
        try { return drawGameTab({ running: null, registered: ["200"], ...game }); }
        finally { globalThis.SP_REACT.useState = useState; }
    };
    const follow = () => drawn.effects.find((effect) => effect.toString().includes("followLaunchOption"))();
    const tellOptions = (options) => told.tell({ strLaunchOptions: options });
    try {
        // Not known yet: no button, and the usual note.
        const before = shown();
        assert.deepEqual(before.buttons, ["게임 추가", "이 게임 등록 해제"]);
        assert.deepEqual(before.game, ["실행 중이 아니에요. 설정은 바꿀 수 있어요."]);
        const states = drawn.states;
        const stop = follow();
        assert.equal(told.appId, 200);
        tellOptions("PROTON_LOG=1 %command%");
        const place = states.findIndex((state) => state.set.at(-1) === "200");
        assert.ok(place > 0);
        // Told again as the options change; another input method's own is left alone.
        tellOptions(`${XIM} %command%`);
        assert.equal(states[place].set.at(-1), null);
        tellOptions("");
        assert.equal(states[place].set.at(-1), "200");
        tellOptions("XMODIFIERS=@im=other %command%");
        assert.equal(states[place].set.at(-1), null);
        stop();
        assert.equal(told.stopped, true);

        const lacking = shown({}, { [place]: "200" });
        assert.deepEqual(lacking.buttons, ["실행 옵션 복구", "게임 추가", "이 게임 등록 해제"]);
        assert.deepEqual(lacking.game, ["이 계정에서 실행 옵션이 빠져 있어요."]);
        lacking.press("실행 옵션 복구");
        tellOptions("PROTON_LOG=1 %command%");
        await new Promise((resolve) => setTimeout(resolve, 5));
        assert.deepEqual(written, [[200, `${XIM} PROTON_LOG=1 %command%`]]);

        // What was told of another game is not taken for this one's.
        assert.equal(shown({}, { [place]: "300" }).buttons.includes("실행 옵션 복구"), false);
        // The running game's button is under its card, and one not registered has none.
        assert.equal(shown({ running: "200" }, { [place]: "200" }).buttons.includes("실행 옵션 복구"), false);
        assert.equal(follow(), undefined);
        shown({ running: "200", registered: [] });
        assert.equal(follow(), undefined);

        // A non-Steam game's options are in a field of their own.
        const heard = [];
        internals.followLaunchOption({ appid: 3000000000, app_type: SHORTCUT }, (lacks) => heard.push(lacks));
        told.tell({ strShortcutLaunchOptions: `${XIM} %command%`, strLaunchOptions: "" });
        told.tell({ strShortcutLaunchOptions: "", strLaunchOptions: `${XIM} %command%` });
        assert.deepEqual(heard, [false, true]);
        // A game no longer in the library has no options at all: nothing to put back.
        told.tell({});
        told.tell(undefined);
        assert.deepEqual(heard, [false, true, false, false]);

        // Steam without what tells of them: no button, and the panel goes on.
        for (const Apps of [undefined, {}, { RegisterForAppDetails: () => undefined }]) {
            globalThis.SteamClient = { Apps };
            const stopNone = internals.followLaunchOption({ appid: 200, app_type: 1 }, () => heard.push("told"));
            assert.equal(typeof stopNone, "function");
            stopNone();
        }
        assert.equal(heard.length, 4);
    }
    finally {
        globalThis.SteamClient = steamClient;
        globalThis.SP_REACT.useState = useState;
    }
});

test("the toggle that keeps the keyboard open on Enter tells what it does", () => {
    // The elements' own names are among the texts found.
    const texts = drawGameTab({ running: null, registered: [], tab: "convenience" }).texts.filter((text) => text !== "div");
    const at = texts.indexOf("Enter 눌러도 키보드 유지");
    assert.ok(at >= 0);
    assert.deepEqual(texts.slice(at + 1, at + 3), ["Enter를 눌러도 키보드를 닫지 않아요.", "채팅을 이어서 칠 때 편해요."]);
});

test("what changes Steam's keyboard is at the convenience tab's top, under a heading, with no lines between", () => {
    const section = (state) => {
        let found;
        (function find(part) {
            if (!Array.isArray(part)) return;
            if (part[0] === "PanelSection") found = part;
            part.forEach(find);
        })(drawGameTab({ running: null, registered: [], state, tab: "convenience" }).tree);
        return found.slice(2).filter(Boolean);
    };
    for (const [state, rows] of [[{}, 4], [{ keyboard_opacity: 50 }, 5]]) {
        const drawn = section(state);
        assert.equal(drawn.length, rows);
        assert.equal(drawn[0][0], panel.GroupHeading);
        assert.equal(drawn[0][1].title, "Steam 가상 키보드");
        const [enter, opacity] = [drawn[1], drawn[2][2]];
        assert.equal(enter[0], panel.ToggleRow);
        assert.ok(!enter[1].separator);
        assert.equal(opacity[0], "SliderField");
        assert.equal(opacity[1].bottomSeparator, "none");
        assert.equal(drawn.at(-1)[0], panel.ToggleKeyRows);
    }
});

test("the layouts in Steam's keyboard settings are read, and told to be the Korean and an English one alone or not", () => {
    const findModule = globalThis.DFL.findModule;
    const alone = () => pure.koreanAndEnglishOnly(internals.keyboardLayouts());
    try {
        assert.equal(internals.keyboardLayouts(), null);  // they cannot be read
        assert.equal(alone(), false);
        let settings;
        let searches = 0;
        const store = { GetKeyboardLayoutSettings: () => settings };
        globalThis.DFL.findModule = (filter) => {
            searches += 1;
            return [null, { get broken() { throw new Error("not yet"); }, other: null }, { a: 1, b: store }].find((module) => filter(module));
        };
        for (const [selectedLayouts, currentLayout, expected] of [
            [[0, 13], 13, true], [[13, 0], 0, true], [[13, 28], 13, true],
            [[0], 0, false], [[13], 13, false], [[0, 12], 0, false], [[0, 26], 0, false], [[0, 13, 12], 13, false],
            [[0, 13], 12, false],  // the one in use counts, as it does to Steam
            [[], 13, false],  // none chosen is all of them
        ]) {
            settings = { selectedLayouts, currentLayout };
            assert.equal(alone(), expected, JSON.stringify(settings));
        }
        assert.equal(searches, 1);
        settings = {};  // Steam changed
        assert.equal(internals.keyboardLayouts(), null);
        assert.equal(alone(), false);
    }
    finally {
        globalThis.DFL.findModule = findModule;
    }
});

test("focus on a tab's first toggle, under what takes none, shows the panel's top", () => {
    // Every toggle row drawn in a tab, in order: its name, and whether it scrolls to the top.
    const toggles = (tree) => {
        const found = [];
        (function find(part) {
            if (!Array.isArray(part)) return;
            if (part[0] === panel.ToggleRow) {
                const row = panel.ToggleRow(part[1]);
                const [top] = withAttribute(row, panel.TOP_ROW_ATTR);
                found.push([part[1].label[2][2], top ?? null]);
                assert.equal(row[0], "PanelSectionRow");
                return;
            }
            if (part[0] === panel.AdvancedRows) return find(panel.AdvancedRows(part[1]));
            part.forEach(find);
        })(tree);
        return found;
    };
    for (const [tab, names] of [["convenience", ["Enter 눌러도 키보드 유지", "데스크톱 모드에서 끄기"]], ["advanced", ["일시 중지"]]]) {
        const { tree } = drawGameTab({ running: null, registered: [], state: { keyboard_opacity: 50 }, tab });
        const found = toggles(tree);
        assert.deepEqual(found.map(([name]) => name), names);
        assert.deepEqual(found.map(([, top]) => top !== null), names.map((_, index) => index === 0));
        const group = found[0][1][2];
        assert.equal(group[1].scrollIntoViewWhenChildFocused, "force");
        assert.equal(group[1].fnScrollIntoViewHandler(), true);  // Steam's own scroll left out
        assert.equal(group[2][0], "Field");
    }
});

// Every element drawn with this attribute, at any depth.
function withAttribute(tree, name, found = []) {
    if (!Array.isArray(tree)) return found;
    if (tree[1] && typeof tree[1] === "object" && !Array.isArray(tree[1]) && name in tree[1]) found.push(tree);
    for (const part of tree) withAttribute(part, name, found);
    return found;
}

test("the keys that switch are at the convenience tab's end, under a heading of their own", () => {
    const last = (state) => {
        let section;
        (function find(part) {
            if (!Array.isArray(part)) return;
            if (part[0] === "PanelSection") section = part;
            part.forEach(find);
        })(drawGameTab({ running: null, registered: [], state, tab: "convenience" }).tree);
        return section.at(-1);
    };
    // With the opacity's own toggle above them or not.
    for (const state of [{ toggle_keys: ["hangul"] }, { toggle_keys: ["hangul"], keyboard_opacity: 50 }]) {
        const keys = last(state);
        assert.equal(keys[0], panel.ToggleKeyRows);
        assert.deepEqual(keys[1].state.toggle_keys, ["hangul"]);
        assert.equal(typeof keys[1].onToggleKeyChange, "function");
    }
    const rows = draw(panel.ToggleKeyRows, { state: { toggle_keys: [] }, onToggleKeyChange() {} });
    assert.deepEqual(rows.filter((row) => row?.[0] === panel.GroupHeading).map((row) => row[1].title), ["물리 키보드 한/영 전환 키"]);
    assert.equal(JSON.stringify(rows).includes("자판"), false);  // told with Steam's keyboard
    assert.equal(rows.filter((row) => row?.[0] === panel.ToggleRow).length, 3);
});

test("a game streamed in Remote Play is not chosen, and the one registered here under its id is listed as any other", () => {
    const streamed = (registered) => drawGameTab({ running: "100", registered, state: { remote_play: "100" } });
    const listed = (drawn) => drawn.picker.choices.map((choice) => [choice.data, choice.about]);
    // As with no game running: none chosen, no settings, and the choice open with one game too.
    const none = streamed(["100"]);
    assert.equal(none.picker.selected, "");
    assert.equal(none.picker.disabled, false);
    assert.deepEqual(listed(none), [["100", []]]);
    assert.deepEqual(none.game, ["등록된 게임의 설정을 확인하고 바꿀 수 있어요."]);
    assert.deepEqual(none.buttons, []);
    assert.equal(none.texts.includes("한국어 환경으로 실행"), false);
    assert.equal(none.card.content.title, "리모트 플레이 중");
    // One not registered here has nothing to choose.
    assert.deepEqual(listed(streamed(["200"])), [["200", []]]);

    // Chosen: its settings here, and the button to take it out.
    const first = globalThis.SP_REACT.useState;
    let at = 0;
    globalThis.SP_REACT.useState = (value) => first(at++ === 0 ? "100" : value);
    try {
        const chosen = streamed(["100", "200"]);
        assert.equal(chosen.picker.selected, "100");
        assert.deepEqual(chosen.game, ["이 기기에서 실행할 때 쓰는 설정이에요."]);
        assert.ok(chosen.texts.includes("키보드 닫으면 영문으로"));
        assert.ok(chosen.texts.includes("한국어 환경으로 실행"));
        assert.equal(chosen.buttons.at(-1), "이 게임 등록 해제");
    }
    finally {
        globalThis.SP_REACT.useState = first;
    }
});

test("the game tab is dotted while the card warns, on any tab, and for nothing else", () => {
    for (const tab of tabs.TABS) {
        const warned = (state, rest = {}) => drawGameTab({ running: "100", registered: ["100"], state, tab, ...rest }).warned;
        assert.equal(warned({ restart_games: { 100: "added" } }), "game");
        assert.equal(warned({ unlinked_game: 100 }), "game");
        assert.equal(warned({}), undefined);
        assert.equal(warned({}, { registered: [] }), undefined);
        assert.equal(warned({ xim_running: false, paused: true }), undefined);
        assert.equal(warned({ unlinked_game: 100 }, { running: null }), undefined);
        assert.equal(warned({ unlinked_game: 100, remote_play: "100" }), undefined);
    }
});

test("the card says what keeps Hangul from working, and switches only where the mode would change", () => {
    const running = { active: true, xim_running: true, mode_switchable: true, paused: false };
    const content = (state, rest = {}) => panel.cardContent(state && { ...running, ...state }, { game: { physical: true }, remotePlay: false, why: {}, ...rest });
    const is = (card, tone, title, letter, switches) => assert.deepEqual([card.tone, card.title, card.letter, card.switches], [tone, title, letter, switches]);
    is(content({}), "on", "한글 입력 동작 중", true, true);
    assert.deepEqual(content({}).notes, ["한/영 키, RAlt, Shift+Space"]);
    assert.deepEqual(content({ toggle_keys: [] }).notes, ["이 카드를 눌러 전환해요."]);
    for (const card of [content({ mode_switchable: false }), content({}, { game: {} })]) {
        is(card, "on", "한글 입력 동작 중", true, false);
        assert.deepEqual(card.notes, ["여기서는 한/영을 바꿀 수 없어요."]);
    }
    is(content({ active: false, mode_switchable: false }), "idle", "한글 입력 대기 중", true, false);
    is(content({ xim_running: false }), "idle", "입력 서버 준비 중", true, false);
    is(content({ xim_running: false, paused: true }), "idle", "일시 중지 중", true, false);
    is(content(null), "idle", "상태 확인 중", false, false);
    is(content({}, { game: null }), "idle", "등록되지 않은 게임", false, false);
    for (const [reason, note] of Object.entries(panel.RESTART_REASONS)) {
        // Taken out while it ran, it is not registered any more, and still has to restart.
        const card = content({}, { game: null, why: { restart: reason } });
        is(card, "warn", "게임을 다시 실행해 주세요", false, false);
        assert.deepEqual(card.notes, [note]);
    }
    is(content({}, { why: { unlinked: true } }), "warn", "실행 옵션이 빠져 있어요", false, false);
    is(content({}, { why: { withoutWine: true } }), "warn", "Proton을 찾지 못했어요", false, false);
});

test("the card's edge breathes in its own tone, only with focus on it", () => {
    const styles = ["on", "idle", "warn"].map((tone) => {
        const [, props, [, , css]] = panel.StatusCard({ content: { tone, title: "제목", notes: [], letter: false, switches: false }, hangulMode: false, onSwitch() {} });
        const name = css.match(/\.gpfocus \{[^}]*animation: (\S+) [^}]*infinite/)[1];
        // The frames it names are there, and fade to the edge the card sets.
        const faint = css.match(new RegExp(`@keyframes ${name} \\{ 50% \\{ border-color: var\\((--[\\w-]+)\\)`))[1];
        assert.equal(css.match(/animation:/g).length, 1);
        return props.style[faint];
    });
    assert.ok(styles.every((faint) => /^rgba\(.*, 0\.3\)$/.test(faint)));
    assert.equal(new Set(styles).size, 3);
});

test("a press on the card switches once, and does nothing where it cannot", () => {
    const pressed = [];
    const card = (switches, hangulMode) => panel.StatusCard({
        content: { tone: "on", title: "제목", notes: ["글"], letter: true, switches }, hangulMode, onSwitch: () => pressed.push(hangulMode),
    });
    const [type, props, ...children] = card(true, true);
    assert.equal(type, "Focusable");
    assert.ok(JSON.stringify(children).includes('"가"'));
    assert.ok(JSON.stringify(card(true, false)).includes('"A"'));
    props.onActivate();
    assert.deepEqual(pressed, [true]);
    const [, off] = card(false, true);
    off.onActivate();
    off.onClick();
    assert.deepEqual(pressed, [true]);
    // It keeps focus all the same, as it may change under it.
    assert.equal(off.focusable, true);
    assert.equal(off.onOKActionDescription, undefined);
});

test("a row's value sits at the row's right end, with no column of its own to sit centred in", () => {
    const [, box, value] = panel.columnValue("적용됨");
    assert.equal(value, "적용됨");
    assert.equal(box.style.width, undefined);
    assert.equal(box.style.justifyContent, "flex-end");
    // A toggle goes in as it is, where Steam's own rows have theirs.
    const [, , field] = draw(panel.ToggleRow, { label: "이름", value: true, onChange() {} });
    const [, , toggle] = field[2];
    assert.equal(toggle[0], "Toggle");
    assert.equal(JSON.stringify(field).includes("3px"), false);
});

// The panel's scroller with the tabs' row in it, as the row's hook reads them.
function scrollerWithRow({ rowTop, scrollerTop = 0, scrollTop = 0, padding = "" }) {
    const listeners = new Map();
    const scroller = {
        scrollTop, style: { scrollPaddingTop: padding }, parentElement: null, scrolledTo: [],
        getBoundingClientRect: () => ({ top: scrollerTop }),
        addEventListener: (type, listener) => listeners.set(type, listener),
        removeEventListener: (type, listener) => { if (listeners.get(type) === listener) listeners.delete(type); },
        scrollTo(to) { this.scrolledTo.push(to); this.scrollTop = to.top; },
        scroll(to) { this.scrollTop = to; listeners.get("scroll")?.(); },
        listeners,
    };
    const view = { getComputedStyle: (node) => ({ overflowY: node === scroller ? "auto" : "visible" }) };
    const folds = [];
    const row = {
        ownerDocument: { defaultView: view }, parentElement: { parentElement: scroller }, offsetHeight: 96,
        getBoundingClientRect: () => ({ top: rowTop }),
        style: { setProperty: (name, value) => folds.push([name, value]) },
        folds,
    };
    return { scroller, row };
}

// usePinnedTabs drawn over and over, with the refs and states React would keep.
function pinnedTabs(row) {
    const refs = [];
    const states = [];
    const useRef = globalThis.SP_REACT.useRef;
    const useState = globalThis.SP_REACT.useState;
    let pinned;
    const drawAgain = (tab) => {
        let ref = 0;
        let state = 0;
        globalThis.SP_REACT.useRef = (current) => (refs[ref++] ??= { current });
        globalThis.SP_REACT.useState = (first) => {
            const at = state++;
            if (!(at in states)) states[at] = first;
            return [states[at], (next) => { states[at] = next; }];
        };
        drawn.effects = [];
        pinned = tabs.usePinnedTabs(tab);
        pinned.rowRef.current = row;
        globalThis.SP_REACT.useRef = useRef;
        globalThis.SP_REACT.useState = useState;
        return drawn.effects;
    };
    return { drawAgain, get now() { return pinned; } };
}

test("the tabs' row is pinned where it rests, measured once, and folds its names as the panel scrolls", () => {
    const { scroller, row } = scrollerWithRow({ rowTop: 94, scrollerTop: 50, padding: "7px" });
    const hook = pinnedTabs(row);
    // First drawn: not pinned yet, and measured where it rests under the title.
    let [measure, watch] = hook.drawAgain("game");
    assert.equal(hook.now.stickAt, null);
    measure();
    assert.equal(watch(), undefined);  // nothing to watch before it is measured
    [measure, watch] = hook.drawAgain("game");
    assert.equal(hook.now.stickAt, 44);
    measure();  // not measured again
    const stop = watch();
    assert.equal(hook.drawAgain("game").length, 3);
    assert.equal(hook.now.stickAt, 44);
    assert.equal(hook.now.stuck, false);
    // Rows Steam scrolls to stay under the row, as tall as it is with its padding.
    assert.equal(scroller.style.scrollPaddingTop, "96px");
    assert.deepEqual(row.folds.at(-1), ["--hangul-ime-fold", "0"]);

    scroller.scroll(9);
    assert.deepEqual(row.folds.at(-1), ["--hangul-ime-fold", "0.5"]);
    hook.drawAgain("game");
    assert.equal(hook.now.stuck, true);
    scroller.scroll(300);
    assert.deepEqual(row.folds.at(-1), ["--hangul-ime-fold", "1"]);
    scroller.scroll(0);
    assert.deepEqual(row.folds.at(-1), ["--hangul-ime-fold", "0"]);
    hook.drawAgain("game");
    assert.equal(hook.now.stuck, false);

    // Leaving the panel gives the scroller back the padding it had.
    stop();
    assert.equal(scroller.listeners.size, 0);
    assert.equal(scroller.style.scrollPaddingTop, "7px");
});

test("a panel built anew while scrolled measures the row's resting place, not where it shows", () => {
    // Back from a picker, scrolled 120 px: the row is 76 px over the scroller's top.
    const { row } = scrollerWithRow({ rowTop: -26, scrollerTop: 50, scrollTop: 120 });
    const hook = pinnedTabs(row);
    hook.drawAgain("game")[0]();
    hook.drawAgain("game");
    assert.equal(hook.now.stickAt, 44);
});

test("another tab's page shows from its start, the same tab drawn again stays where it is", () => {
    const { scroller, row } = scrollerWithRow({ rowTop: 94, scrollerTop: 50, scrollTop: 200 });
    const hook = pinnedTabs(row);
    hook.drawAgain("advanced").at(-1)();
    hook.drawAgain("advanced").at(-1)();
    assert.deepEqual(scroller.scrolledTo, []);
    hook.drawAgain("game").at(-1)();
    assert.deepEqual(scroller.scrolledTo, [{ top: 0, behavior: "instant" }]);
});

test("pinned, the row reaches up to the scroller's top edge and covers what scrolls behind it", () => {
    const resting = drawRow({ tab: "game" }).row;
    assert.deepEqual(resting[1].style, { marginBottom: "4px" });
    const rowRef = { current: null };
    const pinned = drawRow({ tab: "game", rowRef, stickAt: 44, stuck: false }).row;
    assert.equal(pinned[1].ref, rowRef);
    assert.equal(pinned[1].style.position, "sticky");
    assert.equal(pinned[1].style.top, 0);
    assert.equal(pinned[1].style.paddingTop, "44px");
    assert.equal(pinned[1].style.marginTop, "-44px");
    assert.ok(pinned[1].style.background);
    assert.equal(pinned[1].style.boxShadow, undefined);
    // What folds away is given back as a margin, so the page under it does not jump.
    assert.equal(pinned[1].style.marginBottom, `calc(4px + ${tabs.TAB_FOLD_PX}px * var(--hangul-ime-fold, 0))`);
    // A shadow only while rows go up behind it.
    assert.ok(drawRow({ tab: "game", stickAt: 44, stuck: true }).row[1].style.boxShadow);
});
