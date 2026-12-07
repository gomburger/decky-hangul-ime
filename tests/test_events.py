"""The backend tells the frontend as the keyboard mode and the input row's text
change, through Decky's events, and only then. Decky's module is a stand-in here."""

import asyncio
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "py_modules"))
sys.dont_write_bytecode = True

import state_files  # noqa: E402
import state_watch  # noqa: E402
from test_backend import ACCOUNT, load_backend  # noqa: E402


def write(path, text):
    with open(f"{path}.tmp", "w", encoding="utf-8") as written:
        written.write(text)
    os.replace(f"{path}.tmp", path)


class FakeDecky:
    """decky.emit, as the loader has it: a coroutine, run on the plugin's event loop."""

    def __init__(self, fails=False, takes=0.0):
        self.sent = []
        self.threads = set()
        self.fails = fails
        self.takes = takes

    async def emit(self, event, *args):
        self.threads.add(threading.get_ident())
        if self.takes:
            await asyncio.sleep(self.takes)
        if self.fails:
            raise ConnectionError("no frontend")
        self.sent.append((event, *args))


class EventsTest(unittest.TestCase):
    def setUp(self):
        self.base = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.base)
        self.runtime = os.path.join(self.base, "run")
        os.mkdir(self.runtime)
        self.backend = load_backend(os.path.join(self.base, "settings"))
        self.backend.runtime_dir = lambda: self.runtime
        self.backend.list_game_processes = lambda: []
        self.bridge = self.backend.bridge
        self.bridge.use_account(ACCOUNT)
        self.bridge.xim_servers = {":1": None}
        self.decky = self.backend.decky = FakeDecky()

    def path(self, name, display=":1"):
        return state_files.state_path(self.runtime, display, name)

    def on_loop(self, steps):
        """Run steps(), a coroutine function, with the bridge on a running event loop,
        then give the events sent a moment to go out."""
        async def main():
            self.bridge.loop = asyncio.get_running_loop()
            self.loop_thread = threading.get_ident()
            await steps()
            await asyncio.sleep(0.05)
        asyncio.run(main())

    def published(self, publish):
        return asyncio.to_thread(publish)

    def test_the_keyboard_mode_goes_once_as_it_changes(self):
        plugin, bridge, backend = self.backend.Plugin, self.bridge, self.backend
        asyncio.run(plugin.set_game_enabled(plugin, "7", True))

        async def steps():
            await self.published(backend.publish_keyboard_mode)
            await self.published(backend.publish_keyboard_mode)  # the same: not sent
            bridge.in_game, bridge.active_game = True, "7"
            await self.published(backend.publish_keyboard_mode)
            write(self.path(state_files.MODE), "1")
            await self.published(backend.publish_keyboard_mode)

        self.on_loop(steps)
        modes = [(event, mode["active"], mode["hangul"]) for event, mode in self.decky.sent]
        self.assertEqual(modes, [("keyboard_mode", False, False), ("keyboard_mode", True, False),
                                 ("keyboard_mode", True, True)])
        self.assertEqual(self.decky.threads, {self.loop_thread})  # emit ran on the loop
        numbers = [mode["seq"] for _event, mode in self.decky.sent]
        self.assertEqual(numbers, sorted(set(numbers)))  # each with a greater number

    def test_each_sync_tells_the_mode_it_leaves(self):
        plugin, bridge, backend = self.backend.Plugin, self.bridge, self.backend
        asyncio.run(plugin.set_game_enabled(plugin, "7", True))
        bridge.next_sync_delay = lambda now: None  # until woken
        focused = iter([False, True])

        def sync():
            bridge.in_game, bridge.active_game = next(focused, True), "7"

        bridge.sync = sync

        async def steps():
            loop = asyncio.create_task(backend.sync_loop())
            self.addCleanup(bridge.stop_daemon_watch)
            await asyncio.sleep(0.1)
            bridge.wake()  # the game took focus
            await asyncio.sleep(0.1)
            bridge.wake()  # nothing changed
            await asyncio.sleep(0.1)
            loop.cancel()

        self.on_loop(steps)
        self.assertEqual([mode["active"] for _event, mode in self.decky.sent], [False, True])

    def test_the_input_row_is_told_of_a_change_without_its_text(self):
        backend = self.backend

        async def steps():
            write(self.path(state_files.BATCH_TEXT), "가나")
            await self.published(backend.publish_batch_text)
            await self.published(backend.publish_batch_text)  # the same: not sent
            write(self.path(state_files.BATCH_TEXT), "가나다")
            await self.published(backend.publish_batch_text)
            os.unlink(self.path(state_files.BATCH_TEXT))  # sent: nothing held
            await self.published(backend.publish_batch_text)

        self.on_loop(steps)
        # Only a number, growing, with each change: the text is asked for.
        self.assertEqual([event for event, *_ in self.decky.sent], ["batch_text_changed"] * 3)
        numbers = [args for _event, *args in self.decky.sent]
        self.assertTrue(all(len(args) == 1 and isinstance(args[0], int) for args in numbers))
        self.assertEqual(numbers, sorted(numbers))
        self.assertEqual(asyncio.run(self.backend.Plugin.get_batch_text(self.backend.Plugin))["text"], "")

    def test_an_answer_has_its_number_and_the_text(self):
        plugin = self.backend.Plugin
        write(self.path(state_files.BATCH_TEXT), "가나")
        first = asyncio.run(plugin.get_batch_text(plugin))
        second = asyncio.run(plugin.get_batch_text(plugin))
        self.assertEqual((first["text"], second["text"]), ("가나", "가나"))
        self.assertLess(first["seq"], second["seq"])
        mode = asyncio.run(plugin.get_keyboard_mode(plugin))
        self.assertLess(second["seq"], mode["seq"])  # one count for both

    def test_the_same_value_goes_once_though_its_number_differs(self):
        backend = self.backend

        async def steps():
            for _ in range(3):
                await self.published(backend.publish_keyboard_mode)
                await self.published(backend.publish_batch_text)

        self.on_loop(steps)
        self.assertEqual(sorted(event for event, *_ in self.decky.sent), ["batch_text_changed", "keyboard_mode"])

    def test_numbers_follow_the_order_values_are_read_in_across_threads(self):
        """A thread that read first, and is held before it numbers what it read, still
        gets the smaller number: the other thread's read waits for it (seq_lock)."""
        backend = self.backend
        reads = []
        first_read = threading.Event()
        second_done = threading.Event()
        real = backend.hangul_mode_on

        def hangul_mode_on():
            reads.append(threading.current_thread().name)
            if threading.current_thread().name == "first":
                first_read.set()
                second_done.wait(0.3)  # the second runs meanwhile, unless it has to wait
            return real()

        backend.hangul_mode_on = hangul_mode_on
        numbered = {}

        def answer(name):
            numbered[name] = backend.numbered_keyboard_mode()["seq"]
            if name == "second":
                second_done.set()

        first = threading.Thread(target=answer, args=("first",), name="first")
        second = threading.Thread(target=answer, args=("second",), name="second")
        first.start()
        first_read.wait(1)
        second.start()
        first.join(2)
        second.join(2)
        self.assertEqual(reads, ["first", "second"])
        self.assertLess(numbered["first"], numbered["second"])

    def test_events_go_in_the_order_values_are_read_in_across_threads(self):
        backend = self.backend
        first_read = threading.Event()
        second_done = threading.Event()
        texts = iter(["가", "가나"])

        def batch_text():
            text = next(texts)
            if threading.current_thread().name == "first":
                first_read.set()
                second_done.wait(0.3)
            return text

        backend.batch_text = batch_text
        handed = []  # what each event was for, and its number, as handed to the loop
        send = backend.events.send

        def recorded(event, value, *args):
            handed.append((value, *args))
            send(event, value, *args)

        backend.events.send = recorded

        async def steps():
            def publish(name):
                backend.publish_batch_text()
                if name == "second":
                    second_done.set()

            first = threading.Thread(target=publish, args=("first",), name="first")
            second = threading.Thread(target=publish, args=("second",), name="second")
            first.start()
            await asyncio.to_thread(first_read.wait, 1)
            second.start()
            await asyncio.to_thread(first.join, 2)
            await asyncio.to_thread(second.join, 2)

        self.on_loop(steps)
        # The text read first has the smaller number, and its event went first.
        self.assertEqual([text for text, _seq in handed], ["가", "가나"])
        self.assertLess(handed[0][1], handed[1][1])
        self.assertEqual([args[0] for _event, *args in self.decky.sent], [seq for _text, seq in handed])

    def test_the_watch_tells_as_a_daemon_writes(self):
        bridge, backend = self.bridge, self.backend

        async def steps():
            bridge.start_daemon_watch()
            self.addCleanup(bridge.stop_daemon_watch)
            self.assertIsNotNone(bridge.daemon_watch)
            started = time.monotonic()
            write(self.path(state_files.BATCH_TEXT), "가")
            with open(self.path(state_files.MODE), "w", encoding="utf-8") as mode:
                mode.write("1")  # as the daemon writes it, in place
            while len(self.decky.sent) < 2 and time.monotonic() - started < 2:
                await asyncio.sleep(0.01)
            self.assertLess(time.monotonic() - started, backend.WATCH_POLL_SECONDS)
            # The plugin's own files, and other files in the folder, tell nothing.
            write(self.path(state_files.PHYSICAL), "1")
            write(os.path.join(self.runtime, "other.mode"), "1")
            await asyncio.sleep(0.1)

        self.on_loop(steps)
        self.assertEqual(sorted(event for event, *_ in self.decky.sent), ["batch_text_changed", "keyboard_mode"])
        self.assertTrue(next(args[0] for event, *args in self.decky.sent if event == "keyboard_mode")["hangul"])

    def test_sending_does_not_wait_for_the_frontend(self):
        self.decky.takes = 0.3
        backend = self.backend

        async def steps():
            started = time.monotonic()
            await self.published(backend.publish_keyboard_mode)
            self.assertLess(time.monotonic() - started, 0.1)
            # Nor is the loop held up meanwhile.
            started = time.monotonic()
            await asyncio.sleep(0.01)
            self.assertLess(time.monotonic() - started, 0.1)
            await asyncio.sleep(0.4)

        self.on_loop(steps)
        self.assertEqual(len(self.decky.sent), 1)

    def test_an_event_not_delivered_goes_again(self):
        self.decky.fails = True
        backend = self.backend

        async def steps():
            await self.published(backend.publish_keyboard_mode)
            await asyncio.sleep(0.05)
            self.decky.fails = False
            await self.published(backend.publish_keyboard_mode)

        self.on_loop(steps)
        self.assertEqual([event for event, *_ in self.decky.sent], ["keyboard_mode"])

    def test_nothing_is_sent_without_decky_or_a_loop(self):
        backend = self.backend
        backend.publish_keyboard_mode()  # no event loop yet: nothing, and no error
        backend.decky = None

        async def steps():
            await self.published(backend.publish_keyboard_mode)
            await self.published(backend.publish_batch_text)

        self.on_loop(steps)
        self.assertEqual(self.decky.sent, [])

    def watch_that_ends(self):
        """StateWatch, as one whose thread fails at its first look."""
        class Ending(state_watch.StateWatch):
            def read_changes(self):
                raise RuntimeError("gone")
        return Ending

    def test_events_are_counted_on_only_with_emit_a_loop_and_the_watch(self):
        backend, bridge = self.backend, self.bridge
        self.addCleanup(bridge.stop_daemon_watch)

        async def steps():
            self.assertFalse(backend.keyboard_mode()["events"])  # no watch yet
            await asyncio.to_thread(bridge.start_daemon_watch)
            self.assertTrue(backend.keyboard_mode()["events"])
            backend.decky = None  # a loader with no emit
            self.assertFalse(backend.keyboard_mode()["events"])
            backend.decky = self.decky
            self.assertTrue((await self.backend.Plugin.get_keyboard_mode(self.backend.Plugin))["events"])

        self.on_loop(steps)
        self.assertFalse(backend.keyboard_mode()["events"])  # its loop closed

    def test_no_events_where_the_watch_cannot_start_and_a_retry_later(self):
        backend, bridge = self.backend, self.bridge
        self.addCleanup(bridge.stop_daemon_watch)
        made = []

        def no_inotify(*_args):
            made.append(1)
            raise OSError("no inotify")

        backend.StateWatch = no_inotify

        async def steps():
            with self.assertLogs("hangul-ime-bridge", "WARNING") as logged:
                await asyncio.to_thread(bridge.start_daemon_watch)
                await asyncio.to_thread(bridge.start_daemon_watch)  # too soon: not tried
                self.assertFalse(backend.keyboard_mode()["events"])
                bridge.daemon_watch_tried_at -= backend.DAEMON_WATCH_RETRY_SECONDS
                await asyncio.to_thread(bridge.start_daemon_watch)  # tried again, said once
            self.assertEqual(len(made), 2)
            self.assertEqual(len(logged.records), 1)
            backend.StateWatch = state_watch.StateWatch  # inotify back
            bridge.daemon_watch_tried_at -= backend.DAEMON_WATCH_RETRY_SECONDS
            await asyncio.to_thread(bridge.start_daemon_watch)
            self.assertTrue(backend.keyboard_mode()["events"])

        self.on_loop(steps)

    def test_a_watch_that_ends_says_so_wakes_the_loop_and_starts_again(self):
        backend, bridge = self.backend, self.bridge
        self.addCleanup(bridge.stop_daemon_watch)
        backend.StateWatch = self.watch_that_ends()

        woken_watching = []  # whether it still counted as watching, as it woke the loop
        wake = bridge.wake

        def noted_wake():
            woken_watching.append(bridge.daemon_watching())
            wake()

        bridge.wake = noted_wake

        async def steps():
            bridge.wake_event = asyncio.Event()
            with self.assertLogs("hangul-ime-bridge", "ERROR"):
                await asyncio.to_thread(bridge.start_daemon_watch)
                await asyncio.wait_for(bridge.wake_event.wait(), 3)  # woken as it ended
            # Its thread was still running as it woke the loop: ended all the same.
            self.assertEqual(woken_watching, [False])
            self.assertFalse(bridge.daemon_watching())
            # As the woken loop does: the mode goes out, now without events.
            await self.published(backend.publish_keyboard_mode)
            await asyncio.to_thread(bridge.start_daemon_watch)  # too soon: not again
            self.assertFalse(bridge.daemon_watching())
            backend.StateWatch = state_watch.StateWatch
            bridge.daemon_watch_tried_at -= backend.DAEMON_WATCH_RETRY_SECONDS
            await asyncio.to_thread(bridge.start_daemon_watch)
            self.assertTrue(bridge.daemon_watching())
            await self.published(backend.publish_keyboard_mode)

        self.on_loop(steps)
        self.assertEqual([mode["events"] for _event, mode in self.decky.sent], [False, True])

    def test_remote_play_switches_are_told(self):
        plugin, bridge, backend = self.backend.Plugin, self.bridge, self.backend
        backend.remote_play = lambda: ("1260320", ":0")
        bridge.start_key_watch = lambda display: None
        bridge.follow_remote_play()

        async def steps():
            await plugin.set_keyboard_hangul(plugin, True)
            bridge.own_toggle_at = -100.0
            await asyncio.to_thread(bridge.host_key_pressed, 130)  # from the key watch's thread
            await plugin.set_hangul_mode(plugin, True)

        self.on_loop(steps)
        self.assertEqual([mode["hangul"] for _event, mode in self.decky.sent], [True, False, True])
        self.assertTrue(all(mode["remote"] for _event, mode in self.decky.sent))

    def test_a_host_key_is_told_once_but_not_the_plugins_own(self):
        plugin, bridge, backend = self.backend.Plugin, self.bridge, self.backend
        backend.remote_play = lambda: ("1260320", ":0")
        bridge.start_key_watch = lambda display: None
        bridge.follow_remote_play()

        async def steps():
            await self.published(backend.publish_keyboard_mode)
            await asyncio.sleep(0.05)  # the stream's mode goes out, as it does unawaited
            self.decky.sent.clear()
            # Right Alt the plugin sent comes back from the key watch: not a switch.
            await plugin.note_host_toggle(plugin)
            await asyncio.to_thread(bridge.host_key_pressed, 108)
            await asyncio.sleep(0.05)
            self.assertEqual(self.decky.sent, [])
            # A physical keyboard's Hangul key: told, once.
            bridge.own_toggle_at = -100.0
            await asyncio.to_thread(bridge.host_key_pressed, 130)

        self.on_loop(steps)
        self.assertEqual([mode["hangul"] for _event, mode in self.decky.sent], [True])


class DaemonFilesWatchTest(unittest.TestCase):
    def setUp(self):
        self.runtime = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.runtime)
        self.watch = state_watch.StateWatch(self.runtime, None, state_watch.DAEMON_FILES)
        self.addCleanup(self.watch.close)

    def path(self, name, display):
        return state_files.state_path(self.runtime, display, name)

    def test_tells_the_daemons_files_of_every_display(self):
        write(self.path(state_files.BATCH_TEXT, ":1"), "가")
        self.assertEqual(self.watch.read_changes(), {state_files.BATCH_TEXT})
        with open(self.path(state_files.MODE, ":12"), "w", encoding="utf-8") as mode:
            mode.write("0")
        os.unlink(self.path(state_files.BATCH_TEXT, ":1"))
        self.assertEqual(self.watch.read_changes(), {state_files.MODE, state_files.BATCH_TEXT})

    def test_leaves_out_the_plugins_files_and_others(self):
        write(self.path(state_files.PHYSICAL, ":1"), "1")
        write(self.path(state_files.MODE_REQUEST, ":1"), "1")
        write(self.path(state_files.STEAM_PATH, ":1"), "letters")
        write(os.path.join(self.runtime, "hangul-bridge-x.mode"), "1")
        write(os.path.join(self.runtime, "mode"), "1")
        with open(f"{self.path(state_files.BATCH_TEXT, ':1')}.tmp", "w", encoding="utf-8") as written:
            written.write("가")
        self.assertEqual(self.watch.read_changes(), set())

    def test_names_are_read_back_as_written(self):
        for name in state_watch.DAEMON_FILES + state_watch.PLUGIN_FILES:
            self.assertEqual(state_files.state_name(os.path.basename(self.path(name, ":3"))), name)
        self.assertIsNone(state_files.state_name("hangul-bridge-1"))
        self.assertIsNone(state_files.state_name("other-1.mode"))


if __name__ == "__main__":
    unittest.main()
