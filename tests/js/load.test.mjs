// dist/index.js loads, starts and stops, with stand-ins for what Decky and Steam put
// in the page. Its modules import one another in cycles, so a value read as one of
// them loads can come before it is set: this is where that shows, not on the Deck.

import assert from "node:assert/strict";
import { test } from "node:test";

const asked = [];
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
window.__DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit = {
    connect: () => ({
        // No backend here, and no answer: a refusal would have the settings
        // asked for again on a timer, which keeps the test running.
        callable: (name) => () => {
            asked.push(name);
            return new Promise(() => {});
        },
    }),
};
globalThis.DFL = anything({ definePlugin: (load) => load, findModule: () => null, findSP: () => null, Router: {} });
globalThis.SP_REACT = anything({ createElement: (...parts) => parts });
globalThis.SteamClient = new Proxy({}, { get: () => new Proxy({}, { get: () => () => ({ unregister() {} }) }) });

test("the plugin loads, starts and stops", async () => {
    const load = (await import("../../dist/index.js")).default;
    const plugin = load();
    assert.equal(plugin.name, "Hangul IME Bridge");
    plugin.onDismount();
    // Loading asks for the settings and wakes the backend, and nothing else.
    assert.deepEqual([...new Set(asked)].sort(), ["get_state", "notify_change"]);
});
