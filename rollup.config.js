// dist/index.js, the one file Decky loads, from src/. The output is meant to read
// as the source does: no minifying, and modern syntax left as it is, since Steam's
// engine runs it. DFL and SP_REACT are globals Decky provides, not imports.
import typescript from "@rollup/plugin-typescript";

export default {
    input: "src/index.ts",
    output: {
        file: "dist/index.js",
        format: "es",
    },
    plugins: [typescript({ noEmit: false, outDir: undefined, declaration: false, noEmitOnError: true })],
};
