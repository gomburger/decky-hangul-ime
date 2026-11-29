// What Decky and Steam put in the page, as the plugin uses it. DFL is Decky's UI
// library and SP_REACT the React Steam runs (19.1), both globals here, not imports,
// so that the built file reads them as Decky provides them.
declare const DFL: typeof import("@decky/ui");
declare const SP_REACT: typeof import("react");

// Steam's client API has no published types. It is reached only from the places
// steam-internals.ts lists.
declare const SteamClient: any;

interface Window {
    __DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit?: any;
    App?: any;
}
