// @decky/api as src/ uses it: calls to the backend answer as a test sets them in
// answers (by default never, as there is no backend), and events go to listeners.

export const answers = {};
export const asked = [];
export const listeners = new Map();  // event -> its listener

export const callable = (name) => (...args) => {
    asked.push(name);
    return answers[name] ? answers[name](...args) : new Promise(() => {});
};

const listen = (event, listener) => {
    listeners.set(event, listener);
    return listener;
};
export let addEventListener = listen;

// Decky's API 1, as @decky/api connects to it there: no addEventListener, until
// the function returned is called.
export function withoutEvents() {
    addEventListener = undefined;
    return () => { addEventListener = listen; };
}

export const removeEventListener = (event, listener) => {
    if (listeners.get(event) === listener) listeners.delete(event);
};
