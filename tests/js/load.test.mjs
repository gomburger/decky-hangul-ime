// dist/index.js loads, starts and stops, with stand-ins for what Decky and Steam put
// in the page. Its modules import one another in cycles, so a value read as one of
// them loads can come before it is set: this is where that shows, not on the Deck.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const asked = [];
const connected = [];  // the plugin names @decky/api connected with
const listening = new Map();  // event -> listener, as the plugin listens
const page = {
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => ({}),
    head: { appendChild() {} },
    addEventListener() {},
    removeEventListener() {},
};
const anything = (base) => new Proxy(base, { get: (target, name) => target[name] ?? (() => null) });

globalThis.window = globalThis;
globalThis.document = page;
globalThis.localStorage = { getItem: () => null, setItem() {} };
// What @decky/api connects through, as Decky's loader puts it in the page.
window.__DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit = {
    connect: (version, name) => {
        connected.push(name);
        return {
            _version: version,
            // No backend here, and no answer: a refusal would have the settings
            // asked for again on a timer, which keeps the test running.
            callable: (name) => () => {
                asked.push(name);
                return new Promise(() => {});
            },
            addEventListener: (event, listener) => {
                listening.set(event, listener);
                return listener;
            },
            removeEventListener: (event, listener) => {
                if (listening.get(event) === listener) listening.delete(event);
            },
        };
    },
};
globalThis.DFL = anything({ findModule: () => null, findSP: () => null, Router: {} });
globalThis.SP_REACT = anything({ createElement: (...parts) => parts });
globalThis.SteamClient = new Proxy({}, { get: () => new Proxy({}, { get: () => () => ({ unregister() {} }) }) });

test("the plugin loads, starts and stops", async () => {
    const load = (await import("../../dist/index.js")).default;
    const plugin = load();
    // Decky finds the backend by the plugin's name, as plugin.json has it.
    const manifest = JSON.parse(readFileSync(new URL("../../plugin.json", import.meta.url), "utf8"));
    assert.deepEqual(connected, [manifest.name]);
    assert.equal(plugin.name, manifest.name);
    // It listens to what the backend tells of, until it stops.
    assert.deepEqual([...listening.keys()].sort(), ["batch_text_changed", "keyboard_mode"]);
    plugin.onDismount();
    assert.equal(listening.size, 0);
    // Loading asks for the settings and wakes the backend, and nothing else.
    assert.deepEqual([...new Set(asked)].sort(), ["get_state", "notify_change"]);
});
