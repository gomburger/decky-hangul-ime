"""Messages from a game's Xlib, which adds them to a few properties in turn."""

import ctypes
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "py_modules"))
sys.dont_write_bytecode = True

import xim_server  # noqa: E402

PROPERTIES = 22  # as many as Xlib goes round
LENGTH = 44  # a key event's message


class FakeX:
    """Properties as the X server keeps them: deleted only once read to the end."""

    def __init__(self):
        self.properties = {}
        self._kept = None

    def XGetWindowProperty(self, _display, window, prop, offset, words, delete, _type, *results):
        _actual_type, _actual_format, items, remaining, data = (result._obj for result in results)
        held = self.properties.get((window, prop))
        if held is None:
            return 0
        part = held[offset * 4:(offset + words) * 4]
        items.value = len(part)
        remaining.value = len(held) - offset * 4 - len(part)
        self._kept = (ctypes.c_ubyte * (len(part) + 1))(*part)
        data.contents = self._kept
        if delete and not remaining.value:
            del self.properties[(window, prop)]
        return 0

    def XFree(self, _data):
        return 0


def message(letter):
    return letter.encode() * LENGTH


class XimMessagesTest(unittest.TestCase):
    def setUp(self):
        self.x = FakeX()
        self.server = xim_server.XimServer.__new__(xim_server.XimServer)
        self.server._x = self.x
        self.server._display = None
        self.connection = xim_server.Connection(1, 2)
        self.sent = 0

    def send(self, letter, connection=None):
        """Add a message as Xlib does; returns the property its event names."""
        prop = self.sent % PROPERTIES
        self.sent += 1
        key = ((connection or self.connection).server_window, prop)
        self.x.properties[key] = self.x.properties.get(key, b"") + message(letter)
        return prop

    def read(self, prop, connection=None, length=LENGTH):
        return self.server._read_message(connection or self.connection, prop, length)

    def test_messages_read_in_time(self):
        for letter in "abc" * PROPERTIES:
            self.assertEqual(self.read(self.send(letter)), message(letter))
        self.assertEqual(self.x.properties, {})
        self.assertEqual(self.connection.unread, {})

    def test_falling_behind_keeps_every_key_in_order(self):
        letters = [chr(ord("A") + i % 58) for i in range(PROPERTIES * 3 + 6)]
        waiting = [self.send(letter) for letter in letters]
        self.assertEqual([self.read(prop) for prop in waiting], [message(letter) for letter in letters])
        self.assertEqual(self.x.properties, {})
        self.assertEqual(self.connection.unread, {})

    def test_old_keys_do_not_come_back_after_falling_behind(self):
        for prop in [self.send("k") for _ in range(PROPERTIES + 6)]:
            self.read(prop)
        self.assertEqual({self.read(self.send("a")) for _ in range(PROPERTIES * 2)}, {message("a")})

    def test_a_message_added_while_others_are_kept_comes_after_them(self):
        first, *_rest, second = [self.send(letter) for letter in "x" + "-" * (PROPERTIES - 1) + "y"]
        self.assertEqual(first, second)
        self.assertEqual(self.read(first), message("x"))
        self.sent = first
        third = self.send("z")
        self.assertEqual([self.read(second), self.read(third)], [message("y"), message("z")])

    def test_messages_of_different_lengths_share_a_property(self):
        self.x.properties[(2, 0)] = b"a" * 24 + b"b" * 60
        self.assertEqual([self.read(0, length=24), self.read(0, length=60)], [b"a" * 24, b"b" * 60])

    def test_more_than_one_read_takes_it_all(self):
        size = xim_server.PROPERTY_READ_WORDS * 4
        held = bytes(i % 251 for i in range(size * 2 + 8))
        self.x.properties[(2, 0)] = held
        self.assertEqual(self.read(0, length=len(held)), held)
        self.assertEqual(self.x.properties, {})

    def test_connections_keep_their_own_messages(self):
        other = xim_server.Connection(3, 4)
        self.x.properties.update({(2, 0): message("a") + message("b"), (4, 0): message("c") + message("d")})
        read = [self.read(0), self.read(0, other), self.read(0), self.read(0, other)]
        self.assertEqual(read, [message(letter) for letter in "acbd"])

    def test_a_missing_property_is_empty(self):
        self.assertEqual(self.read(0), b"")


if __name__ == "__main__":
    unittest.main()
