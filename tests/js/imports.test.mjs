// How src/ modules import each other: no cycle, and Steam's internals below the
// plugin's own behaviour. Read from the sources, imports of types aside, as they
// are gone once built.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const SRC = new URL("../../src/", import.meta.url);
const modules = readdirSync(SRC).filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".d.ts"));
const name = (file) => file.replace(/\.tsx?$/, "");

function importsOf(file) {
    const source = readFileSync(new URL(file, SRC), "utf8");
    const found = [];
    for (const [, what, from] of source.matchAll(/^import\s+(type\s+)?[^;]*?from\s+"\.\/([^"]+)";/gms)) {
        if (!what) found.push(from);
    }
    return found;
}

const graph = new Map(modules.map((file) => [name(file), importsOf(file)]));

test("every module imported is there", () => {
    for (const [module, imports] of graph) {
        for (const imported of imports) assert.ok(graph.has(imported), `${module} imports ${imported}`);
    }
});

test("no module imports itself by way of others", () => {
    const done = new Set();
    const path = [];
    const visit = (module) => {
        const at = path.indexOf(module);
        assert.equal(at, -1, `cycle: ${[...path.slice(at), module].join(" -> ")}`);
        if (done.has(module)) return;
        path.push(module);
        for (const imported of graph.get(module)) visit(imported);
        path.pop();
        done.add(module);
    };
    for (const module of graph.keys()) visit(module);
});

test("Steam's internals import none of the plugin's own behaviour", () => {
    assert.deepEqual(graph.get("steam-internals").toSorted(), ["backend", "pure", "shared"]);
    assert.deepEqual(graph.get("shared"), []);
    assert.deepEqual(graph.get("pure"), []);
});
