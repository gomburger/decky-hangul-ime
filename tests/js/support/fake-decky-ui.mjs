// @decky/ui as src/ imports it, read from the DFL a test sets, as the build reads
// Decky's global: at each use, so that a test can put in its own for a while.

const use = (name) => (...args) => globalThis.DFL[name](...args);

export const definePlugin = use("definePlugin");
export const findModule = use("findModule");
export const findSP = use("findSP");
export const showModal = use("showModal");
export const Router = new Proxy({}, { get: (_, key) => globalThis.DFL.Router[key] });

// Components are only handed to createElement, which the tests' SP_REACT gives back.
export const ButtonItem = "ButtonItem";
export const ConfirmModal = "ConfirmModal";
export const DialogButton = "DialogButton";
export const Field = "Field";
export const Focusable = "Focusable";
export const ModalRoot = "ModalRoot";
export const PanelSection = "PanelSection";
export const PanelSectionRow = "PanelSectionRow";
export const SliderField = "SliderField";
export const Toggle = "Toggle";
