"""Telling one side when the other changes one of its files.

The plugin and a display's daemon talk through small files (see state_files). The
daemon would otherwise read them all again a few times a second, waking all the
while a game runs; with inotify on their folder, it reads them only as one is
written, renamed into place or removed. Only the files the plugin writes count:
the daemon's own, and the plugin's others in the same folder, never wake it.

The plugin watches the other way, for what the daemons write that the Steam
keyboard shows (DAEMON_FILES), on every display at once, so that it tells the
frontend as these change rather than being asked a few times a second.

Linux's inotify is called through libc. Where it cannot be had, StateWatch raises
OSError, and the daemon looks at the files on a timer as before; the frontend
asks on its own timer.
"""

import ctypes
import ctypes.util
import os
import struct

import state_files

IN_CLOSE_WRITE = 0x00000008
IN_MOVED_TO = 0x00000080
IN_DELETE = 0x00000200
IN_Q_OVERFLOW = 0x00004000
IN_NONBLOCK = os.O_NONBLOCK
IN_CLOEXEC = os.O_CLOEXEC
WATCH_MASK = IN_CLOSE_WRITE | IN_MOVED_TO | IN_DELETE
# struct inotify_event: wd, mask, cookie, len, then len bytes of name.
EVENT_HEADER = struct.Struct("iIII")
READ_SIZE = 64 * 1024

# What the plugin writes for a daemon: the game's options and values, and the mode
# its button asks for. The plugin writes each as a temporary file renamed into
# place, so a file is read only once it is whole.
PLUGIN_FILES = state_files.GAME_OPTIONS + (
    state_files.BACKSPACE_HOLD_MS, state_files.PASTE_GAP_MS, state_files.WAKE_WAIT_MS,
    state_files.TOGGLE_KEYS, state_files.BATCH_ROW_MISSING, state_files.MODE_REQUEST,
)
# What a daemon writes that the Steam keyboard shows: the text held for its input
# row, and whether physical keys type Hangul. The daemon renames the first into
# place and removes it once empty, and writes the second where it is.
DAEMON_FILES = (state_files.BATCH_TEXT, state_files.MODE)


def _libc():
    libc = ctypes.CDLL(ctypes.util.find_library("c") or "libc.so.6", use_errno=True)
    libc.inotify_init1.argtypes = [ctypes.c_int]
    libc.inotify_init1.restype = ctypes.c_int
    libc.inotify_add_watch.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_uint32]
    libc.inotify_add_watch.restype = ctypes.c_int
    return libc


class StateWatch:
    """Watches one display's files from the plugin, or with display None, the named
    files of every display. read_changes tells which of them changed since it was
    last asked, by their names in state_files."""

    def __init__(self, runtime_dir, display, names=PLUGIN_FILES):
        if display is None:
            self._names = {name: name for name in names}
            self._name_of = state_files.state_name
        else:
            self._names = {os.path.basename(state_files.state_path(runtime_dir, display, name)): name
                           for name in names}
            self._name_of = lambda file_name: file_name
        try:
            libc = _libc()
        except (OSError, AttributeError) as error:
            raise OSError(f"no inotify: {error}") from error
        self._fd = libc.inotify_init1(IN_NONBLOCK | IN_CLOEXEC)
        if self._fd < 0:
            errno = ctypes.get_errno()
            raise OSError(errno, f"inotify_init1: {os.strerror(errno)}")
        if libc.inotify_add_watch(self._fd, os.fsencode(runtime_dir), WATCH_MASK) < 0:
            errno = ctypes.get_errno()
            os.close(self._fd)
            raise OSError(errno, f"inotify_add_watch {runtime_dir}: {os.strerror(errno)}")

    def fileno(self):
        return self._fd

    def read_changes(self):
        """The names of the plugin's files that changed. If the kernel's queue
        overflowed, events were lost, so every one of them counts as changed."""
        changed = set()
        while True:
            try:
                data = os.read(self._fd, READ_SIZE)
            except BlockingIOError:
                return changed
            if not data:
                return changed
            offset = 0
            while offset + EVENT_HEADER.size <= len(data):
                _wd, mask, _cookie, length = EVENT_HEADER.unpack_from(data, offset)
                offset += EVENT_HEADER.size
                name = data[offset:offset + length].split(b"\0", 1)[0].decode(errors="replace")
                offset += length
                if mask & IN_Q_OVERFLOW:
                    changed.update(self._names.values())
                else:
                    known = self._names.get(self._name_of(name))
                    if known:
                        changed.add(known)

    def close(self):
        if self._fd >= 0:
            os.close(self._fd)
            self._fd = -1
