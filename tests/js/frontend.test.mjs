// The frontend's pure functions, from src/pure.ts, which Node runs as it is.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
    addOption, afterOneKey, isInputRowState, keyboardModeDue, nextClassSearchAt, removeOption, stillTyping, toggleOn,
    withoutCapsLock,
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
