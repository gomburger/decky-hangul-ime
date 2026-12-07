"""The daemon reads the plugin's files as they change, told by inotify, and on a
timer where it cannot be told. No X server is needed: the daemon's server is a fake."""

import os
import shutil
import sys
import tempfile
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "py_modules"))
sys.dont_write_bytecode = True

import state_files  # noqa: E402
import state_watch  # noqa: E402
import xim_daemon  # noqa: E402
from test_backend import ACCOUNT, load_backend  # noqa: E402


def write(path, text):
    """As the plugin writes: a whole file renamed into place."""
    with open(f"{path}.tmp", "w", encoding="utf-8") as written:
        written.write(text)
    os.replace(f"{path}.tmp", path)


class StateWatchTest(unittest.TestCase):
    def setUp(self):
        self.runtime = tempfile.mkdtemp()
        self.watch = state_watch.StateWatch(self.runtime, ":1")

    def tearDown(self):
        self.watch.close()
        shutil.rmtree(self.runtime)

    def path(self, name, display=":1"):
        return state_files.state_path(self.runtime, display, name)

    def test_tells_a_file_renamed_into_place(self):
        write(self.path(state_files.PHYSICAL), "1")
        self.assertEqual(self.watch.read_changes(), {state_files.PHYSICAL})
        self.assertEqual(self.watch.read_changes(), set())

    def test_tells_a_file_written_or_removed(self):
        with open(self.path(state_files.PASTE), "w", encoding="utf-8") as written:
            written.write("1")
        self.assertEqual(self.watch.read_changes(), {state_files.PASTE})
        os.unlink(self.path(state_files.PASTE))
        self.assertEqual(self.watch.read_changes(), {state_files.PASTE})

    def test_leaves_out_files_not_from_the_plugin(self):
        # The daemon's own, the plugin's others, the temporary ones, other displays.
        for name in (state_files.MODE, state_files.STEAM_PATH, state_files.BATCH_TEXT, "daemon-error"):
            write(self.path(name), "1")
        with open(f"{self.path(state_files.VIRTUAL)}.tmp", "w", encoding="utf-8") as written:
            written.write("1")
        write(self.path(state_files.PHYSICAL, ":2"), "1")
        self.assertEqual(self.watch.read_changes(), set())

    def test_every_file_the_daemon_reads_is_watched(self):
        self.assertEqual(len(state_watch.PLUGIN_FILES), 16)
        self.assertIn(state_files.MODE_REQUEST, state_watch.PLUGIN_FILES)
        self.assertNotIn(state_files.MODE, state_watch.PLUGIN_FILES)


class Server:
    """A fake XIM server, with something to select on."""

    def __init__(self, *_args):
        self._read, self._write = os.pipe()

    def fileno(self):
        return self._read

    def close(self):
        os.close(self._read)
        os.close(self._write)

    def __getattr__(self, name):
        return lambda *args, **kwargs: None


class NoPaster:
    def __init__(self, *_args):
        raise OSError("not in this test")


class NoWatch:
    def __init__(self, *_args):
        raise OSError("no inotify")


class DaemonFilesTest(unittest.TestCase):
    def setUp(self):
        self.runtime = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.runtime)

    def daemon(self, watch=state_watch.StateWatch):
        saved = (xim_daemon.XimServer, xim_daemon.Paster, xim_daemon.KeymapWatch, xim_daemon.StateWatch,
                 xim_daemon.RUNTIME_DIR, xim_daemon.STEAM_DISPLAY)
        xim_daemon.XimServer, xim_daemon.Paster, xim_daemon.KeymapWatch = Server, NoPaster, NoPaster
        xim_daemon.StateWatch, xim_daemon.RUNTIME_DIR, xim_daemon.STEAM_DISPLAY = watch, self.runtime, ""
        try:
            daemon = xim_daemon.Daemon(":1")
        finally:
            (xim_daemon.XimServer, xim_daemon.Paster, xim_daemon.KeymapWatch, xim_daemon.StateWatch,
             xim_daemon.RUNTIME_DIR, xim_daemon.STEAM_DISPLAY) = saved
        self.addCleanup(daemon.close)
        self.reads = []
        check_state, check_mode_request = daemon._check_state, daemon._check_mode_request
        daemon._check_state = lambda: (self.reads.append("state"), check_state())
        daemon._check_mode_request = lambda: (self.reads.append("mode request"), check_mode_request())
        return daemon

    def steps_until(self, daemon, done, seconds=1.0):
        until = time.monotonic() + seconds
        while not done() and time.monotonic() < until:
            self.assertTrue(daemon._step())

    def test_reads_everything_first_then_only_as_files_change(self):
        daemon = self.daemon()
        self.assertIsNotNone(daemon.state_watch)
        daemon._step()
        self.assertEqual(self.reads, ["state", "mode request"])
        # Nothing written: nothing read, and the loop sleeps until the parent check.
        started = time.monotonic()
        daemon._step()
        self.assertEqual(self.reads, ["state", "mode request"])
        self.assertGreater(time.monotonic() - started, 0.5)

        write(daemon.physical_file, "1")
        write(daemon.paste_file, "1")
        self.steps_until(daemon, lambda: len(self.reads) > 2)
        self.assertEqual(self.reads[2:], ["state"])  # both in one read
        self.assertTrue(daemon.physical_active)

    def test_takes_a_mode_request_as_it_comes(self):
        daemon = self.daemon()
        daemon._step()
        write(daemon.physical_file, "1")
        self.steps_until(daemon, lambda: daemon.physical_active)
        del self.reads[:]
        write(daemon.mode_request_file, "1")
        started = time.monotonic()
        self.steps_until(daemon, lambda: daemon.hangul_mode)
        self.assertLess(time.monotonic() - started, 0.2)
        self.assertEqual(self.reads[0], "mode request")
        self.assertNotIn("state", self.reads)  # removing the request wakes nothing more
        self.assertFalse(os.path.exists(daemon.mode_request_file))

    def test_its_own_files_do_not_wake_it(self):
        daemon = self.daemon()
        daemon._step()
        daemon._set_hangul_mode(True)  # writes the mode file
        daemon._step()
        self.assertEqual(self.reads, ["state", "mode request"])

    def test_looks_on_a_timer_without_inotify(self):
        daemon = self.daemon(watch=NoWatch)
        self.assertIsNone(daemon.state_watch)
        read_at = []
        check_state = daemon._check_state
        daemon._check_state = lambda: (read_at.append(time.monotonic()), check_state())
        daemon._step()  # reads, then waits for the next check
        write(daemon.physical_file, "1")
        self.steps_until(daemon, lambda: daemon.physical_active)
        self.assertEqual(len(read_at), 2)
        self.assertAlmostEqual(read_at[1] - read_at[0], xim_daemon.STATE_CHECK_SECONDS, delta=0.08)
        self.assertEqual(self.reads, ["state", "mode request"] * 2)

    def test_stops_once_the_plugin_is_gone(self):
        daemon = self.daemon()
        daemon.parent = -1
        self.assertFalse(daemon._step())


class BackendWritesTest(unittest.TestCase):
    def test_a_value_is_renamed_into_place(self):
        base = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, base)
        runtime = os.path.join(base, "run")
        os.mkdir(runtime)
        backend = load_backend(os.path.join(base, "settings"))
        backend.runtime_dir = lambda: runtime
        backend.list_game_processes = lambda: []
        backend.bridge.use_account(ACCOUNT)
        watch = state_watch.StateWatch(runtime, ":1")
        self.addCleanup(watch.close)
        bridge = backend.Bridge()
        bridge.set_input_state(":1", backend.PHYSICAL, True)
        bridge.set_input_state(":1", backend.TOGGLE_KEYS, "hangul,right_alt")
        self.assertEqual(watch.read_changes(), {state_files.PHYSICAL, state_files.TOGGLE_KEYS})
        self.assertEqual(sorted(os.listdir(runtime)), ["hangul-bridge-1.physical", "hangul-bridge-1.toggle_keys"])
        with open(os.path.join(runtime, "hangul-bridge-1.toggle_keys"), encoding="utf-8") as written:
            self.assertEqual(written.read(), "hangul,right_alt")


if __name__ == "__main__":
    unittest.main()
