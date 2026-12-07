#!/usr/bin/env python3
"""Package the plugin for Decky's "Install Plugin from ZIP File".

Runs the tests, the frontend's too where Node is installed, checks that
dist/ is what src/ builds to, where the build tools are installed, and that
it parses in Steam's own engine when Steam is reachable, as does the keyboard
opacity style's choice of elements, then writes decky-hangul-ime-<version>.zip, version from
package.json, to the folder above the project, and checks that every file in the
zip matches its source. `build.py DIR` writes to DIR instead.
"""

import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent
NAME = "decky-hangul-ime"
OUT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT.parent
# The frontend as built, and its source map: the sources of what is bundled with it.
DIST_FILES = ["dist/index.js", "dist/index.js.map"]
FILES = ["package.json", "main.py", "plugin.json", "LICENSE", "THIRD_PARTY_NOTICES.md", "README.md"] + DIST_FILES + sorted(
    f"py_modules/{path.name}" for path in (ROOT / "py_modules").glob("*.py")
)
# A helper kept in the repository, not shipped: evaluates JavaScript in a Steam page.
CEF_EVAL = ROOT / "tools" / "cef_eval.py"
# The helper's VERSION this needs: 2 reads the expression from stdin. An older one
# would take "-" as the expression, and the check would pass as Steam not reached.
CEF_EVAL_VERSION = 2
# Prints the keyboard opacity style as src/ makes it (check_opacity_selectors).
OPACITY_CSS = ROOT / "tools" / "opacity_css.mjs"
# A page as Steam's, to try that style on: a holder with the keyboard and its
# backdrop; one of the same class without the keyboard, as a dialog or the page may
# have it; and one with the keyboard deeper down. Which element each rule picks,
# then none of the holder's once the page is back above the keyboard.
OPACITY_PROBE = """(() => {
  const d = document.implementation.createHTMLDocument("probe");
  d.body.innerHTML = '<div id=holder class="holder- a"><div id=backdrop class="backdrop-"></div><div id=keyboard class="kb1- x"></div></div>'
    + '<div id=other class="holder- a"><div id=dialog class="dialog-"></div><div id=page class="page-"></div></div>'
    + '<div id=deep class="holder-"><div id=wrap><div id=inner class="kb2-"></div></div><div id=beside></div></div>';
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(%s);
  const ids = [...d.querySelectorAll("[id]")].map((element) => element.id);
  const picked = () => [...sheet.cssRules].map((rule) => ids.filter((id) => d.getElementById(id).matches(rule.selectorText)));
  const over = picked();
  d.documentElement.setAttribute("data-hangul-ime-page-above-keyboard", "");
  return JSON.stringify({ over, above: picked() });
})()"""
OPACITY_EXPECTED = {
    "over": [["keyboard", "inner"], ["holder"], ["backdrop"]],
    "above": [["keyboard", "inner"], [], []],
}


def run_tests():
    environment = {key: value for key, value in os.environ.items() if key != "DISPLAY"}
    result = subprocess.run(
        [sys.executable, "-B", "-m", "unittest", "discover", "-q"],
        cwd=ROOT / "tests", env=environment, capture_output=True, text=True,
    )
    if result.returncode:
        sys.exit(result.stderr)
    ran = [line for line in result.stderr.splitlines() if line.startswith("Ran ")]
    print(f"tests: {ran[-1] if ran else 'no output'}, OK")


def check_frontend_build():
    """dist/ is committed, so that a release needs no Node: it has to be what src/
    builds to now. The build also type-checks src/ and stops on an error. Needs Node
    and the tools from package-lock.json (npm ci).

    Decky's rollup preset always builds into dist/, emptying it first, so the build
    runs there, and what was committed is put back if it fails or comes out different."""
    node = shutil.which("node")
    rollup = ROOT / "node_modules" / "rollup" / "dist" / "bin" / "rollup"
    if not node or not rollup.exists():
        print("frontend build check: skipped, " + ("no node" if not node else "no build tools (npm ci)"))
        return
    committed = {name: (ROOT / name).read_bytes() if (ROOT / name).exists() else None for name in DIST_FILES}
    try:
        result = subprocess.run(
            [node, str(rollup), "-c", "--silent"], cwd=ROOT, capture_output=True, text=True, timeout=300,
        )
    except subprocess.TimeoutExpired:
        result = None
    built = {name: (ROOT / name).read_bytes() if (ROOT / name).exists() else None for name in DIST_FILES}
    if result is None or result.returncode or built != committed:
        restore_dist(committed)
    if result is None:
        sys.exit("frontend build timed out")
    if result.returncode:
        sys.exit(f"frontend build failed:\n{result.stdout}{result.stderr}")
    if built != committed:
        sys.exit("dist/ is not what src/ builds to: run npm run build")
    print("frontend build check: dist/ is built from src/, OK")


def restore_dist(files):
    for name, data in files.items():
        path = ROOT / name
        if data is None:
            path.unlink(missing_ok=True)
        else:
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(data)


def run_js_tests():
    """The frontend's tests under Node's own test runner: its pure functions from
    src/, and the built file loading with stand-ins for Decky and Steam."""
    node = shutil.which("node")
    if not node:
        print("js tests: skipped, no node")
        return
    result = subprocess.run(
        [node, "--test", "--test-reporter=tap", "tests/js/"], cwd=ROOT, capture_output=True, text=True, timeout=120,
    )
    if result.returncode:
        sys.exit(result.stdout + result.stderr)
    counts = dict(line[2:].split(" ", 1) for line in result.stdout.splitlines()
                  if line.startswith(("# tests ", "# pass ")))
    print(f"js tests: {counts.get('tests', '?')} run, {counts.get('pass', '?')} passed, OK")


def check_script():
    """Parse dist/index.js in Steam's engine, which is what runs it."""
    if not CEF_EVAL.exists():
        print("parse check: skipped, no CEF helper")
        return
    found = re.search(r"^VERSION = (\d+)$", CEF_EVAL.read_text(encoding="utf-8"), re.MULTILINE)
    if not found or int(found.group(1)) < CEF_EVAL_VERSION:
        sys.exit(f"parse check: {CEF_EVAL} is older than version {CEF_EVAL_VERSION} (reading stdin)")
    source = (ROOT / "dist/index.js").read_text(encoding="utf-8")
    source = "\n".join(line for line in source.split("\n") if not line.startswith("export "))
    expression = "(()=>{try{new Function(%s);return 'parse ok'}catch(e){return 'ERR '+e}})()" % json.dumps(source)
    # On stdin: the bundle is longer than one argument may be (128 KiB on Linux).
    result = subprocess.run(
        [sys.executable, str(CEF_EVAL), "SharedJSContext", "-"], input=expression, capture_output=True, text=True,
    )
    answer = result.stdout.strip()
    if "parse ok" in answer:
        print("parse check: ok")
    elif "ERR" in answer:
        sys.exit(f"parse check failed: {answer}")
    else:
        print("parse check: skipped, Steam not reachable")


def check_opacity_selectors():
    """Try the keyboard opacity style in Steam's engine: the holder it moves and
    empties is only one with the keyboard's frame as its own child (:has), never
    another element of its class, as a dialog or the page."""
    node = shutil.which("node")
    if not node or not CEF_EVAL.exists():
        print("opacity selector check: skipped, " + ("no node" if not node else "no CEF helper"))
        return
    css = subprocess.run([node, str(OPACITY_CSS)], cwd=ROOT, capture_output=True, text=True, timeout=60)
    if css.returncode:
        sys.exit(f"opacity selector check: could not make the style:\n{css.stderr}")
    result = subprocess.run(
        [sys.executable, str(CEF_EVAL), "SharedJSContext", "-"],
        input=OPACITY_PROBE % json.dumps(css.stdout), capture_output=True, text=True,
    )
    # The helper fails where Steam is not reached. Reached, it prints what the probe
    # returned, or the error it threw: that is a failure, not a skip.
    if result.returncode or not result.stdout.strip():
        print("opacity selector check: skipped, Steam not reachable")
        return
    try:
        picked = json.loads(json.loads(result.stdout))
    except (ValueError, TypeError):
        sys.exit(f"opacity selector check failed: {result.stdout.strip()}")
    if picked != OPACITY_EXPECTED:
        sys.exit(f"opacity selector check failed: picked {picked}, expected {OPACITY_EXPECTED}")
    print("opacity selector check: ok")


def remove_caches():
    for cache in ROOT.rglob("__pycache__"):
        shutil.rmtree(cache)


def write_zip(path):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for file in FILES:
            archive.write(ROOT / file, f"{NAME}/{file}")


def check_zip(path, version):
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        if names != [f"{NAME}/{file}" for file in FILES]:
            sys.exit(f"unexpected files in {path}")
        for file in FILES:
            if archive.read(f"{NAME}/{file}") != (ROOT / file).read_bytes():
                sys.exit(f"{file} in {path} differs from the source")
        shipped = json.loads(archive.read(f"{NAME}/package.json"))["version"]
    if shipped != version:
        sys.exit(f"version {shipped} in {path}, expected {version}")


def main():
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    run_tests()
    check_frontend_build()
    run_js_tests()
    check_script()
    check_opacity_selectors()
    remove_caches()
    OUT.mkdir(exist_ok=True)
    versioned = OUT / f"{NAME}-{version}.zip"
    write_zip(versioned)
    check_zip(versioned, version)
    print(f"{versioned}  {versioned.stat().st_size:,} bytes")
    print(f"{len(FILES)} files, version {version}")


if __name__ == "__main__":
    main()
