// dist/index.js, the one file Decky loads, from src/, with Decky's own preset as
// its plugin template has it. The output is meant to read as the source does: the
// preset neither minifies nor lowers modern syntax, which Steam's engine runs.
// @decky/ui and react, imported, are read from DFL and SP_REACT, the globals Decky
// provides. The preset also writes dist/index.js.map, shipped with it: the sources
// of what is bundled, @decky/api's among them, for Steam's debugger. Type errors
// stop the build (noEmitOnError in tsconfig.json), as the preset's TypeScript step
// only warns of them otherwise.
import deckyPlugin from "@decky/rollup";

export default deckyPlugin({});
