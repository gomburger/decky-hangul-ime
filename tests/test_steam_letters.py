"""Letters the Steam keyboard sends on spare keys are composed by the letter, not by
the key they came on. Once it has typed Hangul of its own, the Steam keyboard keeps
its own key map while typing goes on, and puts each letter the plugin sends on the
next spare key: the number row, then the letter rows. Composed by key, gugu came
out as the rows in order. No X server is needed: the daemon's server is a fake."""

import os
import shutil
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "py_modules"))
sys.dont_write_bytecode = True

import xim_daemon  # noqa: E402
from xim_server import SHIFT_MASK  # noqa: E402

X = xim_daemon.EVDEV_TO_X11_KEYCODE
ONE, Q, G, U = 2, 16, 34, 22  # Linux input codes
KEYSYM = {letter: ord(letter) for letter in "gGqQu1"}
KIEUK = 0x100314B


class Server:
    def __init__(self, *_args):
        self._read, self._write = os.pipe()

    def fileno(self):
        return self._read

    def lookup_keysym(self, keycode, _state):
        return {X + ONE: KEYSYM["1"], X + Q: KEYSYM["q"], X + G: KEYSYM["g"]}.get(keycode)

    def close(self):
        os.close(self._read)
        os.close(self._write)

    def __getattr__(self, name):
        return lambda *args, **kwargs: None


class NoPaster:
    def __init__(self, *_args):
        raise OSError("not in this test")


class Notes:
    """A key map watch with the notes given, by key code."""

    def __init__(self, **_kwargs):
        self.notes = {}

    def take_note(self, keycode):
        return self.notes.pop(keycode, None)

    def close(self):
        pass


class SpareKeyLettersTest(unittest.TestCase):
    def test_what_the_key_map_watch_notes(self):
        noted = xim_daemon.steam_keyboard_key
        self.assertTrue(noted(X + ONE, KIEUK))
        self.assertTrue(noted(X + ONE, KEYSYM["g"]))  # a letter on a spare key
        self.assertTrue(noted(X + Q, KEYSYM["g"]))  # on another letter's key
        self.assertTrue(noted(X + G, KEYSYM["G"]))  # a capital, never a key's own
        self.assertFalse(noted(X + G, KEYSYM["g"]))  # a letter on its own key
        self.assertFalse(noted(X + ONE, KEYSYM["1"]))

    def test_a_letter_goes_as_its_own_key(self):
        letter_key = xim_daemon.letter_key
        self.assertEqual(letter_key(ONE, 0, "g"), (G, 0))
        self.assertEqual(letter_key(Q, 0, "g"), (G, 0))
        self.assertEqual(letter_key(ONE, 0, "Q"), (Q, SHIFT_MASK))
        self.assertEqual(letter_key(ONE, 0, None), (ONE, 0))


class DaemonSpareKeysTest(unittest.TestCase):
    def setUp(self):
        self.runtime = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.runtime)
        saved = (xim_daemon.XimServer, xim_daemon.Paster, xim_daemon.KeymapWatch,
                 xim_daemon.RUNTIME_DIR, xim_daemon.STEAM_DISPLAY)
        xim_daemon.XimServer, xim_daemon.Paster, xim_daemon.KeymapWatch = Server, NoPaster, NoPaster
        xim_daemon.RUNTIME_DIR, xim_daemon.STEAM_DISPLAY = self.runtime, ""
        try:
            self.daemon = xim_daemon.Daemon(":1")
        finally:
            (xim_daemon.XimServer, xim_daemon.Paster, xim_daemon.KeymapWatch,
             xim_daemon.RUNTIME_DIR, xim_daemon.STEAM_DISPLAY) = saved
        self.addCleanup(self.daemon.close)
        self.daemon.keymap = Notes()
        self.daemon.virtual_active = True  # the Steam keyboard, open: no way to tell it closed
        self.composed = []
        self.daemon.session.physical_key = lambda code, state: (self.composed.append((code, state)), True)[1]

    def press(self, code, state=0):
        return self.daemon._take_key(X + code, code, state)

    def test_letters_on_spare_keys_are_composed_as_the_letters(self):
        self.daemon._set_hangul_mode(True)
        self.daemon.keymap.notes = {X + ONE: KEYSYM["g"]}
        self.assertTrue(self.press(ONE))  # read after the map went back: a 1 by now
        self.daemon.keymap.notes = {X + Q: KEYSYM["u"]}
        self.assertTrue(self.press(Q))
        self.daemon.keymap.notes = {X + ONE: KEYSYM["Q"]}
        self.assertTrue(self.press(ONE))
        self.assertEqual(self.composed, [(G, 0), (U, 0), (Q, SHIFT_MASK)])

    def test_keys_with_no_note_are_composed_by_the_key(self):
        self.daemon._set_hangul_mode(True)
        self.assertTrue(self.press(G))
        self.press(ONE)
        self.assertEqual(self.composed, [(G, 0), (ONE, 0)])

    def test_in_english_a_letter_goes_on_to_the_game(self):
        self.daemon.keymap.notes = {X + ONE: KEYSYM["g"]}
        self.assertFalse(self.press(ONE))
        self.assertEqual(self.composed, [])


if __name__ == "__main__":
    unittest.main()
