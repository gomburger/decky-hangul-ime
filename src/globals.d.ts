// What Steam puts in the page, as the plugin uses it. Decky's UI library and the
// React Steam runs (19.1) are imported, from @decky/ui and react, and the build
// reads them from the globals Decky provides (rollup.config.js).

// Steam's client API has no published types. It is reached only from the places
// steam-internals.ts lists.
declare const SteamClient: any;

interface Window {
    App?: any;
}
