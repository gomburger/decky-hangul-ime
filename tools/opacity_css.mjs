// Prints the keyboard opacity style as src/opacity.ts makes it, for build.py to try
// in Steam's own engine (check_opacity_selectors): keyboard classes kb1- and kb2-,
// holder class holder-, at 65 %. Not shipped in the plugin's ZIP.
import "../tests/js/support/src-hooks.mjs";

globalThis.window = globalThis;
globalThis.document = { hasFocus: () => false, querySelector: () => null, getElementById: () => null };
globalThis.DFL = new Proxy({}, { get: () => () => null });
globalThis.SP_REACT = new Proxy({}, { get: () => () => null });

const { opacityCss } = await import("../src/opacity.ts");
process.stdout.write(opacityCss(["kb1-", "kb2-"], ["holder-"], 65));
