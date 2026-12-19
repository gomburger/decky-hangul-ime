"""Decky backend: runs the input bridge, and tells it which game has focus.

xim_daemon.py gives each game display an XIM server, and does the Hangul typing. It
runs while any game is registered, because a game has to find it already there when
the game starts. This backend tells it, through small files, which keyboards the
focused game uses.
"""

import asyncio
import functools
import json
import logging
import os
import re
import signal
import socket
import select
import shutil
import subprocess
import sys
import threading
import time

PLUGIN_DIR = os.environ.get("DECKY_PLUGIN_DIR", os.path.dirname(os.path.abspath(__file__)))
# Decky puts py_modules on the path; this also covers loading main.py on its own.
if os.path.join(PLUGIN_DIR, "py_modules") not in sys.path:
    sys.path.insert(0, os.path.join(PLUGIN_DIR, "py_modules"))

from state_files import (  # noqa: E402
    BACKSPACE_HOLD_MS, BATCH_ROW_MISSING, BATCH_TEXT, DIRECT, ENTER_COMMIT, ERASE_TEXT, STEAM_PATH, GAME_OPTIONS, IME_WAKE, MODE, MODE_REQUEST, PASTE, PASTE_BATCH, PASTE_GAP_MS, PASTE_PREVIEW, PASTE_WORD, PHYSICAL, TOGGLE_KEYS,
    WAKE_WAIT_MS,
    VIRTUAL, state_path,
)
from key_watch import RawKeyWatch, RootPropertyWatch, display_lost, park_on_lost_display  # noqa: E402
from state_watch import DAEMON_FILES, StateWatch  # noqa: E402

try:
    import decky  # Decky's own module, there only as Decky runs the plugin
except ImportError:
    decky = None

SETTINGS_DIR = os.environ.get("DECKY_PLUGIN_SETTINGS_DIR", "/tmp/hangul-ime-bridge")
USER_HOME = os.environ.get("DECKY_USER_HOME", "/home/deck")
SETTINGS_FILE = os.path.join(SETTINGS_DIR, "settings.json")
# As it was before a game's options were shared between accounts (share_options).
UNSHARED_SETTINGS_FILE = os.path.join(SETTINGS_DIR, "settings-before-1.6.0.json")
DAEMON_SCRIPT = os.path.join(PLUGIN_DIR, "py_modules", "xim_daemon.py")
# How often the processes are matched to the focus and settings, when nothing calls
# for it sooner: a change of focus, a game or stream starting or ending, or a
# setting, wakes it at once. While a registered game is in focus it looks every
# second all the same, for a game started without the launch option or an input
# server that stopped; and so it does with no watch of the focus to wake it.
POLL_SECONDS = 1.0
IDLE_POLL_SECONDS = 10.0
# With no registered game in focus this long, the idle looks stop too: the focus
# watch, Steam's notices and the settings wake it, and so does a watch that ends.
IDLE_STOP_SECONDS = 60.0
# Steam tells of a game or stream as it starts or ends, before its processes are
# there or gone (the streaming client starts after the notice): for a while after
# one, it looks every second.
NOTICE_FOLLOW_SECONDS = 15.0
FOCUS_PROPERTIES = ("GAMESCOPE_FOCUSED_APP", "GAMESCOPE_FOCUSED_WINDOW")
# How soon after the pause is turned off its input servers start: a few polls.
RESUME_START_SECONDS = 10.0
# Waiting for the daemon to take a mode asked for: how often to look, and how long.
# It takes a request as it is written, or within 0.25 s where it cannot be told of
# one and looks on a timer: the wait covers both.
MODE_POLL_SECONDS = 0.05
MODE_SETTLE_SECONDS = 0.8
XIM_MODIFIER = b"@im=hangulbridge"
# Events for the frontend (backend.ts has the same names), each sent only as what it
# tells of changes: the keyboard mode, as keyboard_mode() gives it, and that the text
# held for the input row changed. That one carries no text: Decky's loader logs an
# event it cannot deliver, arguments and all, so the frontend asks for the text as
# before, and that answer is not logged. Each mode and each text, sent or answered,
# has a number that only grows (next_seq), so the frontend can drop one older than
# one it has seen, however late it comes; the event for the text carries only that.
KEYBOARD_MODE_EVENT = "keyboard_mode"
BATCH_TEXT_EVENT = "batch_text_changed"
# How often to look again whether the focused game was started with the launch option.
LINK_CHECK_SECONDS = 5.0
# Remote Play: the keys that switch the host PC between Hangul and English, as
# keycodes on the streaming client's display (Right Alt, Hangul); and how long the
# Right Alt the plugin sends itself may take to come back there.
HOST_TOGGLE_KEYCODES = frozenset((108, 130))
OWN_TOGGLE_SECONDS = 0.6
# How often a watch's thread wakes with nothing to read, to see whether to stop.
WATCH_POLL_SECONDS = 0.5
# An input server stopping sooner than this after its start counts as failing.
DAEMON_QUICK_STOP_SECONDS = 10.0
# The watch of the input servers' files is started again as the sync loop looks, but
# not sooner than this after it last started: one that cannot run would otherwise be
# tried at every look, and one that ends at once would wake the loop again and again.
DAEMON_WATCH_RETRY_SECONDS = 30.0
DAEMON_RETRY_MAX_SECONDS = 60
DISPLAY_PROBE_SECONDS = 0.2
# How long direct mode holds Backspace before typing what replaces the text.
DEFAULT_BACKSPACE_HOLD_MS = 50
MIN_BACKSPACE_HOLD_MS = 10
MAX_BACKSPACE_HOLD_MS = 100
# Each wait of a paste. A game reads keys once a frame, so each has to be longer than
# a frame: 35 ms holds down to 30 fps.
DEFAULT_PASTE_GAP_MS = 35
MIN_PASTE_GAP_MS = 20
MAX_PASTE_GAP_MS = 70
# Per game, for the plugin alone, with what a game starts with: whether closing the
# Steam keyboard after typing into the game switches to English, so its keys work
# as controls again.
ENGLISH_ON_CLOSE = "english_on_close"
GAME_SETTINGS = {ENGLISH_ON_CLOSE: True}
# After Enter, how long before the key that wakes a game's IME, per game.
DEFAULT_WAKE_WAIT_MS = 500
MIN_WAKE_WAIT_MS = 0
MAX_WAKE_WAIT_MS = 1000
# The keys that switch between Hangul and English, all on unless turned off.
TOGGLE_KEY_NAMES = ("hangul", "right_alt", "shift_space")
# How the composition reaches a game: through the IME, typed as text, or pasted.
SEND_METHODS = {"ime": (), "direct": (DIRECT,), "paste": (PASTE,)}
# How pasted text is held: until Enter, until Space, or not at all (set_paste_mode).
PASTE_MODES = {"batch": (PASTE_BATCH,), "word": (PASTE_WORD,), "char": ()}
# A game's options turned on and off one by one (set_game_input). A registered game
# always uses both keyboards, and its send method and paste mode are each chosen as
# one (set_send_method, set_paste_mode).
GAME_TOGGLES = (ERASE_TEXT, IME_WAKE, PASTE_PREVIEW, ENTER_COMMIT)
DEFAULT_KEYBOARD_OPACITY = 100
MIN_KEYBOARD_OPACITY = 30
MAX_KEYBOARD_OPACITY = 100
OWN_PROCESS = re.compile(r"^(\\\\\?\\)?(c:\\windows\\|.*\\compatibilitytools\.d\\)", re.IGNORECASE)
EXE_NAME = re.compile(r"([^\\/]+?\.exe)(?:\s|$)", re.IGNORECASE)

# Logging is Decky's: its loader writes what reaches the root logger, this among it,
# to a file of each load in DECKY_PLUGIN_LOG_DIR. Set up here, it would do nothing.
log = logging.getLogger("hangul-ime-bridge")


def runtime_dir():
    return f"/run/user/{os.getuid()}"


def input_state_path(display, input_type):
    """The file telling a daemon whether the focused game uses one kind of input."""
    return state_path(runtime_dir(), display, input_type)


def clamp_backspace_hold(value):
    try:
        return max(MIN_BACKSPACE_HOLD_MS, min(MAX_BACKSPACE_HOLD_MS, int(value)))
    except (TypeError, ValueError):
        return DEFAULT_BACKSPACE_HOLD_MS


def clamp_wake_wait(value):
    try:
        return max(MIN_WAKE_WAIT_MS, min(MAX_WAKE_WAIT_MS, int(value)))
    except (TypeError, ValueError):
        return DEFAULT_WAKE_WAIT_MS


def new_game():
    return (
        {key: False for key in GAME_OPTIONS} | {VIRTUAL: True, PHYSICAL: True, PASTE_BATCH: True}
        | GAME_SETTINGS | {WAKE_WAIT_MS: DEFAULT_WAKE_WAIT_MS}
    )


def clamp_paste_gap(value):
    try:
        return max(MIN_PASTE_GAP_MS, min(MAX_PASTE_GAP_MS, int(value)))
    except (TypeError, ValueError):
        return DEFAULT_PASTE_GAP_MS


def steam_in_desktop_mode():
    """Whether Steam runs on the desktop rather than in game mode, where gamescope
    starts it. Unknown counts as game mode."""
    pid = bridge.steam_pid or scan_steam()[0]
    return steam_info(pid)[1]


def clamp_keyboard_opacity(value):
    try:
        return max(MIN_KEYBOARD_OPACITY, min(MAX_KEYBOARD_OPACITY, int(value)))
    except (TypeError, ValueError):
        return DEFAULT_KEYBOARD_OPACITY


def host_env(display=None, steam_display=None):
    """Build a clean environment, leaving out the loader's bundled libraries."""
    env = {
        "HOME": USER_HOME,
        "PATH": "/usr/bin:/bin",
        "LANG": "ko_KR.UTF-8",
        "LC_ALL": "ko_KR.UTF-8",
        "XDG_RUNTIME_DIR": runtime_dir(),
    }
    if display:
        env["DISPLAY"] = display
    if steam_display:
        env["HANGUL_BRIDGE_STEAM_DISPLAY"] = steam_display
    return env


def run_host(args, display=None):
    """Run a short host command and return its stdout, or None on failure."""
    try:
        result = subprocess.run(
            args,
            env=host_env(display),
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError) as error:
        log.warning("%s failed: %s", args[0], error)
        return None
    return result.stdout if result.returncode == 0 else None


X11_SOCKET_DIR = "/tmp/.X11-unix"


def list_displays():
    try:
        names = os.listdir(X11_SOCKET_DIR)
    except OSError:
        return []
    return sorted(f":{name[1:]}" for name in names if name.startswith("X"))


def display_served(display, directory=None):
    """Whether an X server answers on a display. Leaving game mode, gamescope's second
    display can leave its socket file behind with nothing behind it, and an input
    server started there would stop at once, over and over."""
    path = os.path.join(directory or X11_SOCKET_DIR, f"X{display.lstrip(':')}")
    for address in (path, "\0" + path):  # the file, and the same name unnamed
        probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        probe.settimeout(DISPLAY_PROBE_SECONDS)
        try:
            probe.connect(address)
            return True
        except OSError:
            pass
        finally:
            probe.close()
    return False


# /proc/<pid>/comm holds a program's name cut at 15 characters.
STEAM_COMM = b"steam"
STREAMING_CLIENT_COMM = b"streaming_clien"


def scan_steam():
    """One look through /proc, by names alone, for Steam and Remote Play's client:
    Steam's pid (the lowest, as pgrep gives it) and the stream as remote_play
    tells it, either of them None."""
    steam_pid, remote = None, None
    for pid in sorted(int(name) for name in os.listdir("/proc") if name.isdigit()):
        try:
            with open(f"/proc/{pid}/comm", "rb") as comm:
                name = comm.read().strip()
        except OSError:
            continue
        if name == STEAM_COMM and steam_pid is None:
            steam_pid = pid
        elif name == STREAMING_CLIENT_COMM and remote is None:
            remote = streaming_client(pid)
    return steam_pid, remote


steam_info_cache = {}  # Steam's pid -> (its display, whether on the desktop)
LOOK = object()  # an argument not given: look for it


def steam_info(pid):
    """The display Steam's UI runs on, and whether Steam runs on the desktop, for
    its pid: read once, as they last as long as the process."""
    if not pid:
        return None, False
    if pid not in steam_info_cache:
        display, desktop = None, False
        try:
            with open(f"/proc/{pid}/environ", "rb") as environ:
                entries = environ.read().split(b"\0")
        except OSError:
            return None, False
        for entry in entries:
            if entry.startswith(b"DISPLAY="):
                display = entry[len(b"DISPLAY="):].decode()
            elif entry.startswith(b"XDG_CURRENT_DESKTOP="):
                desktop = entry.split(b"=", 1)[1] != b"gamescope"
        steam_info_cache.clear()  # one Steam at a time
        steam_info_cache[pid] = (display, desktop)
    return steam_info_cache[pid]


def read_focus(display):
    """Return gamescope's focused (app id, window id), either of them may be None."""
    output = run_host(
        ["xprop", "-root", "GAMESCOPE_FOCUSED_APP", "GAMESCOPE_FOCUSED_WINDOW"],
        display=display,
    )
    values = {}
    for line in (output or "").splitlines():
        name, _, value = line.partition("=")
        value = value.strip()
        if value.isdigit() and value != "0":
            values[name.split("(")[0].strip()] = value
    return values.get("GAMESCOPE_FOCUSED_APP"), values.get("GAMESCOPE_FOCUSED_WINDOW")


def is_running(process):
    return process is not None and process.poll() is None


def stop(process):
    if not is_running(process):
        return
    process.terminate()
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def daemon_error_path(display):
    """Where an input server's errors go: memory only, readable by this user."""
    return state_path(runtime_dir(), display, "daemon-error")


def start(args, display, steam_display):
    log.info("starting %s on %s", args[-1], display)
    descriptor = os.open(daemon_error_path(display), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w") as errors:
        return subprocess.Popen(
            args,
            env=host_env(display, steam_display),
            stdout=subprocess.DEVNULL,
            stderr=errors,
        )


def daemon_exit_reason(display):
    """The kind of error an input server stopped with, from the last line of its
    errors: only the exception's name, never its message, which could hold text."""
    try:
        with open(daemon_error_path(display), encoding="utf-8", errors="replace") as errors:
            lines = [line.strip() for line in errors if line.strip()]
    except OSError:
        return "no error output"
    if not lines:
        return "no error output"
    name = lines[-1].split(":", 1)[0]
    return name if name.replace(".", "").replace("_", "").isalnum() else "unknown error"


def stop_leftover_daemons():
    """Stop input servers an earlier load of the plugin left running."""
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as cmdline:
                args = cmdline.read().split(b"\0")
        except OSError:
            continue
        if len(args) > 1 and args[1] == DAEMON_SCRIPT.encode():
            log.info("stopping leftover daemon %s", pid)
            try:
                os.kill(int(pid), signal.SIGTERM)
            except OSError:
                pass


def clean_game(game):
    """A saved game as it is used now: both keyboards on, whatever an older version
    saved, as they are no longer turned off one by one."""
    return {
        **{key: bool(game.get(key)) for key in GAME_OPTIONS},
        VIRTUAL: True,
        PHYSICAL: True,
        PASTE_BATCH: bool(game.get(PASTE_BATCH, True)),
        PASTE_WORD: bool(game.get(PASTE_WORD)) and not game.get(PASTE_BATCH, True),
        **{key: bool(game.get(key, default)) for key, default in GAME_SETTINGS.items()},
        WAKE_WAIT_MS: clamp_wake_wait(game.get(WAKE_WAIT_MS, DEFAULT_WAKE_WAIT_MS)),
    }


def clean_games(games):
    return {app: clean_game(game) for app, game in games.items()}


class Bridge:
    def __init__(self):
        # Launch options belong to a Steam account, so which games are registered does
        # too. A game's options are the same for all: one dict, in each account's games.
        self.accounts = {}  # Steam ID -> games
        self.account = None
        self.games = {}  # the current account's: app id -> {option: value}
        self.legacy_games = {}  # saved before games were kept per account
        self.batch_row_missing = False  # the Steam keyboard's input row was not found
        # The focused game runs without the launch option, so it never reaches the
        # input server: the bridge leaves it alone, keys and Steam keyboard as they are.
        self.unlinked = False
        self.link_checked = (None, 0.0, False)  # (app id, when, unlinked)
        # When the launch option was last added to or taken out of each game, in
        # seconds since boot as /proc gives process start times. A game started
        # before that has to be started again; one started after it and still
        # without the option lost it.
        self.option_changed_at = {}
        self.server_started_at = {}  # display -> when its input server started, the same way
        # Remote Play: the app streamed, its display, and the host PC's Hangul mode as
        # last switched from here. The host's IME cannot be read, so this is a guess.
        self.remote_app = None
        self.remote_display = None
        self.remote_hangul = False
        self.own_toggle_at = -OWN_TOGGLE_SECONDS  # when the plugin last sent Right Alt
        self.key_watch = None  # (thread, stop event)
        self.steam_pid = None  # as the last sync found it
        # The focus as gamescope last set it, kept by a watch of Steam's display, and
        # what wakes the sync loop.
        self.focus = (None, None)
        self.focus_watch = None  # (display, thread, stop event)
        self.focus_watch_failed = None  # the display it last could not watch
        self.daemon_watch = None  # (thread, stop event, ended event): the input servers' files
        self.daemon_watch_tried_at = None  # when it was last started, or tried to be
        self.daemon_watch_failed = False  # its last start failed, and said so in the log
        self.notice_until = 0.0  # looking every second until then, after a notice
        self.busy_at = time.monotonic()  # when a registered game last had focus
        self.loop = None
        self.wake_event = None
        self.resumed_at = None  # when the pause was last turned off, the same way
        self.keep_keyboard_on_enter = True
        self.keyboard_opacity = DEFAULT_KEYBOARD_OPACITY
        self.opacity_off_on_desktop = False
        self.backspace_hold_ms = DEFAULT_BACKSPACE_HOLD_MS
        self.paste_gap_ms = DEFAULT_PASTE_GAP_MS
        self.toggle_keys = list(TOGGLE_KEY_NAMES)
        self.paused = False
        self.game_window = None
        self.active_game = None
        self.in_game = False
        # The game using physical keys in focus, as last seen, and the one that lost
        # focus in Hangul mode, to have it again as it comes back.
        self.physical_game = None
        self.hangul_game = None
        self.input_state = {}  # (display, input type) -> bool
        self.xim_servers = {}
        # An input server that keeps stopping is started again less and less often.
        self.daemon_started = {}  # display -> when
        self.daemon_failures = {}  # display -> quick stops in a row
        self.daemon_retry_at = {}  # display -> not before then

    def load(self):
        try:
            with open(SETTINGS_FILE, encoding="utf-8") as settings:
                saved = json.load(settings)
        except (OSError, ValueError):
            saved = {}
        self.accounts = {
            account: clean_games(games) for account, games in saved.get("accounts", {}).items()
        }
        self.legacy_games = clean_games(saved.get("legacy_games", saved.get("games", {})))
        self.keep_keyboard_on_enter = bool(saved.get("keep_keyboard_on_enter", True))
        self.keyboard_opacity = clamp_keyboard_opacity(
            saved.get("keyboard_opacity", DEFAULT_KEYBOARD_OPACITY)
        )
        self.opacity_off_on_desktop = bool(saved.get("opacity_off_on_desktop", False))
        self.backspace_hold_ms = clamp_backspace_hold(
            saved.get("backspace_hold_ms", DEFAULT_BACKSPACE_HOLD_MS)
        )
        self.paste_gap_ms = clamp_paste_gap(saved.get("paste_gap_ms", DEFAULT_PASTE_GAP_MS))
        saved_keys = saved.get("toggle_keys", TOGGLE_KEY_NAMES)
        self.toggle_keys = [name for name in TOGGLE_KEY_NAMES if name in saved_keys]
        self.paused = bool(saved.get("paused", False))

    def save(self):
        """Write the settings in one step, so a crash cannot leave half a file."""
        os.makedirs(SETTINGS_DIR, exist_ok=True)
        temporary = f"{SETTINGS_FILE}.tmp"
        with open(temporary, "w", encoding="utf-8") as settings:
            json.dump(
                {
                    "accounts": self.accounts,
                    "legacy_games": self.legacy_games,
                    "keep_keyboard_on_enter": self.keep_keyboard_on_enter,
                    "keyboard_opacity": self.keyboard_opacity,
                    "opacity_off_on_desktop": self.opacity_off_on_desktop,
                    "backspace_hold_ms": self.backspace_hold_ms,
                    "paste_gap_ms": self.paste_gap_ms,
                    "toggle_keys": self.toggle_keys,
                    "paused": self.paused,
                },
                settings,
            )
        os.replace(temporary, SETTINGS_FILE)

    def use_account(self, account):
        """Switch to a Steam account's games. Until one is known no game is active."""
        if account == self.account:
            return
        self.account = account
        self.games = self.accounts.setdefault(account, {})
        self.share_options()
        self.game_window = None
        self.active_game = None
        self.in_game = False

    def share_options(self):
        """Give a game the same options in every account. Saved apart, as they were
        before 1.6.0, they can differ: the current account's are kept, else the
        first's, and the file as it was is left beside the settings, once."""
        shared = {}
        for games in (self.games, *self.accounts.values()):
            for app, game in games.items():
                shared.setdefault(app, game)
        if any(game != shared[app] for games in self.accounts.values() for app, game in games.items()):
            try:
                if not os.path.exists(UNSHARED_SETTINGS_FILE):
                    shutil.copyfile(SETTINGS_FILE, UNSHARED_SETTINGS_FILE)
            except OSError as error:
                log.warning("could not keep a copy of the settings: %s", error)
        for games in self.accounts.values():
            for app in games:
                games[app] = shared[app]

    def shared_game(self, app):
        """A game's options where any account has it registered, else None."""
        return next((games[app] for games in self.accounts.values() if app in games), None)

    def unclaimed_games(self):
        return sorted(app for app in self.legacy_games if app not in self.games)

    def claim_games(self, apps):
        """Give the current account its games from before they were kept per account."""
        for app in apps:
            if app in self.legacy_games and app not in self.games:
                self.games[app] = self.shared_game(app) or dict(self.legacy_games[app])

    def sync(self):
        """Match the running processes to the current focus and settings."""
        if self.paused:
            # Nothing runs while paused, nor is anything looked at.
            self.follow_remote_play(None)
            self.stop_everything()
            self.stop_focus_watch()
            return
        self.steam_pid, remote = scan_steam()
        self.follow_remote_play(remote)
        if not self.games:
            self.stop_everything()
            self.stop_focus_watch()  # no game to follow; started again when one is
            return

        ui_display = steam_info(self.steam_pid)[0]
        if not ui_display:
            return

        game_displays = [d for d in list_displays() if d != ui_display]
        for display, process in list(self.xim_servers.items()):
            if display not in game_displays:
                stop(process)
                del self.xim_servers[display]
        now = time.monotonic()
        for display in game_displays:
            process = self.xim_servers.get(display)
            if is_running(process):
                continue
            if not display_served(display):
                continue
            if process is not None and display not in self.daemon_retry_at:
                self.daemon_stopped(display, process, now)
            if now < self.daemon_retry_at.get(display, 0.0):
                continue
            self.daemon_retry_at.pop(display, None)
            self.daemon_started[display] = now
            self.server_started_at[display] = seconds_since_boot()
            self.xim_servers[display] = start(
                ["/usr/bin/python3", DAEMON_SCRIPT, display], display, ui_display
            )

        focused, window = self.current_focus(ui_display)
        if focused in self.games:
            self.game_window = window
            self.active_game = focused
        # Opening the Steam keyboard changes the focused app to Steam's, while the
        # focused window stays the game's. Typing has to keep working then, since
        # that is exactly when the player is typing.
        self.in_game = focused in self.games or (
            window is not None and window == self.game_window
        )
        if self.remote_app is not None:
            self.in_game = False  # the app runs on the host PC, not here
        if self.in_game:
            self.busy_at = time.monotonic()
        self.unlinked = self.in_game and self.game_unlinked(self.active_game)
        game = self.games.get(self.active_game, {}) if self.in_game and not self.unlinked else {}
        hangul_again = self.follow_physical_focus(self.active_game if game.get(PHYSICAL) else None)
        for display in game_displays:
            for input_type in GAME_OPTIONS:
                self.set_input_state(display, input_type, bool(game.get(input_type)))
            self.set_input_state(display, BATCH_ROW_MISSING, self.batch_row_missing)
            self.set_input_state(display, BACKSPACE_HOLD_MS, self.backspace_hold_ms)
            self.set_input_state(display, PASTE_GAP_MS, self.paste_gap_ms)
            self.set_input_state(display, WAKE_WAIT_MS, game.get(WAKE_WAIT_MS, DEFAULT_WAKE_WAIT_MS))
            self.set_input_state(display, TOGGLE_KEYS, ",".join(self.toggle_keys))
        if hangul_again:
            # Read after the game's options, which the daemon reads first.
            request_hangul_mode(True)

    def follow_physical_focus(self, app):
        """Keep Hangul mode for a game using physical keys that loses focus, as to the
        Steam menu: the daemon turns it off then, and the composition with it, and
        the game has it again as it comes back. Read before the daemon is told, and
        forgotten once another such game has focus. Returns whether to ask for it."""
        before, self.physical_game = self.physical_game, app
        if app == before:
            return False
        if app is None:
            # In Remote Play the mode is the host's, not the game's here.
            self.hangul_game = before if self.remote_app is None and hangul_mode_on() else None
            return False
        again = app == self.hangul_game
        self.hangul_game = None
        return again

    def daemon_stopped(self, display, process, now):
        """Note an input server that stopped by itself, and when to start it again."""
        quick = now - self.daemon_started.get(display, now) < DAEMON_QUICK_STOP_SECONDS
        failures = self.daemon_failures.get(display, 0) + 1 if quick else 0
        self.daemon_failures[display] = failures
        delay = min(DAEMON_RETRY_MAX_SECONDS, 2 ** failures) if failures else 0
        self.daemon_retry_at[display] = now + delay
        log.warning(
            "input server on %s stopped (exit %s, %s), starting again in %ss",
            display, process.poll(), daemon_exit_reason(display), delay,
        )

    def game_unlinked(self, app_id):
        """Whether the game runs, and none of its programs has the launch option, or
        it lost the input server, which stopped since it started. With no program
        found, as for a moment while it starts, it counts as linked. Left alone
        until it starts again, the game takes the Steam keyboard's own Hangul, as
        it does with no plugin."""
        checked_app, when, unlinked = self.link_checked
        now = time.monotonic()
        if checked_app == app_id and now - when < LINK_CHECK_SECONDS:
            return unlinked
        programs = [process for process in list_game_processes() if process["app_id"] == app_id]
        unlinked = bool(programs) and not any(process["has_xim_option"] for process in programs)
        unlinked = unlinked or games_to_restart(programs).get(app_id) in ("server", "resumed")
        self.link_checked = (app_id, now, unlinked)
        return unlinked

    def set_input_state(self, display, input_type, active):
        """Tell a daemon whether the focused game uses one kind of input, or a value
        it needs."""
        if self.input_state.get((display, input_type)) == active:
            return
        # Renamed into place, so the daemon, which reads it as soon as it changes,
        # never reads it half written.
        name = input_state_path(display, input_type)
        with open(f"{name}.tmp", "w", encoding="utf-8") as state:
            state.write(active if isinstance(active, str) else str(int(active)))
        os.replace(f"{name}.tmp", name)
        self.input_state[(display, input_type)] = active

    def follow_remote_play(self, found=LOOK):
        """Start or stop watching the keys of a Remote Play stream, found as
        remote_play tells it, or looked for here. A new stream starts in English, as
        the host's apps mostly do."""
        if found is LOOK:
            found = remote_play()
        if self.paused:
            found = None
        app, display = found if found else (None, None)
        if (app, display) == (self.remote_app, self.remote_display):
            return
        self.stop_key_watch()
        self.remote_app, self.remote_display = app, display
        self.remote_hangul = False
        if display:
            self.start_key_watch(display)

    def start_key_watch(self, display):
        try:
            watch = RawKeyWatch(display)
        except OSError as error:
            log.warning("cannot watch the keys on %s: %s", display, error)
            return

        def keys():
            for keycode in watch.presses():
                self.host_key_pressed(keycode)

        self.key_watch = run_watch("key-watch", watch, keys, on_end=self.wake)

    def wake(self):
        """Have the sync loop look now, from any thread."""
        if self.loop and self.wake_event:
            self.loop.call_soon_threadsafe(self.wake_event.set)

    def next_sync_delay(self, now):
        """Seconds until the sync loop looks again unwoken, or None to wait for a
        wake: paused, only turning the pause off (a setting) matters."""
        if self.paused:
            return None
        if now < self.notice_until:
            return POLL_SECONDS
        # With no game registered, only a stream or a setting matters, and both wake
        # the loop: Steam tells of a stream as it starts and ends (measured). While
        # one runs, an idle look all the same, for an end it did not tell of.
        if not self.games:
            return IDLE_POLL_SECONDS if self.remote_app is not None else None
        if self.in_game or not self.focus_watched():
            delay = POLL_SECONDS
        elif self.remote_app is None and not self.daemon_retry_at and now - self.busy_at >= IDLE_STOP_SECONDS:
            return None
        else:
            delay = IDLE_POLL_SECONDS
        for retry_at in self.daemon_retry_at.values():
            delay = min(delay, max(0.0, retry_at - now))
        return delay

    def focus_watched(self):
        return bool(self.focus_watch) and self.focus_watch[1].is_alive() and not display_lost(self.focus_watch[1])

    def current_focus(self, ui_display):
        """gamescope's focused (app id, window id): as the watch last saw them, or
        read now with xprop where no watch runs, starting one for next time."""
        if self.focus_watched() and self.focus_watch[0] == ui_display:
            return self.focus
        self.start_focus_watch(ui_display)
        return read_focus(ui_display)

    def start_focus_watch(self, display):
        self.stop_focus_watch()
        try:
            watch = RootPropertyWatch(display, FOCUS_PROPERTIES)
        except OSError as error:
            if self.focus_watch_failed != display:  # said once, then looked for quietly
                log.warning("cannot watch the focus on %s: %s", display, error)
            self.focus_watch_failed = display
            return
        self.focus_watch_failed = None

        def note():
            app, window = (watch.values().get(name) for name in FOCUS_PROPERTIES)
            focus = (str(app) if app else None, str(window) if window else None)
            if focus != self.focus:
                self.focus = focus
                self.wake()

        def changes():
            if watch.changed():
                note()

        self.focus_watch = (display, *run_watch("focus-watch", watch, changes, first=note, on_end=self.wake))

    def stop_focus_watch(self):
        if self.focus_watch:
            self.focus_watch[2].set()
            self.focus_watch = None

    def stop_key_watch(self):
        if self.key_watch:
            self.key_watch[1].set()
            self.key_watch = None

    def start_daemon_watch(self):
        """Watch what the input servers write for the Steam keyboard, every display's,
        and tell the frontend as it changes. The sync loop calls this at each look: a
        watch that could not start, or ended, is started again, at most once in
        DAEMON_WATCH_RETRY_SECONDS. Until it runs, the keyboard mode says events are
        not to be counted on (events_sent), and the frontend asks on its timers."""
        if self.daemon_watching():
            return
        now = time.monotonic()
        if self.daemon_watch_tried_at is not None and now - self.daemon_watch_tried_at < DAEMON_WATCH_RETRY_SECONDS:
            return
        self.daemon_watch_tried_at = now
        self.stop_daemon_watch()  # one that ended
        try:
            watch = StateWatch(runtime_dir(), None, DAEMON_FILES)
        except OSError as error:
            if not self.daemon_watch_failed:  # not again at each retry
                log.warning("cannot watch the input servers' files: %s", error)
            self.daemon_watch_failed = True
            return
        self.daemon_watch_failed = False
        # Its thread is still alive as on_end runs: ended says it is done all the
        # same, and the loop it wakes tells the frontend so.
        ended = threading.Event()

        def on_end():
            ended.set()
            self.wake()

        def changes():
            changed = watch.read_changes()
            if MODE in changed:
                publish_keyboard_mode()
            if BATCH_TEXT in changed:
                publish_batch_text()

        self.daemon_watch = (*run_watch("daemon-watch", watch, changes, on_end=on_end), ended)

    def daemon_watching(self):
        if not self.daemon_watch:
            return False
        thread, _stop, ended = self.daemon_watch
        return thread.is_alive() and not ended.is_set()

    def stop_daemon_watch(self):
        if self.daemon_watch:
            self.daemon_watch[1].set()
            self.daemon_watch = None

    def host_key_pressed(self, keycode):
        """A key that switches the host between Hangul and English, pressed on a
        physical keyboard: the Steam keyboard's layout follows. Right Alt the plugin
        sent itself comes back here too, and is not a second switch."""
        if keycode not in HOST_TOGGLE_KEYCODES:
            return
        if time.monotonic() - self.own_toggle_at < OWN_TOGGLE_SECONDS:
            return
        self.remote_hangul = not self.remote_hangul
        publish_keyboard_mode()

    def stop_everything(self):
        self.game_window = None
        self.active_game = None
        self.in_game = False
        self.physical_game = self.hangul_game = None
        self.input_state = {}
        for process in self.xim_servers.values():
            stop(process)
        self.xim_servers = {}


bridge = Bridge()
sync_task = None


def run_watch(name, watch, step, first=None, on_end=None):
    """Run a watch of a display on a thread of its own: first once, then step
    whenever its connection has something, until the stop event returned with the
    thread is set. The thread is parked, not the process ended, if the display goes.
    on_end is called as it ends by itself, or is parked: the sync loop may be waiting
    on it."""
    stop = threading.Event()

    def run():
        try:
            if first:
                first()
            while not stop.is_set():
                select.select([watch.fileno()], [], [], WATCH_POLL_SECONDS)
                step()
        except Exception:
            log.exception("%s failed", name)
        finally:
            watch.close()
            if on_end and not stop.is_set():
                on_end()

    thread = park_on_lost_display(threading.Thread(target=run, name=name, daemon=True), on_end)
    thread.start()
    return thread, stop


async def sync_loop():
    bridge.loop = asyncio.get_running_loop()
    bridge.wake_event = asyncio.Event()
    while True:
        bridge.wake_event.clear()  # a wake while syncing calls for another look
        try:
            await asyncio.to_thread(bridge.start_daemon_watch)  # if not running
            await asyncio.to_thread(bridge.sync)
            # The focus, the game's settings, a stream or the pause may have changed it.
            await asyncio.to_thread(publish_keyboard_mode)
        except Exception:
            log.exception("sync failed")
        try:
            await asyncio.wait_for(bridge.wake_event.wait(), bridge.next_sync_delay(time.monotonic()))
        except asyncio.TimeoutError:
            pass


def is_wine_binary(path):
    """Tell whether a process's binary is Wine itself, which runs every game."""
    binary = os.path.basename(path)
    return binary.startswith("wine") and binary != "wineserver"


def game_process_name(command):
    """Return the program name from a Wine process's command line, or None.

    A game need not be an .exe: it can run as a file with another ending. Wine
    can rewrite the first argument to hold the whole command line, so it may also
    include arguments. Wine's own processes and Proton's helpers are left out.
    """
    if not command or OWN_PROCESS.search(command):
        return None
    match = EXE_NAME.search(command)
    if match:
        return match.group(1)
    return re.split(r"[\\/]", command)[-1].split(" ")[0] or None


def list_game_processes():
    """Return the running game programs, and whether each can reach the IME."""
    processes = []
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            if not is_wine_binary(os.readlink(f"/proc/{pid}/exe")):
                continue
            with open(f"/proc/{pid}/cmdline", "rb") as cmdline:
                command = cmdline.read().split(b"\0")[0].decode(errors="replace")
            name = game_process_name(command)
            if not name:
                continue
            with open(f"/proc/{pid}/environ", "rb") as environ:
                entries = environ.read().split(b"\0")
        except OSError:
            continue
        variables = dict(entry.split(b"=", 1) for entry in entries if b"=" in entry)
        processes.append(
            {
                "pid": int(pid),
                "name": name,
                "app_id": variables.get(b"SteamAppId", b"").decode(errors="replace"),
                "has_xim_option": variables.get(b"XMODIFIERS") == XIM_MODIFIER,
                "started": process_start(pid),
            }
        )
    return sorted(processes, key=lambda process: process["pid"])


def process_start(pid):
    """When a process started, in seconds since boot, or None if unknown."""
    try:
        with open(f"/proc/{pid}/stat", "rb") as stat:
            fields = stat.read().rsplit(b")", 1)[1].split()
        return int(fields[19]) / os.sysconf("SC_CLK_TCK")
    except (OSError, IndexError, ValueError):
        return None


def seconds_since_boot():
    return time.clock_gettime(time.CLOCK_BOOTTIME)


def games_to_restart(processes):
    """The running games that have to be started again, each with why:
    "added" or "removed", the launch option changed while it ran, and it still
    runs as before; "server", it runs with the option but started before the input
    server now running, which it lost when that one stopped (a plugin update, say)
    and never connects to again; "resumed", the same after the pause was turned
    off. Pasting needs no connection: the keys still come, and the text goes by
    the clipboard."""
    first, settled, linked = {}, set(), {}
    for process in processes:
        app = process["app_id"]
        started = process.get("started")
        pasting = bridge.games.get(app, {}).get(PASTE)
        if process["has_xim_option"] and app in bridge.games and not pasting and started is not None:
            linked[app] = min(linked.get(app, started), started)
        if app not in bridge.option_changed_at:
            continue
        if process["has_xim_option"] == (app in bridge.games):
            settled.add(app)
            continue
        if started is not None:
            first[app] = min(first.get(app, started), started)
    restart = {
        app: "added" if app in bridge.games else "removed"
        for app, started in first.items()
        if app not in settled and started < bridge.option_changed_at[app]
    }
    servers = [bridge.server_started_at[d] for d in bridge.xim_servers if d in bridge.server_started_at]
    if servers:
        # "resumed" when the servers started because the pause was just turned off,
        # not for one started again later for some other reason.
        newest = max(servers)
        resumed = bridge.resumed_at is not None and 0 <= newest - bridge.resumed_at < RESUME_START_SECONDS
        why = "resumed" if resumed else "server"
        for app, started in linked.items():
            if started < newest:
                restart.setdefault(app, why)
    return dict(sorted(restart.items()))


def streaming_client(pid):
    """The app a Remote Play client streams and the display it shows on, or None."""
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as cmdline:
            arguments = cmdline.read().split(b"\0")
        if os.path.basename(arguments[0]) != b"streaming_client":
            return None
        with open(f"/proc/{pid}/environ", "rb") as environ:
            entries = environ.read().split(b"\0")
    except OSError:
        return None
    variables = dict(entry.split(b"=", 1) for entry in entries if b"=" in entry)
    app = arguments[arguments.index(b"--appid") + 1] if b"--appid" in arguments[:-1] else b""
    return app.decode(errors="replace"), variables.get(b"DISPLAY", b":0").decode(errors="replace")


def remote_play():
    """The app streamed by Remote Play and the display its client shows on, or None.
    The streaming client runs here; the game runs on the host PC."""
    return scan_steam()[1]


def hangul_mode_on():
    """Tell whether any display's daemon is in Hangul mode for physical keyboards,
    or in Remote Play, whether the host PC was last switched to Hangul."""
    if bridge.remote_app is not None:
        return bridge.remote_hangul
    for display in bridge.xim_servers:
        name = input_state_path(display, MODE)
        try:
            with open(name, encoding="utf-8") as mode:
                if mode.read().strip() == "1":
                    return True
        except OSError:
            pass
    return False


def request_hangul_mode(enabled):
    """Ask each display's daemon to change mode, in one step as it reads this live."""
    for display in bridge.xim_servers:
        name = input_state_path(display, MODE_REQUEST)
        with open(f"{name}.tmp", "w", encoding="utf-8") as request:
            request.write("1" if enabled else "0")
        os.replace(f"{name}.tmp", name)


def mode_request_taken():
    """Whether a daemon takes a mode request now: only one with a game using
    physical keys in focus does."""
    return any(bridge.input_state.get((display, PHYSICAL)) for display in bridge.xim_servers)


async def switch_hangul_mode(wanted):
    """Ask for Hangul mode on or off, and return once the daemons have it, or have
    had time to take it; at once where none would. On, it is on once one daemon has
    it; off, once none has it on, as a daemon whose game has lost focus turns it
    off by itself."""
    request_hangul_mode(wanted)
    if not mode_request_taken():
        return
    waited = 0.0
    while await asyncio.to_thread(hangul_mode_on) != wanted and waited < MODE_SETTLE_SECONDS:
        await asyncio.sleep(MODE_POLL_SECONDS)
        waited += MODE_POLL_SECONDS


def batch_text():
    """The text held for sending, for the Steam keyboard's input row."""
    for display in bridge.xim_servers:
        try:
            with open(input_state_path(display, BATCH_TEXT), encoding="utf-8") as held:
                return held.read()
        except OSError:
            pass
    return ""


def steam_keyboard_path():
    """How the Steam keyboard's Hangul last came in, if it has yet."""
    for display in bridge.xim_servers:
        try:
            with open(input_state_path(display, STEAM_PATH), encoding="utf-8") as noted:
                return noted.read().strip()
        except OSError:
            pass
    return ""


def keyboard_mode():
    """Whether the game in focus uses the bridge, which then composes Hangul from the
    letters the Steam keyboard types, and whether Hangul mode is on."""
    if bridge.remote_app is not None:
        # The host PC composes: the Korean layout types letters, and the globe key
        # sends Right Alt. Whatever game is streamed, registered or not.
        return {"active": True, "hangul": bridge.remote_hangul, "english_on_close": False, "batch": False, "remote": True,
                "events": events_sent()}
    linked = bridge.in_game and not bridge.unlinked and not bridge.paused
    game = bridge.games.get(bridge.active_game, {}) if linked else {}
    return {
        "active": bool(game.get(PHYSICAL)),
        "hangul": hangul_mode_on(),
        "english_on_close": bool(game.get(ENGLISH_ON_CLOSE)),
        # The input row shows text held, or the syllable being composed.
        "batch": bool(game.get(PASTE) and (game.get(PASTE_BATCH) or game.get(PASTE_WORD) or game.get(PASTE_PREVIEW))),
        "events": events_sent(),
    }


def events_sent():
    """Whether the frontend is told of each change of the keyboard mode and the input
    row's text: only with Decky's emit, on a running loop, and the input servers'
    files watched. The frontend reads it with the mode, and where it is false asks
    on its timers as often as with no events at all. A watch that ends makes it
    false, and wakes the sync loop, which then sends the mode with it."""
    loop = bridge.loop
    return (getattr(decky, "emit", None) is not None and loop is not None and not loop.is_closed()
            and bridge.daemon_watching())


class FrontendEvents:
    """Sends the frontend an event as what it tells of changes, and not again while
    it stays the same. From any thread: Decky's emit runs on the event loop, so the
    event is handed to it, and not waited for."""

    def __init__(self):
        self.lock = threading.Lock()
        self.sent = {}  # event -> what it was last sent for

    def send(self, event, value, *args):
        emit = getattr(decky, "emit", None)
        loop = bridge.loop
        if emit is None or loop is None or loop.is_closed():
            return
        with self.lock:
            if event in self.sent and self.sent[event] == value:
                return
            self.sent[event] = value
        future = asyncio.run_coroutine_threadsafe(emit(event, *args), loop)
        future.add_done_callback(lambda done: self._done(event, value, done))

    def _done(self, event, value, done):
        if done.cancelled() or done.exception() is not None:
            with self.lock:  # not sent: the next change sends it, even as the same
                if event in self.sent and self.sent[event] == value:
                    del self.sent[event]


events = FrontendEvents()


_last_seq = 0
# Held while a value is read and numbered, and its event handed to the loop: read
# from several threads (answers, the sync loop, the daemons' watch, the key watch),
# a value read later always has the greater number, and its event goes later. Not
# FrontendEvents' lock, which send takes again inside, and the event loop takes as
# an emit is done: reading files under it would hold the loop. Taken before that
# one, never while it is held.
seq_lock = threading.Lock()


def next_seq():
    """A number that only grows, also across a restart of the backend: microseconds
    of the monotonic clock, or one more than the last. Called with seq_lock held."""
    global _last_seq
    _last_seq = max(_last_seq + 1, time.monotonic_ns() // 1000)
    return _last_seq


def numbered_keyboard_mode():
    """The keyboard mode with its number, as answered and sent. It reads the daemons'
    files: from a thread, not the event loop."""
    with seq_lock:
        return {**keyboard_mode(), "seq": next_seq()}


def numbered_batch_text():
    """The text held for the input row with its number, as answered."""
    with seq_lock:
        return {"seq": next_seq(), "text": batch_text()}


def publish_keyboard_mode():
    """Tell the frontend the keyboard mode, if it changed: compared without its
    number, which differs each time. From a thread, not the event loop."""
    with seq_lock:
        mode = keyboard_mode()
        events.send(KEYBOARD_MODE_EVENT, mode, {**mode, "seq": next_seq()})


def publish_batch_text():
    """Tell the frontend the text held for the input row changed, not what it is:
    only its number."""
    with seq_lock:
        text = batch_text()
        events.send(BATCH_TEXT_EVENT, text, next_seq())


def current_state():
    processes = list_game_processes()
    return {
        "games": bridge.games,
        "active": bridge.in_game and not bridge.unlinked,
        "unlinked_game": bridge.active_game if bridge.in_game and bridge.unlinked else None,
        "xim_running": any(is_running(p) for p in bridge.xim_servers.values()),
        "steam_keyboard_path": steam_keyboard_path(),
        "processes": processes,
        "restart_games": games_to_restart(processes),
        "remote_play": bridge.remote_app,
        "keep_keyboard_on_enter": bridge.keep_keyboard_on_enter,
        "keyboard_opacity": bridge.keyboard_opacity,
        "opacity_off_on_desktop": bridge.opacity_off_on_desktop,
        "desktop_mode": steam_in_desktop_mode(),
        "backspace_hold_ms": bridge.backspace_hold_ms,
        "paste_gap_ms": bridge.paste_gap_ms,
        "toggle_keys": bridge.toggle_keys,
        "paused": bridge.paused,
        "hangul_mode": hangul_mode_on(),
        # The panel's button can switch only what a daemon takes: in Remote Play
        # the host, otherwise a game using physical keys in focus.
        "mode_switchable": bridge.remote_app is not None or mode_request_taken(),
    }


def require_account():
    if bridge.account is None:
        raise ValueError("Steam account is not known yet")


# Decky's end of the socket in this process (3.3.1 and 4.0.0): as Decky stops the plugin
# it closes its side, and UnixSocket._listen_for_method_call then reads "" over and over
# without giving the event loop a turn. What stops the plugin waits forever, _unload does
# not finish (the daemons are left running), and Decky kills the process 5 s on
# (SteamDeckHomebrew/decky-loader#975). Waiting there instead lets it; a Decky that
# stops reading at the end is not changed by it.
DECKY_SOCKET_MODULE = "decky_loader.localplatform.localsocket"


def mend_decky_socket():
    """True if mended now; False where there is no such loop, or it is mended already."""
    socket_class = getattr(sys.modules.get(DECKY_SOCKET_MODULE), "UnixSocket", None)
    read = getattr(socket_class, "_read_single_line", None)
    if read is None or getattr(read, "mended", False):
        return False

    @functools.wraps(read)
    async def read_single_line(self, reader):
        line = await read(self, reader)
        if not line and reader.at_eof():
            await asyncio.get_running_loop().create_future()  # until the process ends
        return line

    read_single_line.mended = True
    socket_class._read_single_line = read_single_line
    return True


class Plugin:
    # Decky calls these on the class itself, so `self` is not an instance and
    # the state lives at module level.
    async def _main(self):
        global sync_task
        mend_decky_socket()  # first: anything may be under way as Decky stops the plugin
        await asyncio.to_thread(stop_leftover_daemons)
        bridge.load()
        sync_task = asyncio.create_task(sync_loop())
        log.info("loaded")

    async def _unload(self):
        if sync_task:
            sync_task.cancel()
        bridge.stop_daemon_watch()
        bridge.stop_key_watch()
        bridge.stop_focus_watch()
        await asyncio.to_thread(bridge.stop_everything)

    async def get_state(self):
        return await asyncio.to_thread(current_state)

    async def set_account(self, steam_id):
        """Follow the logged-in Steam account, and answer with the games from before
        they were kept per account that this account has not taken yet."""
        account = str(steam_id)
        if not account.isdigit():
            raise ValueError("unknown Steam account")
        bridge.use_account(account)
        bridge.save()
        return bridge.unclaimed_games()

    async def claim_games(self, app_ids):
        bridge.claim_games([str(app) for app in app_ids])
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def note_launch_option_added(self, app_id):
        """The panel put the launch option back for a game: running already, the
        game has to be started again to get it."""
        bridge.option_changed_at[str(app_id)] = seconds_since_boot()
        return await asyncio.to_thread(current_state)

    async def set_game_enabled(self, app_id, enabled):
        """Use the bridge in a game, for both the Steam keyboard and the physical
        one, or stop. Its options are those it has in another account, and are
        forgotten once no account has it registered."""
        require_account()
        app = str(app_id)
        if enabled:
            bridge.games.setdefault(app, bridge.shared_game(app) or new_game())
        else:
            bridge.games.pop(app, None)
        bridge.option_changed_at[app] = seconds_since_boot()
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def set_game_input(self, app_id, input_type, enabled):
        """Turn one of a registered game's options on or off (GAME_TOGGLES)."""
        if input_type not in GAME_TOGGLES:
            raise ValueError(f"unknown option {input_type}")
        require_account()
        game = bridge.games.get(str(app_id))
        if game is None:
            raise ValueError(f"game {app_id} is not registered")
        game[input_type] = bool(enabled)
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def set_send_method(self, app_id, method):
        """Choose how a registered game gets the composition. The ways exclude each
        other, so choosing one turns the others off."""
        if method not in SEND_METHODS:
            raise ValueError(f"unknown send method {method}")
        game = bridge.games.get(str(app_id))
        if game is None:
            raise ValueError(f"game {app_id} is not registered")
        for option in (DIRECT, PASTE):
            game[option] = option in SEND_METHODS[method]
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def set_paste_mode(self, app_id, mode):
        """Choose how a registered game's pasted text is held (PASTE_MODES)."""
        if mode not in PASTE_MODES:
            raise ValueError(f"unknown paste mode {mode}")
        require_account()
        game = bridge.games.get(str(app_id))
        if game is None:
            raise ValueError(f"game {app_id} is not registered")
        for option in (PASTE_BATCH, PASTE_WORD):
            game[option] = option in PASTE_MODES[mode]
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def set_toggle_key(self, name, enabled):
        if name not in TOGGLE_KEY_NAMES:
            raise ValueError(f"unknown toggle key {name}")
        chosen = set(bridge.toggle_keys) - {name} | ({name} if enabled else set())
        bridge.toggle_keys = [key for key in TOGGLE_KEY_NAMES if key in chosen]
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def set_wake_wait_ms(self, app_id, milliseconds):
        game = bridge.games.get(str(app_id))
        if game is None:
            raise ValueError(f"game {app_id} is not registered")
        game[WAKE_WAIT_MS] = clamp_wake_wait(milliseconds)
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def set_paste_gap_ms(self, milliseconds):
        bridge.paste_gap_ms = clamp_paste_gap(milliseconds)
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def remove_game(self, app_id):
        bridge.games.pop(str(app_id), None)
        bridge.option_changed_at[str(app_id)] = seconds_since_boot()
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def set_game_setting(self, app_id, name, enabled):
        """Change one of a registered game's settings in GAME_SETTINGS."""
        if name not in GAME_SETTINGS:
            raise ValueError(f"unknown setting {name}")
        game = bridge.games.get(str(app_id))
        if game is None:
            raise ValueError(f"game {app_id} is not registered")
        game[name] = bool(enabled)
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def set_keep_keyboard_on_enter(self, enabled):
        bridge.keep_keyboard_on_enter = bool(enabled)
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def set_paused(self, paused):
        """Pausing stops the input servers. A game connected to one keeps using
        what it set up with it once it is gone, and can crash, or hang as it quits
        waiting for an answer: no pausing while such a game runs."""
        if paused and not bridge.paused:
            running = await asyncio.to_thread(list_game_processes)
            if any(process["has_xim_option"] for process in running):
                raise ValueError("a game using the input server is running")
        if bridge.paused and not paused:
            bridge.resumed_at = seconds_since_boot()
        bridge.paused = bool(paused)
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def set_backspace_hold_ms(self, milliseconds):
        bridge.backspace_hold_ms = clamp_backspace_hold(milliseconds)
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def set_opacity_off_on_desktop(self, enabled):
        bridge.opacity_off_on_desktop = bool(enabled)
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def set_keyboard_opacity(self, percent):
        bridge.keyboard_opacity = clamp_keyboard_opacity(percent)
        bridge.save()
        return await asyncio.to_thread(current_state)

    async def notify_change(self):
        """Steam says a game or a Remote Play stream started or ended."""
        bridge.notice_until = time.monotonic() + NOTICE_FOLLOW_SECONDS

    async def note_host_toggle(self):
        """The Steam keyboard is about to send Right Alt to the host: the key watch
        will see it come back, and must not take it for a switch of its own."""
        bridge.own_toggle_at = time.monotonic()

    async def set_hangul_mode(self, enabled):
        """The panel's button: answered as soon as the daemon has the mode."""
        if bridge.remote_app is not None:
            bridge.remote_hangul = bool(enabled)  # the host is switched by the panel
            await asyncio.to_thread(publish_keyboard_mode)
            return await asyncio.to_thread(current_state)
        await switch_hangul_mode(bool(enabled))
        return await asyncio.to_thread(current_state)

    async def get_batch_text(self):
        """Asked for as the frontend is told the text changed, or on its timer where it
        is not told, and only while text may be held for the input row."""
        return await asyncio.to_thread(numbered_batch_text)

    async def set_batch_row_missing(self, missing):
        bridge.batch_row_missing = bool(missing)

    async def get_keyboard_mode(self):
        """What the Steam keyboard needs, often and cheaply."""
        return await asyncio.to_thread(numbered_keyboard_mode)

    async def set_keyboard_hangul(self, enabled):
        """Ask for Hangul mode on or off, and answer once the daemon has it, or has
        had time to take it, so the Steam keyboard sends letters only once they are
        composed."""
        wanted = bool(enabled)
        if bridge.remote_app is not None:
            bridge.remote_hangul = wanted
            await asyncio.to_thread(publish_keyboard_mode)
            return await asyncio.to_thread(numbered_keyboard_mode)
        await switch_hangul_mode(wanted)
        return await asyncio.to_thread(numbered_keyboard_mode)


# Calls that change what the input servers or the Steam keyboard are to do: the
# sync loop looks at once after each, rather than at its next idle look.
WAKING_METHODS = (
    "set_account", "claim_games", "note_launch_option_added", "set_game_enabled", "set_game_input",
    "set_send_method", "set_paste_mode", "set_toggle_key", "set_wake_wait_ms", "set_paste_gap_ms", "remove_game",
    "set_game_setting", "set_paused", "set_backspace_hold_ms", "set_batch_row_missing", "notify_change",
)


def _waking(method):
    async def call(self, *args, **kwargs):
        try:
            return await method(self, *args, **kwargs)
        finally:
            bridge.wake()

    call.__name__, call.__doc__ = method.__name__, method.__doc__
    return call


for _name in WAKING_METHODS:
    setattr(Plugin, _name, _waking(getattr(Plugin, _name)))
