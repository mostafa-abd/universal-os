"""Counts how many moves of the pointer an app may miss before its line is cut. Runs on the library
of Wayland alone, without a compositor. usage: test.py cut|patient"""
import ctypes
import socket
import sys

MOVES = 20000
pointer = ctypes.c_void_p


def missed():
    """The number of moves until the line is cut, or None."""
    # From all that is loaded, so what was loaded first is asked first, as in labwc.
    ctypes.CDLL('libwayland-server.so.0', mode=ctypes.RTLD_GLOBAL)
    wayland = ctypes.CDLL(None)
    for name in 'wl_display_create', 'wl_display_get_event_loop', 'wl_client_create', 'wl_resource_create':
        getattr(wayland, name).restype = pointer
    display = pointer(wayland.wl_display_create())
    loop = pointer(wayland.wl_display_get_event_loop(display))
    ours, app = socket.socketpair(socket.AF_UNIX)
    client = pointer(wayland.wl_client_create(display, ours.detach()))
    kind = pointer(ctypes.addressof(ctypes.c_char.in_dll(wayland, 'wl_pointer_interface')))
    mouse = pointer(wayland.wl_resource_create(client, kind, 5, 0))
    for move in range(1, MOVES + 1):
        wayland.wl_resource_post_event(mouse, 2, ctypes.c_uint32(move), ctypes.c_int32(move), ctypes.c_int32(move))
        wayland.wl_resource_post_event(mouse, 5)
        wayland.wl_display_flush_clients(display)
        wayland.wl_event_loop_dispatch(loop, 0)
    # The app is back: it asks for something, as every app does, and reads what is there.
    app.sendall(b'\1\0\0\0\0\0\x0c\0\2\0\0\0')
    wayland.wl_event_loop_dispatch(loop, 0)
    app.settimeout(1)
    read = 0
    try:
        while part := app.recv(1 << 16):
            read += len(part)
            wayland.wl_display_flush_clients(display)
            wayland.wl_event_loop_dispatch(loop, 0)
    except TimeoutError:
        return None
    # A move is 20 bytes, and the sign that it is complete 8.
    return read // 28


cut = missed()
print(f'  the line is cut after {cut} moves' if cut else f'  the line is still there after {MOVES} moves')
# Python has a copy of the environment, and what it starts gets the real one.
library = ctypes.CDLL(None)
library.getenv.restype = ctypes.c_char_p
if sys.argv[1] == 'patient' and library.getenv(b'LD_PRELOAD'):
    sys.exit('What the compositor starts would load it too')
sys.exit((cut is None) != (sys.argv[1] == 'patient'))
