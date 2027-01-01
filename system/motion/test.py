"""Opens two windows in the compositor that started this, puts the second one into the Dock, takes it
out again and closes it, as an app and the bridge do. Speaks Wayland itself, so it needs nothing but
Python. What the compositor moved is in what it says: see test.sh. usage: test.py"""
import os
import signal
import socket
import struct
import time


class Line:
    """The connection to the compositor."""

    def __init__(self):
        self.socket = socket.socket(socket.AF_UNIX)
        self.socket.connect(os.path.join(os.environ['XDG_RUNTIME_DIR'], os.environ['WAYLAND_DISPLAY']))
        self.last = 1
        self.read = b''
        self.globals = {}
        self.apps = {}
        self.minimized = {}
        self.configured = {}
        self.pings = None
        self.registry = self.new()
        self.send(1, 1, number(self.registry))
        self.wait()

    def new(self):
        self.last += 1
        return self.last

    def send(self, thing, request, *parts, files=()):
        body = b''.join(parts)
        message = struct.pack('<IHH', thing, request, 8 + len(body)) + body
        rights = [(socket.SOL_SOCKET, socket.SCM_RIGHTS, struct.pack(f'{len(files)}i', *files))] if files else []
        self.socket.sendmsg([message], rights)

    def bind(self, interface, most):
        name, version = self.globals[interface]
        thing = self.new()
        self.send(self.registry, 0, number(name), text(interface), number(min(version, most)), number(thing))
        return thing

    def hear(self, thing, event, body):
        if thing == self.registry and event == 0:
            name, length = struct.unpack_from('<II', body)
            self.globals[body[8:8 + length - 1].decode()] = (name, struct.unpack_from('<I', body, 8 + (length + 3) // 4 * 4)[0])
        elif thing == 1 and event == 0:
            raise SystemExit(f'The compositor refused something: {body[12:].rstrip(bytes(1)).decode()}')
        elif thing == self.pings and event == 0:
            self.send(thing, 3, body[:4])
        elif thing in self.configured and event == 0:
            self.configured[thing] = struct.unpack('<I', body)[0]
        elif thing >= 0xff000000 and event == 1:
            self.apps[thing] = body[4:4 + struct.unpack_from('<I', body)[0] - 1].decode()
        elif thing >= 0xff000000 and event == 4:
            self.minimized[thing] = 1 in struct.unpack_from(f'<{len(body) // 4 - 1}I', body, 4)

    def wait(self, seconds=0):
        """Reads what comes until the compositor has answered everything, and then for this long."""
        mark = self.new()
        self.send(1, 0, number(mark))
        until = None
        while until is None or time.monotonic() < until:
            self.socket.settimeout(5 if until is None else max(0.001, until - time.monotonic()))
            try:
                self.read += self.socket.recv(1 << 16)
            except TimeoutError:
                if until is None:
                    raise SystemExit('The compositor does not answer')
                break
            while len(self.read) >= 8:
                thing, event, size = struct.unpack_from('<IHH', self.read)
                if len(self.read) < size:
                    break
                body, self.read = self.read[8:size], self.read[size:]
                if thing == mark:
                    until = time.monotonic() + seconds
                else:
                    self.hear(thing, event, body)

    def handle(self, app):
        return next(thing for thing, name in self.apps.items() if name == app)


def number(value):
    return struct.pack('<I', value)


def text(words):
    data = words.encode() + bytes(1)
    return number(len(data)) + data + bytes(-len(data) % 4)


class Window:
    """A window of 300 by 200 points in one colour, as an app opens it."""

    def __init__(self, line, app):
        self.line = line
        if not line.pings:
            line.compositor = line.bind('wl_compositor', 4)
            line.memory = line.bind('wl_shm', 1)
            line.pings = line.bind('xdg_wm_base', 2)
        self.surface, self.shell, self.top = line.new(), line.new(), line.new()
        line.send(line.compositor, 0, number(self.surface))
        line.send(line.pings, 2, number(self.shell), number(self.surface))
        line.configured[self.shell] = None
        line.send(self.shell, 1, number(self.top))
        line.send(self.top, 2, text(app))
        line.send(self.top, 3, text(app))
        line.send(self.surface, 6)
        line.wait()
        file = os.memfd_create('picture')
        os.ftruncate(file, 300 * 200 * 4)
        pool, picture = line.new(), line.new()
        line.send(line.memory, 0, number(pool), number(300 * 200 * 4), files=[file])
        os.close(file)
        line.send(pool, 0, number(picture), struct.pack('<iiiiI', 0, 300, 200, 1200, 1))
        line.send(self.shell, 4, number(line.configured[self.shell]))
        line.send(self.surface, 1, number(picture), struct.pack('<ii', 0, 0))
        line.send(self.surface, 6)

    def close(self):
        for thing in self.top, self.shell, self.surface:
            self.line.send(thing, 0)


assert os.environ.get('UNIVERSAL_OS_MOTION') == 'compositor', 'What the compositor starts does not hear that it moves the windows'
assert 'LD_PRELOAD' not in os.environ, 'What the compositor starts would load the library too'
line = Line()
# The first window of all is the shell, which never moves.
first = Window(line, 'first')
line.wait(0.3)
manager = line.bind('zwlr_foreign_toplevel_manager_v1', 3)
second = Window(line, 'second')
line.wait(0.6)
line.send(line.handle('second'), 2)
line.wait(0.6)
assert line.minimized[line.handle('second')], 'The window did not go into the Dock'
line.send(line.handle('second'), 3)
line.wait(0.6)
assert not line.minimized[line.handle('second')], 'The window did not come out of the Dock'
second.close()
line.wait(0.5)
# In a hurry: each step comes while the one before it is still moving.
third = Window(line, 'third')
line.wait(0.05)
line.send(line.handle('third'), 2)
line.wait(0.05)
line.send(line.handle('third'), 3)
line.wait(0.05)
third.close()
fourth = Window(line, 'fourth')
line.wait(0.02)
fourth.close()
line.wait(0.5)
os.kill(int(os.environ['LABWC_PID']), signal.SIGTERM)
