#!/usr/bin/env python3
"""Starts the image in a virtual computer without a window, does steps like a person and takes pictures.

Usage: ./test-screens.py image.iso folder-for-pictures [steps...]
Steps: shot:NAME  click:X,Y  right:X,Y  double:X,Y  drag:X,Y,X,Y  type:TEXT  key:ctrl-alt-t  wait:SECONDS
Without steps it takes a picture of the start and of the desktop. SIZE=1600x1000 is another screen. Needs qemu-system-x86, ovmf and python3-pil.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time

WIDTH, HEIGHT = (int(part) for part in os.environ.get('SIZE', '1280x800').split('x'))
KEYS = {' ': 'spc', '.': 'dot', ',': 'comma', '-': 'minus', '/': 'slash', '\n': 'ret', "'": 'apostrophe', ';': 'semicolon', '=': 'equal'}
SHIFTED = {':': 'semicolon', '_': 'minus', '?': 'slash', '"': 'apostrophe', '+': 'equal', '~': 'grave_accent', '|': 'backslash', '>': 'dot', '<': 'comma', '&': '7', '$': '4', '(': '9', ')': '0', '*': '8', '!': '1', '@': '2'}


class Computer:
    def __init__(self, iso, folder):
        self.iso, self.folder = iso, folder
        self.work = tempfile.mkdtemp()
        self.options = [
            'qemu-system-x86_64', '-machine', 'q35,smm=on', '-global', 'driver=cfi.pflash01,property=secure,value=on',
            '-m', '2048', '-smp', '4', '-vga', 'none', '-device', f'VGA,edid=on,xres={WIDTH},yres={HEIGHT}', '-display', 'none', '-nic', 'user,model=virtio-net-pci',
            '-device', 'qemu-xhci', '-device', 'usb-tablet', '-device', 'intel-hda', '-audiodev', 'none,id=a', '-device', 'hda-duplex,audiodev=a',
            '-qmp', f'unix:{self.work}/qmp,server,nowait', '-serial', f'file:{folder}/serial.txt',
            '-drive', f'file={iso},media=cdrom,readonly=on,if=none,id=c', '-device', 'ide-cd,drive=c,bootindex=1',
        ]
        disk = os.environ.get('DISK')
        if disk:
            self.options += ['-drive', f'file={disk},format=raw,if=none,id=d,cache=unsafe', '-device', 'virtio-blk-pci,drive=d,bootindex=2']
        fast = os.access('/dev/kvm', os.R_OK | os.W_OK)
        self.options += ['-accel', 'kvm', '-cpu', 'host'] if fast else ['-accel', 'tcg,thread=multi', '-cpu', 'max']
        shutil.copy('/usr/share/OVMF/OVMF_VARS_4M.ms.fd', f'{self.work}/vars.fd')
        self.options += [
            '-drive', 'if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.secboot.fd',
            '-drive', f'if=pflash,format=raw,file={self.work}/vars.fd',
        ]

    def __enter__(self):
        self.process = subprocess.Popen(self.options)
        self.socket = socket.socket(socket.AF_UNIX)
        for _ in range(100):
            try:
                self.socket.connect(f'{self.work}/qmp')
                break
            except OSError:
                time.sleep(0.1)
        self.answers = self.socket.makefile()
        self.answers.readline()
        self.ask('qmp_capabilities')
        return self

    def __exit__(self, *_):
        self.process.terminate()
        self.process.wait(20)
        shutil.rmtree(self.work)

    def ask(self, name, **arguments):
        self.socket.sendall(json.dumps({'execute': name, 'arguments': arguments}).encode() + b'\n')
        while True:
            answer = json.loads(self.answers.readline())
            if 'error' in answer:
                raise RuntimeError(answer['error']['desc'])
            if 'return' in answer:
                return answer['return']

    def shot(self, name):
        self.ask('screendump', filename=f'{self.folder}/{name}.png', format='png')

    def move(self, x, y):
        place = [('x', x, WIDTH), ('y', y, HEIGHT)]
        self.ask('input-send-event', events=[{'type': 'abs', 'data': {'axis': axis, 'value': int(at * 32767 / size)}} for axis, at, size in place])
        time.sleep(0.05)

    def press(self, down, button='left'):
        self.ask('input-send-event', events=[{'type': 'btn', 'data': {'button': button, 'down': down}}])
        time.sleep(0.05)

    def click(self, x, y, button='left', times=1):
        # The kernel keeps a place to itself that is the same as the last one, also when a new desktop
        # has started since then and has the pointer somewhere else. The tablet sleeps by then, and
        # what comes before it is awake becomes one move.
        self.move(x + 40, y + 40)
        time.sleep(0.6)
        self.move(x, y)
        time.sleep(0.2)
        for _ in range(times):
            self.press(True, button)
            self.press(False, button)

    def keys(self, *names):
        self.ask('send-key', keys=[{'type': 'qcode', 'data': name} for name in names])
        time.sleep(0.06)

    def step(self, step):
        kind, _, value = step.partition(':')
        numbers = [float(part) for part in value.split(',')] if kind in ('click', 'right', 'double', 'drag') else []
        if kind == 'shot':
            self.shot(value)
        elif kind == 'wait':
            time.sleep(float(value))
        elif kind == 'click':
            self.click(*numbers)
        elif kind == 'right':
            self.click(*numbers, button='right')
        elif kind == 'double':
            self.click(*numbers, times=2)
        elif kind == 'drag':
            self.move(*numbers[:2])
            self.press(True)
            for part in range(1, 21):
                self.move(*(numbers[i] + (numbers[i + 2] - numbers[i]) * part / 20 for i in (0, 1)))
            self.press(False)
        elif kind == 'key':
            self.keys(*value.split('-'))
        elif kind == 'type':
            for letter in value:
                if letter in SHIFTED or letter.isupper():
                    self.keys('shift', SHIFTED.get(letter, letter.lower()))
                else:
                    self.keys(KEYS.get(letter, letter))
        else:
            raise SystemExit(f'Unknown step: {step}')


def is_dark(path, limit=40):
    """The screen is black until the start-up picture, and that is dark, too. The desktop is not. The pages
    of the installation are in between."""
    from PIL import Image

    small = Image.open(path).convert('L').resize((32, 20))
    return sum(small.getdata()) / 640 < limit


def main():
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    iso, folder, *steps = sys.argv[1:]
    folder = os.path.abspath(folder)
    os.makedirs(folder, exist_ok=True)
    with Computer(iso, folder) as computer:
        start = time.time()
        while time.time() - start < 240:
            time.sleep(1)
            computer.shot('start')
            if not is_dark(f'{folder}/start.png', 20):
                break
        else:
            raise SystemExit('Neither the installation nor the desktop was there after 4 minutes. See start.png.')
        print(f'The installation was there after {time.time() - start:.0f} seconds.')
        time.sleep(6)
        computer.shot('desktop')
        for step in steps:
            computer.step(step)


if __name__ == '__main__':
    main()
