#!/usr/bin/env python3
"""Measures what the resource saver saves: opens apps in a virtual computer, hides them, and compares the
memory, the processor time and the time until an app is back, with the saver off and with it on.

Usage: ./test-saver.py image.iso folder-for-the-results [levels...]
Levels are off, balanced, strong and low, which is balanced while memory runs low. Without a name, all of them
run, each after a new start of the desktop.
MEMORY=4096 is another size of the computer. Needs qemu-system-x86, ovmf and python3-pil.
./test-saver.py --check tries only the arithmetic, without a computer.
"""
import importlib.util
import json
import os
import shutil
import sys
import time

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('keep', f'{here}/test-keep.py')
keep = importlib.util.module_from_spec(spec)
spec.loader.exec_module(keep)

LEVELS = ['off', 'balanced', 'strong', 'low']
# Until everything that can sleep does: the time of the level, the look before it, and some seconds more.
SLEEPS_AFTER = {'off': 200, 'balanced': 200, 'strong': 70, 'low': 100}
MEASURES = 60
TARGET = 200
MEGABYTE = 1 << 20

# ---------- What runs inside ----------

# As the user of the desktop, with the variables that a program of the desktop has.
TERMINAL = '/usr/libexec/universal-os/terminal'
START = r'''
import os, pwd, subprocess, sys
number = int(subprocess.check_output(['pgrep', '-xo', 'labwc']))
owner = pwd.getpwuid(os.stat(f'/proc/{number}').st_uid)
folder = f'/run/user/{owner.pw_uid}'
display = next(name for name in sorted(os.listdir(folder)) if name.startswith('wayland-') and not name.endswith('.lock'))
values = dict(part.split('=', 1) for part in open(f'/proc/{number}/environ').read().split('\0') if '=' in part)
values |= {'WAYLAND_DISPLAY': display, 'XDG_RUNTIME_DIR': folder, 'HOME': owner.pw_dir, 'DBUS_SESSION_BUS_ADDRESS': f'unix:path={folder}/bus'}
def become():
    os.setsid(), os.initgroups(owner.pw_name, owner.pw_gid), os.setgid(owner.pw_gid), os.setuid(owner.pw_uid)
subprocess.Popen(sys.argv[1:], preexec_fn=become, env=values, cwd=owner.pw_dir, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
'''

# Everything that is compared. The groups are those that the bridge has made.
LOOK = r'''
import glob, json, os, time
def text(path):
    try:
        return open(path).read()
    except OSError:
        return ''
memory = {line.split(':')[0]: int(line.split()[1]) * 1024 for line in text('/proc/meminfo').splitlines()}
times = [int(part) for part in text('/proc/stat').splitlines()[0].split()[1:9]]
squeezed = text('/sys/block/zram0/mm_stat').split()
groups = {}
for path in glob.glob('/sys/fs/cgroup/user.slice/user-*.slice/user@*.service/app.slice/*.scope'):
    first = next(iter(text(f'{path}/cgroup.procs').split()), '')
    usage = next((int(line.split()[1]) for line in text(f'{path}/cpu.stat').splitlines() if line.startswith('usage_usec')), 0)
    groups[os.path.basename(path)] = {
        'program': text(f'/proc/{first}/comm').strip(), 'asleep': text(f'{path}/cgroup.freeze').strip() == '1',
        'memory': int(text(f'{path}/memory.current') or 0), 'swap': int(text(f'{path}/memory.swap.current') or 0), 'time': usage,
        'weight': int(text(f'{path}/cpu.weight') or 0), 'files': sorted(os.listdir(path)) if os.path.isdir(path) else [],
    }
print(json.dumps({'at': time.time(), 'free': memory['MemAvailable'], 'all': memory['MemTotal'], 'swap': memory['SwapTotal'] - memory['SwapFree'],
    'squeezed': int(squeezed[2]) if len(squeezed) > 2 else 0, 'busy': sum(times) - times[3] - times[4], 'ticks': os.sysconf('SC_CLK_TCK'), 'groups': groups}))
'''

# Takes memory until less than a quarter is free. It is locked, so the kernel cannot move it to zram.
TAKE = r'''
import ctypes, mmap, os, time
free = lambda: {line.split(':')[0]: int(line.split()[1]) for line in open('/proc/meminfo')}
ctypes.CDLL(None).mlockall(3)
kept = []
while free()['MemAvailable'] > free()['MemTotal'] * 0.18:
    kept.append(bytearray(os.urandom(1 << 20)) * 8)
time.sleep(3600)
'''

# From the wish to wake an app until the kernel lets it go on.
WAKE = r'''
import glob, json, os, socket, sys, time
paths = [path for path in glob.glob('/sys/fs/cgroup/user.slice/user-*.slice/user@*.service/app.slice/*.scope/cgroup.freeze') if open(path).read().strip() == '1']
door, app = sys.argv[1], sys.argv[2]
begin = time.monotonic()
socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM).sendto(f'wake-{app}'.encode(), door)
while time.monotonic() < begin + 5:
    awake = [path for path in paths if os.path.exists(path) and open(path).read().strip() == '0']
    if awake:
        print(json.dumps({'ms': (time.monotonic() - begin) * 1000, 'groups': len(awake)}))
        break
    time.sleep(0.001)
else:
    print(json.dumps({'ms': None, 'groups': 0}))
'''

# A page like most: large, and quiet once it is there. With BUSY=yes it works all the time, and then the
# browser stays awake.
PAGE = '''<!doctype html><title>Trial</title><body style="font:40px sans-serif;background:#246;color:#fff"><h1>A page</h1><p id="p"></p>
<script>const rows = Array.from({ length: 2e5 }, (_, i) => ({ i, text: 'row ' + i })); let n = 0;
if (location.search) setInterval(() => { n += rows.filter((row) => row.i % 7 === n % 7).length; }, 500); document.title = 'Trial ' + rows.length;</script>'''

# ---------- Arithmetic ----------


def compare(first, second):
    """What was used between two looks: seconds of the processor for each second, and memory at the end."""
    time_between = max(second['at'] - first['at'], 0.001)
    old = first['groups']
    apps = sum(max(0, group['time'] - old.get(name, {'time': 0})['time']) for name, group in second['groups'].items())
    return {
        'used': second['all'] - second['free'], 'swap': second['swap'], 'squeezed': second['squeezed'],
        'processor': (second['busy'] - first['busy']) / second['ticks'] / time_between * 100,
        'apps': apps / 1e6 / time_between * 100,
        'asleep': sorted(group['program'] for group in second['groups'].values() if group['asleep']),
        'awake': sorted(group['program'] for group in second['groups'].values() if not group['asleep']),
    }


def held(look):
    """The memory of all apps together: what is in the memory itself, and what was moved to zram."""
    return {key: sum(group[key] for group in look['groups'].values()) for key in ('memory', 'swap')}


def is_like(picture, other, most=0.03):
    """Whether two pictures of the screen show the same, except for a clock or a blinking line."""
    from PIL import Image, ImageChops

    one, two = (Image.open(path).convert('L').resize((160, 100)) for path in (picture, other))
    different = sum(ImageChops.difference(one, two).histogram()[25:])
    return different <= most * 160 * 100


def with_level(text, level):
    """The saved settings with another level. The higher number is the one that the page takes."""
    file = json.loads(text) if text.strip() else {'format': 1, 'number': 0, 'data': {}}
    # Always dark, or the pictures before and after differ when the sun rises in between.
    file['data'] |= {'appRest': level, 'wasWelcomed': True, 'theme': 'dark'}
    file['number'] = int(file.get('number', 0)) + 1000
    return json.dumps(file)


def table(results):
    rows = [
        ('Memory in use', lambda one: f'{one["used"] / MEGABYTE:.0f} MB'),
        ('Before, the same', lambda one: f'{one["before"] / MEGABYTE:.0f} MB'),
        ('Apps, before', lambda one: f'{one["hidden"]["memory"] / MEGABYTE:.0f} MB'),
        ('Apps, after', lambda one: f'{one["rested"]["memory"] / MEGABYTE:.0f} MB'),
        ('Moved to zram', lambda one: f'{one["swap"] / MEGABYTE:.0f} MB'),
        ('Its size there', lambda one: f'{one["squeezed"] / MEGABYTE:.0f} MB'),
        ('Processor, all', lambda one: f'{one["processor"]:.1f}%'),
        ('Processor, apps', lambda one: f'{one["apps"]:.2f}%'),
        ('Apps asleep', lambda one: str(len(one['asleep']))),
        ('Woken after', lambda one: '-' if one['woken'] is None else f'{one["woken"]:.0f} ms'),
        ('Seen after', lambda one: '-' if one['shown'] is None else f'{one["shown"]:.0f} ms'),
    ]
    names = list(results)
    lines = [f'{"":<17}' + ''.join(f'{name:>12}' for name in names)]
    lines += [f'{title:<17}' + ''.join(f'{tell(results[name]):>12}' for name in names) for title, tell in rows]
    return '\n'.join(lines)


# ---------- The steps ----------


class Machine(keep.Machine):
    """The live system, on a computer as small as the oldest ones that it is made for."""

    def __init__(self, work, pictures, iso):
        super().__init__(work, pictures, iso=iso)
        self.options[self.options.index('-m') + 1] = os.environ.get('MEMORY', '2048')

    def look(self):
        return json.loads(self.python(LOOK))


def wait_for_desktop(machine):
    machine.run('for i in $(seq 200); do systemctl is-active --quiet universal-os.service && pgrep -f type=renderer > /dev/null && exit; sleep 1; done; exit 1', 230)
    time.sleep(12)


def set_level(machine, level, home):
    """While the desktop is stopped, because it writes the file too."""
    file = f'{home}/.local/share/universal-os/desktop/settings.json'
    machine.run('systemctl stop universal-os.service', 90)
    frozen = machine.run("find /sys/fs/cgroup/user.slice -name cgroup.freeze -exec grep -slx 1 {} + 2> /dev/null || true").split()
    keep.check('no app stays asleep without the desktop', not frozen, frozen)
    machine.put(file, with_level(machine.run(f"cat '{file}' 2> /dev/null || true"), 'balanced' if level == 'low' else level).encode(), owner='live')
    machine.run('systemctl reset-failed universal-os.service; systemctl start universal-os.service')
    wait_for_desktop(machine)


def open_apps(machine):
    """Each one gets a moment, like from a person."""
    machine.put('/var/tmp/trial/page.html', PAGE.encode(), owner='live', mode='644')
    machine.put('/var/tmp/trial/picture.png', keep.base64.b64decode(keep.picture()), owner='live', mode='644')
    machine.run('chmod 755 /var/tmp/trial')
    programs = [
        ['/usr/libexec/universal-os/browser', 'file:///var/tmp/trial/page.html' + ('?busy' if os.environ.get('BUSY') else '')],
        *([f'/usr/bin/universal-os-{name}'] for name in ('writer', 'tables', 'slides', 'pdf')),
        ['/usr/libexec/universal-os/bridge', '--play', '/var/tmp/trial/picture.png'],
        [TERMINAL],
    ]
    for program in programs:
        if program[0].startswith('/') and not machine.run(f'[ -x {program[0]} ] && echo yes || true').strip():
            print(f'  not in this image: {program[0]}')
            continue
        machine.python(START, *program)
        time.sleep(8 if 'browser' in program[0] else 5)


def time_to_show(machine, reference):
    """From the keys that go back to the desktop of the apps until they are on the screen as before."""
    machine.keys('ctrl', 'alt', 'left')
    begin = time.monotonic()
    while time.monotonic() < begin + 15:
        # The picture is older than the answer, so the time before it was taken counts.
        taken = time.monotonic()
        machine.shot('now')
        if is_like(f'{machine.folder}/now.png', reference):
            return (taken - begin) * 1000
    return None


def measure(machine, level):
    open_apps(machine)
    reference = f'{machine.folder}/{level}-front.png'
    machine.shot(f'{level}-front')
    # Another desktop: nobody sees the apps any more. A fresh system has only one, so it is made.
    for keys in (('ctrl', 'alt', 'right'), ('ctrl', 'meta_l', 'd')):
        machine.keys(*keys)
        time.sleep(3)
        machine.shot(f'{level}-hidden')
        if not is_like(f'{machine.folder}/{level}-hidden.png', reference):
            break
    keep.check('the apps are hidden', not is_like(f'{machine.folder}/{level}-hidden.png', reference), f'see {level}-hidden.png')
    # The same computer before anything sleeps. Two computers are never quite alike.
    hidden = machine.look()
    if level == 'low':
        machine.put('/var/tmp/trial/take.py', TAKE.encode(), owner='root')
        machine.run('systemd-run --quiet --collect --unit=trial-take --property=LimitMEMLOCK=infinity --property=OOMScoreAdjust=-1000 python3 /var/tmp/trial/take.py')
    time.sleep(SLEEPS_AFTER[level])
    first = machine.look()
    time.sleep(MEASURES)
    second = machine.look()
    result = {**compare(first, second), 'before': hidden['all'] - hidden['free'], 'hidden': held(hidden), 'rested': held(second), 'woken': None, 'shown': None}
    print(f'  asleep: {", ".join(result["asleep"]) or "none"}; awake: {", ".join(result["awake"]) or "none"}')
    machine.shot(f'{level}-asleep')
    own = [group for name, group in second['groups'].items() if name.startswith('uos-app-')]
    keep.check('apps have groups of their own', len(own) >= 2, list(second['groups']))
    keep.check('the kernel counts the disk for them', all('io.stat' in group['files'] for group in own), own)
    if level == 'off':
        keep.check('nothing sleeps', not result['asleep'], result['asleep'])
    else:
        keep.check('apps sleep', bool(result['asleep']), result['awake'])
        door = machine.run('ls /run/user/*/universal-os/keys').strip()
        # The first program of the terminal is sometimes the shell in it.
        app = 'terminal' if {'terminal', 'bash'} & set(result['asleep']) else 'browser'
        result['woken'] = json.loads(machine.python(WAKE, door, app))['ms']
        keep.check(f'an app wakes in less than {TARGET} ms', result['woken'] is not None and result['woken'] < TARGET, result['woken'])
        # It has to sleep again, or the next number would be that of an app that is awake.
        time.sleep(SLEEPS_AFTER[level])
    if level == 'low':
        machine.run('systemctl stop trial-take.service')
    result['shown'] = time_to_show(machine, reference)
    machine.shot(f'{level}-back')
    keep.check('the apps are back', result['shown'] is not None, f'see {level}-back.png')
    return result


def try_arithmetic():
    group = {'program': 'foot', 'asleep': True, 'time': 3_000_000, 'files': [], 'memory': 40, 'swap': 2}
    first = {'at': 0, 'busy': 100, 'groups': {'a': {**group, 'time': 0}}}
    second = {'at': 60, 'busy': 700, 'ticks': 100, 'all': 2000, 'free': 500, 'swap': 9, 'squeezed': 3, 'groups': {'a': group, 'b': {**group, 'program': 'brave', 'asleep': False}}}
    found = compare(first, second)
    assert found == {'used': 1500, 'swap': 9, 'squeezed': 3, 'processor': 10.0, 'apps': 10.0, 'asleep': ['foot'], 'awake': ['brave']}, found
    assert held(second) == {'memory': 80, 'swap': 4}, held(second)
    file = json.loads(with_level('{"format":1,"number":7,"data":{"theme":"dark"},"unread":{"x":1}}', 'strong'))
    assert file == {'format': 1, 'number': 1007, 'data': {'theme': 'dark', 'appRest': 'strong', 'wasWelcomed': True}, 'unread': {'x': 1}}, file
    assert json.loads(with_level('', 'off'))['data'] == {'appRest': 'off', 'wasWelcomed': True, 'theme': 'dark'}
    result = {**found, 'before': 1600, 'hidden': held(second), 'rested': held(second), 'woken': None, 'shown': 140.4}
    lines = table({'off': result, 'strong': {**result, 'woken': 12.6}}).splitlines()
    assert lines[0].split() == ['off', 'strong'] and lines[-2].split() == ['Woken', 'after', '-', '13', 'ms'], lines
    for code in (START, LOOK, TAKE, WAKE):
        compile(code, 'inside', 'exec')
    print('The arithmetic is right.')


def main():
    if sys.argv[1:] == ['--check']:
        return try_arithmetic()
    levels = sys.argv[3:] or LEVELS
    if len(sys.argv) < 3 or not set(levels) <= set(LEVELS):
        raise SystemExit(__doc__)
    iso, results = (os.path.abspath(path) for path in sys.argv[1:3])
    work = os.environ.get('WORK', '/var/tmp/universal-os-saver')
    for folder in (work, results):
        os.makedirs(folder, exist_ok=True)
    shutil.copy('/usr/share/OVMF/OVMF_VARS_4M.ms.fd', f'{work}/vars.fd')
    with open(f'{work}/disk.raw', 'wb') as disk:
        disk.truncate(1 << 30)
    found = {}
    with Machine(work, results, iso) as machine:
        machine.wait_for_agent()
        wait_for_desktop(machine)
        home = machine.run('getent passwd live | cut -d: -f6').strip()
        for level in levels:
            keep.say(f'The saver is {level}')
            set_level(machine, level, home)
            found[level] = measure(machine, level)
    print('\n' + table(found))
    with open(f'{results}/saver.json', 'w') as out:
        json.dump(found, out, indent=2)
    if keep.bad:
        raise SystemExit(f'{len(keep.bad)} checks failed:\n' + '\n'.join(f'- {what}' for what in keep.bad))


if __name__ == '__main__':
    main()
