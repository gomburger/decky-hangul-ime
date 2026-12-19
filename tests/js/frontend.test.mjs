// The frontend's pure functions, from src/pure.ts, which Node runs as it is.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
    NO_WINE_WAIT_MS, addOption, afterOneKey, batchTextDue, gameChoices, gameToShow, gamesByRecent, hasWineProgram, isInputRowState, isProtonTool, keyboardModeDue,
    nextClassSearchAt, pasteMode, removeOption, runsWithoutWine, stillTyping, tabsFold, toggleOn, withLocaleOption, withoutCapsLock,
} from "../../src/pure.ts";

const OPTION = "XMODIFIERS=@im=hangulbridge";

describe("launch options", () => {

    test("the option goes before the game's command", () => {
        assert.equal(addOption(""), `${OPTION} %command%`);
        assert.equal(addOption("%command% -dx11"), `${OPTION} %command% -dx11`);
        assert.equal(addOption("PROTON_LOG=1 %command%"), `${OPTION} PROTON_LOG=1 %command%`);
    });

    test("options with no command are kept after it, as the game's arguments", () => {
        assert.equal(addOption("-dx11"), `${OPTION} %command% -dx11`);
    });

    test("an input method set already is left alone", () => {
        assert.equal(addOption(`${OPTION} %command%`), `${OPTION} %command%`);
        assert.equal(addOption("XMODIFIERS=@im=fcitx %command%"), "XMODIFIERS=@im=fcitx %command%");
    });

    test("removing takes out only this plugin's option", () => {
        assert.equal(removeOption(`${OPTION} %command%`), "");
        assert.equal(removeOption(`${OPTION} %command% -dx11`), "%command% -dx11");
        assert.equal(removeOption(`PROTON_LOG=1 ${OPTION} %command%`), "PROTON_LOG=1 %command%");
        assert.equal(removeOption("XMODIFIERS=@im=fcitx %command%"), "XMODIFIERS=@im=fcitx %command%");
        assert.equal(removeOption(`${OPTION}x %command%`), `${OPTION}x %command%`);
        assert.equal(removeOption(""), "");
    });

    test("the Korean locale goes before the command, in place of one set by hand, and comes out", () => {
        const LOCALE = "HOST_LC_ALL=ko_KR.UTF-8";
        assert.equal(withLocaleOption("", true), `${LOCALE} %command%`);
        assert.equal(withLocaleOption(`${OPTION} %command%`, true), `${LOCALE} ${OPTION} %command%`);
        assert.equal(withLocaleOption("HOST_LC_ALL=ja_JP.UTF-8 %command% -dx11", true), `${LOCALE} %command% -dx11`);
        assert.equal(withLocaleOption("-dx11", true), `${LOCALE} %command% -dx11`);
        assert.equal(withLocaleOption(`${LOCALE} %command%`, false), "");
        assert.equal(withLocaleOption(`${LOCALE} ${OPTION} %command%`, false), `${OPTION} %command%`);
    });

    test("adding and removing gives back options that had a command", () => {
        for (const options of ["", "%command% -dx11", "PROTON_LOG=1 %command%"]) {
            assert.equal(removeOption(addOption(options)), options);
        }
    });
});

describe("Steam's toggle states", () => {

    test("on for one key, locked, or held", () => {
        assert.equal(toggleOn(0), false);
        for (const state of [1, 2, 3, 4, 5, 6]) assert.equal(toggleOn(state), true, `state ${state}`);
        assert.equal(toggleOn(8), false);
    });

    test("a toggle on for one key goes off after it; locked or held stays", () => {
        assert.equal(afterOneKey(0), 0);
        assert.equal(afterOneKey(1), 0);
        assert.equal(afterOneKey(2), 2);
        assert.equal(afterOneKey(4), 4);
        assert.equal(afterOneKey(5), 4);
        assert.equal(afterOneKey(6), 6);
        assert.equal(afterOneKey(8), 0);
    });
});

describe("Caps Lock while Hangul shows", () => {

    test("an update turning it on turns it off, and nothing else changes", () => {
        const update = { layoutState: 0, toggleStates: { CapsLock: 2, Shift: 1 } };
        assert.deepEqual(withoutCapsLock(update), { layoutState: 0, toggleStates: { CapsLock: 0, Shift: 1 } });
        assert.equal(update.toggleStates.CapsLock, 2);  // the update itself is left as it was
    });

    test("an update without it goes as it is", () => {
        for (const update of [undefined, null, {}, { toggleStates: {} }, { toggleStates: { CapsLock: 0 } }]) {
            assert.equal(withoutCapsLock(update), update);
        }
    });
});

describe("the input row's state", () => {

    test("is known by its fields", () => {
        assert.equal(isInputRowState({ strText: "", nCursorPos: 0, bVisible: false }), true);
    });

    test("the candidates' state, other values and other shapes are not it", () => {
        assert.equal(isInputRowState({ strText: "", nCursorPos: 0, bVisible: false, vecCandidates: [] }), false);
        assert.equal(isInputRowState({ strText: "", nCursorPos: 0 }), false);
        for (const value of [null, undefined, "text", 0]) assert.ok(!isInputRowState(value), String(value));
    });
});

describe("searching for the keyboard's style classes", () => {

    test("each miss waits longer, and after the last it waits for the plugin to load again", () => {
        assert.equal(nextClassSearchAt(1, 1000), 1000 + 3000);
        assert.equal(nextClassSearchAt(2, 1000), 1000 + 30000);
        assert.equal(nextClassSearchAt(3, 1000), 1000 + 300000);
        assert.equal(nextClassSearchAt(4, 1000), Infinity);
        assert.equal(nextClassSearchAt(10, 1000), Infinity);
    });
});

describe("asking for the keyboard mode", () => {

    test("on every look while a keyboard is open or a game uses the bridge", () => {
        assert.equal(keyboardModeDue(true, false, 0), true);
        assert.equal(keyboardModeDue(false, true, 0), true);
        assert.equal(keyboardModeDue(true, true, 0), true);
    });

    test("otherwise every 5 s", () => {
        assert.equal(keyboardModeDue(false, false, 0), false);
        assert.equal(keyboardModeDue(false, false, 4999), false);
        assert.equal(keyboardModeDue(false, false, 5000), true);
    });

    test("told of each change, every 2 s while it may be needed, and every 30 s otherwise", () => {
        assert.equal(keyboardModeDue(true, false, 1999, true), false);
        assert.equal(keyboardModeDue(false, true, 1999, true), false);
        assert.equal(keyboardModeDue(true, true, 2000, true), true);
        assert.equal(keyboardModeDue(false, false, 5000, true), false);
        assert.equal(keyboardModeDue(false, false, 29999, true), false);
        assert.equal(keyboardModeDue(false, false, 30000, true), true);
    });
});

describe("asking for the input row's text", () => {

    test("on every look where the backend does not tell of a change", () => {
        assert.equal(batchTextDue(false, false, 0), true);
    });

    test("told of each change, as it is told, and every 2 s all the same", () => {
        assert.equal(batchTextDue(true, true, 0), true);
        assert.equal(batchTextDue(false, true, 1999), false);
        assert.equal(batchTextDue(false, true, 2000), true);
    });
});

describe("letters held while switching to Hangul", () => {
    const open = { name: "open" };
    const closed = { name: "closed" };
    const held = [
        { keyboard: open, letter: "g" },
        { keyboard: closed, letter: "u" },
        { keyboard: open, letter: "u" },
    ];

    test("go only to keyboards still typing into the game, in order", () => {
        const sent = stillTyping(held, (keyboard) => keyboard === open);
        assert.deepEqual(sent.map((item) => item.letter), ["g", "u"]);
        assert.ok(sent.every((item) => item.keyboard === open));
    });

    test("with the keyboard closed, nothing goes", () => {
        assert.deepEqual(stillTyping(held, () => false), []);
    });
});

describe("games with no Wine program", () => {

    const processes = [{ app_id: "3" }, { app_id: "3" }, { app_id: "2331900503" }];

    test("a game has a Wine program when one runs with its app id, a number or not", () => {
        assert.equal(hasWineProgram(processes, "3"), true);
        assert.equal(hasWineProgram(processes, 2331900503), true);
        assert.equal(hasWineProgram(processes, "4"), false);
        assert.equal(hasWineProgram([], "3"), false);
    });

    test("one with none is told of only once it has run long enough to start them", () => {
        const started = 1_000_000;
        assert.equal(runsWithoutWine([], "4", started, started + NO_WINE_WAIT_MS - 1), false);
        assert.equal(runsWithoutWine([], "4", started, started + NO_WINE_WAIT_MS), true);
        assert.equal(runsWithoutWine(processes, "3", started, started + 10 * NO_WINE_WAIT_MS), false);
    });
});

describe("games to add from the library", () => {

    const SHORTCUT = 1073741824;

    test("Steam games and shortcuts, each once, none registered, the last played first", () => {
        const apps = [
            { appid: 10, display_name: "Old", app_type: 1, rt_last_time_played_or_installed: 100 },
            { appid: 20, display_name: "Shortcut", app_type: SHORTCUT, rt_last_time_played_or_installed: 300 },
            { appid: 30, display_name: "Registered", app_type: 1, rt_last_time_played_or_installed: 500 },
            { appid: 40, display_name: "A tool", app_type: 4, rt_last_time_played_or_installed: 400 },
            { appid: 20, display_name: "Shortcut", app_type: SHORTCUT, rt_last_time_played_or_installed: 300 },
            { appid: 50, display_name: " ", app_type: 1, rt_last_time_played_or_installed: 200 },
            { appid: 0, display_name: "No id", app_type: 1 },
        ];
        assert.deepEqual(gameChoices(apps, SHORTCUT, new Set(["30"])), [
            { appid: 20, name: "Shortcut", appType: SHORTCUT },
            { appid: 50, name: "앱 ID 50", appType: 1 },
            { appid: 10, name: "Old", appType: 1 },
        ]);
    });

    test("the same time, by name", () => {
        const apps = [{ appid: 2, display_name: "B", app_type: 1 }, { appid: 1, display_name: "A", app_type: 1 }];
        assert.deepEqual(gameChoices(apps, SHORTCUT, new Set()).map((game) => game.name), ["A", "B"]);
    });

    test("a Proton is any tool named so; none, Linux runtimes and others are not", () => {
        for (const name of ["proton_11", "proton_experimental", "Proton-GE Latest", "GE-Proton11-14-x86_64"]) assert.equal(isProtonTool(name), true, name);
        for (const name of ["", null, undefined, "steamlinuxruntime", "steamlinuxruntime_sniper", "Luxtorpeda"]) assert.equal(isProtonTool(name), false, String(name));
    });
});

describe("paste mode", () => {

    test("one of three, holding until Enter winning as in the backend", () => {
        assert.equal(pasteMode({ paste_batch: true, paste_word: false }), "batch");
        assert.equal(pasteMode({ paste_batch: false, paste_word: true }), "word");
        assert.equal(pasteMode({ paste_batch: false, paste_word: false }), "char");
        assert.equal(pasteMode({ paste_batch: true, paste_word: true }), "batch");
    });

    test("a game saved before there was a choice holds until Enter", () => {
        assert.equal(pasteMode({}), "batch");
        assert.equal(pasteMode(null), "batch");
    });
});

describe("the game the panel shows", () => {
    const registered = ["100", "200"];

    test("the running game shows first, registered or not", () => {
        assert.equal(gameToShow("200", registered, null), "200");
        assert.equal(gameToShow("300", registered, null), "300");
    });

    test("one chosen in the panel shows instead, while it is registered or runs", () => {
        assert.equal(gameToShow("200", registered, "100"), "100");
        assert.equal(gameToShow("300", registered, "300"), "300");
        assert.equal(gameToShow(null, registered, "200"), "200");
        // Removed since, or added and not yet registered: as if none were chosen.
        assert.equal(gameToShow("200", registered, "999"), "200");
        assert.equal(gameToShow(null, registered, "999"), null);
    });

    test("with no game running, none until one is chosen", () => {
        assert.equal(gameToShow(null, registered, null), null);
        assert.equal(gameToShow(null, [], null), null);
        assert.equal(gameToShow(null, [], "100"), null);
    });
});

describe("the games to choose from", () => {
    const game = (appId, name, playedAt) => ({ appId, name, playedAt });
    const order = (games, running) => gamesByRecent(games, running).map((one) => one.appId);

    test("the one played last comes first", () => {
        assert.deepEqual(order([game("1", "가", 100), game("2", "나", 300), game("3", "다", 200)], null), ["2", "3", "1"]);
    });

    test("the running one comes before all, whenever Steam says it was last played", () => {
        assert.deepEqual(order([game("1", "가", 100), game("2", "나", 300), game("3", "다", 0)], "3"), ["3", "2", "1"]);
    });

    test("games with the same time, or none, go by name", () => {
        assert.deepEqual(order([game("1", "다", 0), game("2", "가", 0), game("3", "나", 50)], null), ["3", "2", "1"]);
    });

    test("the list handed in is left as it was", () => {
        const games = [game("1", "가", 100), game("2", "나", 300)];
        gamesByRecent(games, null);
        assert.deepEqual(games.map((one) => one.appId), ["1", "2"]);
    });
});

describe("the pinned tabs' names", () => {
    test("fold away over the first pixels the panel scrolls, and stay folded further down", () => {
        assert.equal(tabsFold(0, 18), 0);
        assert.equal(tabsFold(9, 18), 0.5);
        assert.equal(tabsFold(18, 18), 1);
        assert.equal(tabsFold(400, 18), 1);
        assert.equal(tabsFold(-3, 18), 0);  // pulled past the top
    });
});
