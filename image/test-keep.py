#!/usr/bin/env python3
"""Proves that an update loses nothing: installs the image of an earlier version on a virtual disk, fills it
like a person, updates it, goes back and forth, cuts the power in the middle, and compares after each step.

Usage: ./test-keep.py old.iso this.deb next.deb folder-for-the-results [parts...]
Parts are back, begins, unpacked, set-up, after, backup and reset. Each begins with the update, so they
can run on several computers at the same time. Without a name, all of them run.
Three more run only by name: base, base-cut and base-fails, the upgrade to the next Debian. See test-base.py.
The folder "site" in the folder for the results is what the update server of the computer shows, and
the program "publish" there puts a package into it: see .github/workflows/keep.yml.
Needs qemu-system-x86, ovmf and python3-pil.
"""
import base64
import glob
import http.server
import importlib.util
import io
import json
import os
import random
import re
import shutil
import socket
import struct
import subprocess
import sys
import textwrap
import threading
import time

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('screens', f'{here}/test-screens.py')
screens = importlib.util.module_from_spec(spec)
spec.loader.exec_module(screens)

spec = importlib.util.spec_from_file_location('base', f'{here}/test-base.py')
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)

PORT = 8141
SIZE = 20 << 30
OLD_PASSWORD, PASSWORD = 'first word 1', 'second word 2'
HOME = '/home/mona'
bad = []

# ---------- What runs inside ----------

# Listens on a port that only this trial has, and runs what comes as root. It reaches the system through
# the firmware tables of the virtual computer, so nothing on the disk is different from a real one.
AGENT = r'''
import json, os, subprocess, time
port = os.open('/dev/virtio-ports/uos.trial', os.O_RDWR)
rest = b''
while True:
    data = os.read(port, 65536)
    if not data:
        time.sleep(0.2)
        continue
    *lines, rest = (rest + data).split(b'\n')
    for line in lines:
        if not line.strip():
            continue
        job = json.loads(line)
        try:
            done = subprocess.run(['/bin/bash', '-c', job['run']], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                  stderr=subprocess.STDOUT, timeout=job['seconds'], env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C.UTF-8', 'HOME': '/root'})
            answer = {'code': done.returncode, 'text': done.stdout.decode(errors='replace')}
        except subprocess.TimeoutExpired:
            answer = {'code': 124, 'text': 'It took too long'}
        data = json.dumps({'number': job['number'], **answer}).encode() + b'\n'
        while data:
            data = data[os.write(port, data):]
'''

# Asks one of the helpers through its door, as the user of the desktop.
ASK = r'''
import json, os, socket, sys
door, request, user = sys.argv[1], sys.argv[2], int(sys.argv[3])
os.setgid(user), os.setuid(user)
line = socket.socket(socket.AF_UNIX)
line.connect(door)
line.sendall(request.encode() + b'\n')
for answer in line.makefile():
    if 'event' not in json.loads(answer):
        print(answer.strip())
        break
'''

# Everything that a person has made, and everything that a computer remembers about them.
LOOK = r'''
import hashlib, json, os, pwd, subprocess
home = '/home/mona'
def run(*words):
    done = subprocess.run(words, capture_output=True, text=True)
    return done.stdout.strip() if done.returncode == 0 else f'FAILED: {done.stderr.strip()}'
# Programs write these for themselves.
left_out = ('.cache', '.config/universal-os/shell', '.local/share/universal-os/desktop', '.local/state', '.config/pulse', '.config/dconf')
files = {}
for folder, names, found in os.walk(home):
    place = os.path.relpath(folder, home)
    names[:] = [name for name in names if os.path.normpath(os.path.join(place, name)) not in left_out]
    # A link to a folder that is there counts as a folder here, and one to nothing as a file.
    for name in [*found, *(name for name in names if os.path.islink(os.path.join(folder, name)))]:
        path = os.path.join(folder, name)
        short = os.path.normpath(os.path.join(place, name))
        about = os.lstat(path)
        if os.path.islink(path):
            what = os.readlink(path)
        elif os.path.isfile(path):
            what = hashlib.sha256(open(path, 'rb').read()).hexdigest()
        else:
            continue
        marks = {mark: os.getxattr(path, mark, follow_symlinks=False).decode(errors='replace') for mark in os.listxattr(path, follow_symlinks=False)}
        files[short] = [what, oct(about.st_mode), about.st_uid, int(about.st_mtime), marks]
def text(path):
    try:
        return open(path).read()
    except OSError as error:
        return f'MISSING: {error}'
shadow = [line.split(':')[1] for line in text('/etc/shadow').splitlines() if line.startswith('mona:')]
print(json.dumps({
    'files': files,
    'system': {
        'password': shadow, 'name': pwd.getpwnam('mona').pw_gecos,
        'groups': sorted(run('id', '-nG', 'mona').split()),
        'home': os.readlink('/proc/self/cwd') and run('findmnt', '-no', 'FSROOT', '/home'),
        'wi-fi': run('nmcli', '--show-secrets', '-g', '802-11-wireless.ssid,802-11-wireless-security.psk', 'connection', 'show', 'Home'),
        'keyboards': text('/etc/default/keyboard'), 'zone': os.path.realpath('/etc/localtime'),
        'computer': text('/etc/hostname'), 'bluetooth': text('/var/lib/bluetooth/00:11:22:33:44:55/AA:BB:CC:DD:EE:FF/info'),
        'linux app': run('runuser', '-u', 'mona', '--', 'flatpak', '--user', 'list', '--app', '--columns=application'),
    },
    'version': text('/usr/share/universal-os/version').strip(),
    'root': run('findmnt', '-no', 'FSROOT', '/'),
    'broken packages': run('dpkg', '--audit'),
}))
'''

# Speaks with the browser of the system through two pipes, as the bridge does.
BROWSE = r'''
import fcntl, json, os, subprocess, sys, time
os.setgroups([]), os.setgid(1000), os.setuid(1000)
commands, to = (fcntl.fcntl(end, fcntl.F_DUPFD, 20) for end in os.pipe())
back, answers = (fcntl.fcntl(end, fcntl.F_DUPFD, 20) for end in os.pipe())
def ends():
    os.dup2(commands, 3), os.dup2(answers, 4)
errors = open('/tmp/read/errors', 'wb')
browser = subprocess.Popen(
    ['/opt/brave.com/brave/brave', '--headless=new', '--remote-debugging-pipe', '--disable-gpu', '--no-first-run', '--password-store=basic',
     '--disable-background-networking', '--disable-component-update', '--disable-extensions', '--disable-breakpad',
     f'--user-data-dir={sys.argv[1]}', 'about:blank'],
    preexec_fn=ends, close_fds=False, stdin=subprocess.DEVNULL, stdout=errors, stderr=errors,
    env={'HOME': '/home/mona', 'XDG_RUNTIME_DIR': '/run/user/1000', 'PATH': '/usr/bin:/bin', 'LC_ALL': 'C.UTF-8'})
os.close(commands), os.close(answers)
os.set_blocking(back, False)
rest, number, end = b'', 0, time.time() + 100
def ask(method, session=None, **params):
    global rest, number
    number += 1
    message = {'id': number, 'method': method, 'params': params, **({'sessionId': session} if session else {})}
    data = json.dumps(message).encode() + b'\0'
    while data:
        data = data[os.write(to, data):]
    while time.time() < end:
        try:
            part = os.read(back, 1 << 20)
            if not part:
                break
            rest += part
        except BlockingIOError:
            time.sleep(0.05)
        while b'\0' in rest:
            line, rest = rest.split(b'\0', 1)
            answer = json.loads(line)
            if answer.get('id') == number:
                return answer.get('result', answer)
    print('No answer to', method, open('/tmp/read/errors', errors='replace').read()[-2000:])
    sys.exit()
target = ask('Target.createTarget', url='file:///tmp/read/empty.html')['targetId']
session = ask('Target.attachToTarget', targetId=target, flatten=True)['sessionId']
while ask('Runtime.evaluate', session, expression='document.title', returnByValue=True)['result'].get('value') != 'Empty' and time.time() < end:
    time.sleep(0.2)
answer = ask('Runtime.evaluate', session, expression=open('/tmp/read/code.js').read(), returnByValue=True)
print('RESULT ' + json.dumps(answer['result'].get('value', str(answer))))
sys.stdout.flush()
time.sleep(1)
ask('Browser.close')
try:
    browser.wait(20)
except subprocess.TimeoutExpired:
    browser.kill()
'''


def service():
    code = base64.b64encode(AGENT.encode()).decode()
    unit = textwrap.dedent(f'''\
        [Unit]
        Description=Trial
        DefaultDependencies=no
        [Service]
        ExecStart=/usr/bin/python3 -c "exec(__import__('base64').b64decode('{code}'))"
        Restart=always
        RestartSec=1
        ''')
    wants = '[Unit]\nWants=trial.service\n'
    names = [('systemd.extra-unit.trial.service', unit), ('systemd.unit-dropin.sysinit.target', wants)]
    return [f'io.systemd.credential.binary:{name}={base64.b64encode(text.encode()).decode()}' for name, text in names]


# ---------- The computer ----------


class Machine(screens.Computer):
    """The computer of test-screens.py with a disk that lasts, and a way to run programs inside."""

    def __init__(self, work, pictures, iso=None, log=None):
        super().__init__(iso or '/dev/null', pictures)
        disk = f'{work}/disk.raw'
        options = iter(self.options)
        kept = []
        for option in options:
            if (option == '-drive' and not iso) or (option == '-device' and not iso) or option == '-serial':
                value = next(options)
                if 'id=c' in value or 'drive=c' in value or option == '-serial':
                    continue
                kept += [option, value]
            elif option == '-m':
                kept += ['-m', '3072']
                next(options)
            else:
                kept.append(option)
        kept = [option.replace(f'{self.work}/vars.fd', f'{work}/vars.fd') for option in kept]
        file = f'driver=file,filename={disk},cache.no-flush=off'
        if log:
            # Writes down in which order the disk gets what, and when it has to be safe.
            open(log, 'w').close()
            node = f'driver=blklogwrites,node-name=disk,log-super-update-interval=1,file.driver=raw,file.file.driver=file,file.file.filename={disk},log.driver=file,log.filename={log}'
        else:
            node = f'driver=raw,node-name=disk,file.driver=file,file.filename={disk}'
        kept += ['-blockdev', node, '-device', 'virtio-blk-pci,drive=disk,bootindex=2,serial=trial']
        kept += ['-device', 'virtio-serial-pci', '-chardev', f'socket,id=trial,path={self.work}/trial,server=on,wait=off',
                 '-device', 'virtserialport,chardev=trial,name=uos.trial', '-serial', f'file:{pictures}/serial.txt']
        for at, text in enumerate(service()):
            with open(f'{self.work}/smbios{at}', 'w') as out:
                out.write(text)
            kept += ['-smbios', f'type=11,path={self.work}/smbios{at}']
        self.options = kept
        self.number = 0
        self.line = None

    def __enter__(self):
        super().__enter__()
        self.connect()
        return self

    def __exit__(self, *_):
        if self.process.poll() is None:
            self.process.kill()
        self.process.wait(30)
        shutil.rmtree(self.work, ignore_errors=True)

    def connect(self):
        self.line = socket.socket(socket.AF_UNIX)
        self.line.connect(f'{self.work}/trial')
        self.rest = b''

    def run(self, command, seconds=60, may_fail=False):
        self.number += 1
        self.line.sendall(json.dumps({'number': self.number, 'run': command, 'seconds': seconds}).encode() + b'\n')
        self.line.settimeout(seconds + 30)
        while True:
            while b'\n' not in self.rest:
                self.rest += self.line.recv(1 << 20)
            line, self.rest = self.rest.split(b'\n', 1)
            try:
                answer = json.loads(line)
            except ValueError:
                continue
            if answer['number'] == self.number:
                break
        if answer['code'] and not may_fail:
            raise RuntimeError(f'{command[:300]}\n{answer["text"][-3000:]}')
        return answer['text']

    def wait_for_agent(self, seconds=240):
        end = time.time() + seconds
        while time.time() < end:
            try:
                return self.run('true', 5)
            except OSError:
                time.sleep(1)
        self.shot('no-answer')
        raise RuntimeError('The computer did not start. See no-answer.png and serial.txt')

    def python(self, code, *words, seconds=120):
        code = base64.b64encode(code.encode()).decode()
        words = ' '.join("'" + word.replace("'", "'\\''") + "'" for word in words)
        return self.run(f'python3 -c "exec(__import__(\'base64\').b64decode(\'{code}\'))" {words}', seconds)

    def put(self, path, data, owner='mona', mode='600'):
        folder = os.path.dirname(path)
        self.run(f"install -d -o {owner} -g {owner} '{folder}'; : > '{path}'")
        text = base64.b64encode(data).decode()
        for at in range(0, len(text), 60000):
            self.run(f"echo '{text[at:at + 60000]}' | base64 -d >> '{path}'")
        self.run(f"chown {owner}:{owner} '{path}'; chmod {mode} '{path}'")

    def keeper(self, ask, **more):
        answer = json.loads(self.python(ASK, '/run/universal-os-keeper.sock', json.dumps({'ask': ask, **more}), '1000', seconds=300))
        if 'error' in answer:
            raise RuntimeError(f'{ask}: {answer["error"]}')
        return answer['answer']

    def as_user(self, command, seconds=300):
        return self.run(f"cd {HOME}; runuser -u mona -- env HOME={HOME} XDG_RUNTIME_DIR=/run/user/1000 bash -c {json.dumps(command)}", seconds)


# ---------- The steps ----------


def say(text):
    print(f'\n{time.strftime("%H:%M:%S")} {text}', flush=True)


def check(what, is_good, detail=''):
    print(f'  {"ok     " if is_good else "NOT OK "} {what}{"" if is_good else f": {detail}"}', flush=True)
    if not is_good:
        bad.append(what)


def install(machine):
    machine.wait_for_agent()
    machine.run('for i in $(seq 60); do [ -S /run/universal-os-installer.sock ] && exit; sleep 1; done; exit 1', 70)
    user = machine.run('id -u live').strip()
    door = '/run/universal-os-installer.sock'
    disk = next(disk for disk in json.loads(machine.python(ASK, door, '{"ask":"disks"}', user))['answer'] if disk['size'] == SIZE)
    request = {
        'ask': 'start', **{key: disk[key] for key in ('size', 'state', 'removable')}, 'disk': disk['id'], 'mode': 'whole', 'confirmed': True,
        'name': 'Mona Adel', 'user': 'mona', 'password': OLD_PASSWORD, 'encrypt': False, 'zone': 'Africa/Cairo',
        'layouts': ['us', 'ara'], 'language': 'en', 'region': 'EG', 'host': 'mona-laptop',
    }
    answer = json.loads(machine.python(ASK, door, json.dumps(request), user, seconds=1500))
    print(answer)
    if 'error' in answer:
        raise RuntimeError(answer['error'])
    machine.run('sync')


def is_whole(state):
    return state['root'] == '/@' and not state['broken packages']


def wait_for_desktop(machine, name, password=PASSWORD):
    """Until the page has asked for the user, and the screen is unlocked like a person would do it."""
    machine.wait_for_agent()
    machine.run('for i in $(seq 200); do systemctl is-active --quiet universal-os.service && pgrep -f type=renderer > /dev/null && exit; sleep 1; done; exit 1', 230)
    time.sleep(12)
    if machine.run('[ -e /run/universal-os/locked ] && echo yes || true').strip():
        machine.shot(f'{name}-locked')
        machine.step(f'type:{password}')
        machine.step('key:ret')
        time.sleep(5)
        if machine.run('[ -e /run/universal-os/locked ] && echo yes || true').strip():
            # The first version had a letter in the field already, which nobody had typed.
            is_first = machine.run('dpkg --compare-versions "$(cat /usr/share/universal-os/version)" lt 0.2.0 && echo yes || true').strip()
            machine.shot(f'{name}-not-yet')
            check('the password opens the screen at once', is_first, f'see {name}-not-yet.png')
            machine.step(f'type:{password}')
            machine.step('key:ret')
            time.sleep(5)
        check('the password opens the screen', not machine.run('[ -e /run/universal-os/locked ] && echo yes || true').strip())
    machine.shot(name)
    check('the desktop is there', not screens.is_dark(f'{machine.folder}/{name}.png'), f'see {name}.png')


def restart(machine, name, password=PASSWORD):
    before = machine.run('cat /proc/sys/kernel/random/boot_id')
    machine.run('systemd-run --on-active=1 systemctl reboot', may_fail=True)
    end = time.time() + 300
    while time.time() < end:
        time.sleep(3)
        try:
            if machine.run('cat /proc/sys/kernel/random/boot_id', 5) != before:
                return wait_for_desktop(machine, name, password)
        except OSError:
            pass
    raise RuntimeError('The computer did not start again')


def browse(machine, profile, code):
    """Runs JavaScript in an empty local page, with the browser of the system and one of its profiles. All
    local pages share one storage."""
    machine.put('/tmp/read/empty.html', b'<!doctype html><title>Empty</title>', mode='644')
    machine.put('/tmp/read/code.js', code.encode())
    out = machine.python(BROWSE, profile, seconds=150)
    if 'RESULT ' not in out:
        raise RuntimeError(f'The browser did not answer: {out[-3000:]}')
    return json.loads(out.split('RESULT ', 1)[1].splitlines()[0])


def read_page(machine):
    """What the page has in the storage of its browser. A copy, so the desktop goes on."""
    time.sleep(8)
    machine.run(f'rm -rf /tmp/copy; cp -a {HOME}/.config/universal-os/shell /tmp/copy; rm -f /tmp/copy/Singleton*')
    all_keys = json.loads(browse(machine, '/tmp/copy', 'JSON.stringify({ ...localStorage })'))
    return json.loads(all_keys['universal-os']), all_keys.get('universal-os-wallpaper')


def write_page(machine, change, name='filled'):
    """Changes what the page keeps. `change` is JavaScript."""
    machine.run('systemctl stop universal-os.service', 90)
    answer = browse(machine, f'{HOME}/.config/universal-os/shell', f'{change}; "written"')
    assert answer == 'written', answer
    machine.run('systemctl reset-failed universal-os.service; systemctl start universal-os.service')
    wait_for_desktop(machine, name)


def picture():
    from PIL import Image, ImageDraw

    image = Image.new('RGB', (1280, 800), (20, 60, 120))
    draw = ImageDraw.Draw(image)
    for at in range(0, 1280, 40):
        draw.ellipse((at, 300 + at // 8, at + 200, 500 + at // 8), fill=(200, at % 255, 90))
    out = io.BytesIO()
    image.save(out, 'JPEG', quality=88)
    return base64.b64encode(out.getvalue()).decode()


def fill(machine):
    state = json.loads(open(f'{here}/../tests/states/2026-12-25-79029f6.json', encoding='utf-8').read())
    wallpaper = f'data:image/jpeg;base64,{picture()}'
    text = base64.b64encode(json.dumps(state).encode()).decode()
    write_page(machine, f'''
      localStorage.setItem('universal-os', decodeURIComponent(escape(atob('{text}'))));
      localStorage.setItem('universal-os-wallpaper', '{wallpaper}');''')
    documents = {
        'Desktop/Notes.txt': 'On the desktop\n', 'Desktop/قائمة.txt': 'خبز وحليب\n', 'Documents/Plan.md': '# Plan\n' * 500,
        'Documents/Work/Report.txt': 'x' * 300000, '.config/universal-os/mail/accounts.json': json.dumps([{'id': 'a', 'address': 'mona@example.org', 'password': 'not real'}]),
        '.config/autostart/mine.desktop': '[Desktop Entry]\nType=Application\nName=Mine\nExec=true\n',
        '.local/share/applications/app-example.org.desktop': '[Desktop Entry]\nType=Application\nName=Example\nExec=true\n',
        '.config/BraveSoftware/Brave-Browser/Default/Bookmarks': json.dumps({'roots': {'bookmark_bar': {'children': [{'name': 'Mine'}]}}}),
        '.config/BraveSoftware/app-example.org/Default/Preferences': '{"signed":"in"}',
        '.local/share/universal-os/windows/tool/wine/drive_c/data.ini': '[tool]\nused=yes\n',
        '.config/universal-os/servers/servers.json': json.dumps({'last': 2000001, 'servers': [{'id': 2000001, 'name': 'Films', 'keep': False, 'auto': False,
                                                                                               'address': {'kind': 'smb', 'host': 'nas.example.org', 'path': 'films'}}]}),
        '.local/share/universal-os/contacts.vcf': 'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Lina\r\nEND:VCARD\r\n',
        '.config/universal-os/accounts/accounts.json': json.dumps([{'id': 'mona on dav.invalid', 'kind': 'other', 'user': 'mona', 'password': 'not real', 'uses': ['calendar'], 'calendar': {'server': 'https://dav.invalid/', 'homes': []}}]),
        '.local/share/universal-os/sync/' + 'a' * 24 + '/' + 'b' * 24 + '.json': json.dumps({'what': 'calendar', 'url': 'https://dav.invalid/c/', 'name': 'Home', 'items': {'/c/1.ics': {'mark': None, 'text': 'BEGIN:VCALENDAR', 'change': 'put', 'turn': 1}}}),
        '.local/share/universal-os/notes/1f.webp': 'a picture in a note',
        '.local/share/universal-os/originals/2f.jpg': 'a picture before it was changed',
        '.local/share/universal-os/drawing/7/1-1.png': 'a layer of a drawing',
        '.local/share/fonts/Mine.ttf': 'a font',
        '.local/share/universal-os/opened.json': json.dumps({'files': [[f'{HOME}/Documents/Plan.md', 1798000000000]], 'since': 0}),
    }
    for path, content in documents.items():
        machine.put(f'{HOME}/{path}', content.encode(), mode='600' if 'accounts' in path or 'servers' in path else '644')
    machine.run(f'chown -R mona:mona {HOME}')
    machine.as_user("python3 -c \"import os; os.setxattr('Documents/Plan.md', 'user.xdg.tags', b'Red,Work')\"")
    print(machine.as_user('flatpak --user remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo && '
                          'flatpak --user install --noninteractive flathub org.vim.Vim 2>&1 | tail -n 3; mkdir -p .var/app/org.vim.Vim/data; echo mine > .var/app/org.vim.Vim/data/notes', 1200))
    machine.run("nmcli connection add type wifi ifname '*' con-name Home ssid Home wifi-sec.key-mgmt wpa-psk wifi-sec.psk 'a long secret'")
    machine.run('timedatectl set-timezone Asia/Tokyo')
    machine.run("install -d -m 700 /var/lib/bluetooth/00:11:22:33:44:55/AA:BB:CC:DD:EE:FF; printf '[General]\\nName=Mouse\\n[LinkKey]\\nKey=00\\n' > /var/lib/bluetooth/00:11:22:33:44:55/AA:BB:CC:DD:EE:FF/info")
    machine.keeper('password', old=OLD_PASSWORD, new=PASSWORD)


def look(machine):
    state = json.loads(machine.python(LOOK))
    state['page'], state['wallpaper'] = read_page(machine)
    return state


def is_kept(key, before, now):
    """Newer versions may know more about a thing, such as the number of a reminder."""
    # Screenshots have a folder of their own now. A message says so, with a button for the old place.
    if key == 'captureTo' and now == 'folder':
        return before in ('desktop', 'documents', 'pictures', 'folder')
    # Programs from elsewhere are listed as long as they are there. Older versions did not list them.
    if key == 'installed' and isinstance(now, list):
        before, now = ([app for app in apps if not app.startswith('entry-')] for apps in (before, now))
    if key == 'liveApps' and isinstance(now, dict):
        before = {app: about for app, about in before.items() if not app.startswith('entry-')}
    if isinstance(before, list) and isinstance(now, list):
        return len(before) == len(now) and all(is_kept('', one, other) for one, other in zip(before, now))
    if isinstance(before, dict) and isinstance(now, dict):
        return all(name in now and is_kept('', value, now[name]) for name, value in before.items())
    return before == now


def differences(before, now):
    """Nothing may be missing, and nothing that a person made may be different. New files may come."""
    found = []
    for path, about in before['files'].items():
        # It counts the starts of the browser, and goes when one went well.
        if path == '.config/universal-os/shell.starts':
            continue
        if path not in now['files']:
            found.append(f'{path} is gone')
        # The desktop goes on using these itself.
        elif about != now['files'][path] and not re.match(r'\.(local/share/flatpak/|config/(BraveSoftware|universal-os/(input|displays|lock-picture)|gtk|xsettings))', path):
            found.append(f'{path} was {about}, and is {now["files"][path]}')
    for part in ('system', 'page'):
        for key, value in before[part].items():
            if key != 'saved' and not is_kept(key, value, now[part].get(key)):
                found.append(f'{part}, {key} was {value!r}, and is {now[part].get(key)!r}')
    if before['wallpaper'] != now['wallpaper']:
        found.append('the wallpaper is another one')
    return found


def compare(what, before, now, version=None):
    lost = differences(before, now)
    check(f'{what}: nothing is lost ({len(before["files"])} files, {len(before["page"])} settings and lists)', not lost, '; '.join(lost)[:3000])
    check(f'{what}: the system is whole', is_whole(now), f'{now["root"]} {now["broken packages"]}')
    if version:
        check(f'{what}: it is version {version}', now['version'] == version, now['version'])


def wait_for_update(machine, seconds=1500):
    """How the update that runs ended."""
    end = time.time() + seconds
    while time.time() < end:
        time.sleep(3)
        state = machine.keeper('updates')
        if not state['running']:
            return state
    raise RuntimeError('The update did not end')


def update(machine, name, version):
    machine.keeper('update')
    time.sleep(3)
    state = wait_for_update(machine)
    print({key: value for key, value in state.items() if key != 'history'})
    check(f'{name}: it is installed', not state['error'] and not state['missed'], f'{state["error"]} {state["missed"]}')
    check(f'{name}: the files are the new ones', machine.run('cat /usr/share/universal-os/version').strip() == version)
    # The old desktop goes on with the new helpers until the restart.
    check(f'{name}: the desktop still runs, and a restart is asked for', state['restart'] is True)
    check(f'{name}: the old desktop gets answers', machine.keeper('state')['user'] == 'mona')
    machine.keeper('lock')
    machine.keeper('unlock', password=PASSWORD)
    machine.shot(f'{name}-before-restart')


# ---------- A program from a file ----------

# With a part from Debian, a server of its own like many makers add, and settings beside the program.
TRIAL = r'''
set -eu
mkdir -p /tmp/trial/DEBIAN /tmp/trial/opt/uos-trial /tmp/trial/usr/share/applications /tmp/trial/etc/apt/sources.list.d
printf '#!/bin/sh\necho hi\n' > /tmp/trial/opt/uos-trial/run; chmod 755 /tmp/trial/opt/uos-trial/run
printf '[Desktop Entry]\nType=Application\nName=Trial\nExec=/opt/uos-trial/run\n' > /tmp/trial/usr/share/applications/uos-trial.desktop
echo 'deb https://nothing.invalid/ trial main' > /tmp/trial/etc/apt/sources.list.d/uos-trial.list
for version in 1.0 1.1; do
  printf 'Package: uos-trial\nVersion: %s\nArchitecture: amd64\nDepends: hello\nMaintainer: Trial <trial@example.org>\nDescription: A trial\n' $version > /tmp/trial/DEBIAN/control
  dpkg-deb --root-owner-group --build /tmp/trial /home/mona/Downloads/trial-$version.deb
done
printf 'Package: uos-broken\nVersion: 1\nArchitecture: amd64\nDepends: uos-no-such-part\nMaintainer: Trial <trial@example.org>\nDescription: A trial\n' > /tmp/trial/DEBIAN/control
dpkg-deb --root-owner-group --build /tmp/trial /home/mona/Downloads/broken.deb
chown mona:mona /home/mona/Downloads/*.deb
rm -r /tmp/trial
'''


def wait_for_package(machine, seconds=600):
    end = time.time() + seconds
    while time.time() < end:
        time.sleep(2)
        state = machine.keeper('browsers')
        if not state['running']:
            return state['error']
    return 'It took too long'


def packages(machine):
    """Opening a .deb installs it, and the Store takes it away again with all that came along."""
    machine.run("install -d -o mona -g mona /home/mona/Downloads")
    machine.python(f"import subprocess; subprocess.run(['bash', '-c', {TRIAL!r}], check=True)")
    folder = f'{HOME}/Downloads'
    here = lambda name: machine.run(f"dpkg-query --show --showformat='${{db:Status-Status}} ${{Version}}' {name}", may_fail=True).strip()

    def add(file, password=PASSWORD, other=None):
        name = machine.run(f"sha256sum '{folder}/{other or file}'").split()[0]
        try:
            machine.keeper('add-package', path=f'{folder}/{file}', sum=name, password=password)
        except RuntimeError as error:
            return str(error)
        return wait_for_package(machine)

    check('a package asks for the right password', 'password' in str(add('trial-1.0.deb', 'wrong')).lower() and not here('uos-trial').startswith('installed'))
    check('only the file that was shown is installed', 'changed' in str(add('trial-1.0.deb', other='trial-1.1.deb')))
    problem = add('broken.deb')
    check('a package without its parts says which', 'uos-no-such-part' in str(problem) and not here('uos-broken').startswith('installed'), problem)
    for version in ('1.0', '1.1'):
        problem = add(f'trial-{version}.deb')
        check(f'version {version} of a package is installed', not problem and here('uos-trial') == f'installed {version}', f'{problem} {here("uos-trial")}')
    check('its part came along', here('hello').startswith('installed'), here('hello'))
    check('its app is there', machine.run('cat /usr/share/applications/uos-trial.desktop', may_fail=True).startswith('[Desktop Entry]'))
    check('its server stops no updates', not machine.run('ls /etc/apt/sources.list.d | grep uos-trial || true').strip())
    try:
        machine.keeper('remove-package', package='bash')
        check('nothing else can be removed', False)
    except RuntimeError as error:
        check('nothing else can be removed', 'installed' in str(error), error)
    machine.keeper('remove-package', package='uos-trial')
    problem = wait_for_package(machine)
    left = machine.run('ls -d /opt/uos-trial /usr/share/applications/uos-trial.desktop /var/lib/universal-os/package/new.deb 2> /dev/null || true').strip()
    check('a package is removed with all that came along', not problem and not left and not any(here(name).startswith('installed') for name in ('uos-trial', 'hello')), f'{problem} {left} {here("uos-trial")} {here("hello")}')
    check('the system is whole', not machine.run('dpkg --audit').strip())
    machine.run(f'rm {folder}/*.deb')


# ---------- A power cut ----------

FLUSH, FUA, DISCARD = 1, 2, 4


def replay(base, log, target, seed):
    """Makes the disk as a power cut can leave it: all that was written before the last flush, and only a
    part of what came after it, in any order. The log is the one of the Linux target "log-writes"."""
    shutil.copyfile(base, target) if os.name == 'nt' else subprocess.run(['cp', '--sparse=always', base, target], check=True)
    entries = []
    with open(log, 'rb') as file:
        magic, _, count, sector = struct.unpack('<QQQI', file.read(28))
        assert magic == 0x6A736677736872, 'This is not a log'
        place = sector
        for _ in range(count):
            file.seek(place)
            head = file.read(32)
            if len(head) < 32:
                break
            at, sectors, flags, _ = struct.unpack('<QQQQ', head)
            entries.append((at * sector, sectors * sector, flags, place + sector))
            place += sector + (0 if flags & DISCARD else sectors * sector)
        last = max((at for at, entry in enumerate(entries) if entry[2] & FLUSH), default=0)
        chance = random.Random(seed)
        lost = 0
        with open(target, 'r+b') as disk:
            for at, (start, size, flags, data) in enumerate(entries):
                if flags & DISCARD or not size:
                    continue
                if at > last and not flags & FUA and chance.random() < 0.5:
                    lost += 1
                    continue
                file.seek(data)
                disk.seek(start)
                disk.write(file.read(size))
    print(f'  {len(entries)} writes, {len(entries) - 1 - last} of them after the last flush, {lost} of those are lost')


def take_updated(work):
    shutil.copyfile(f'{work}/updated.fd', f'{work}/vars.fd')
    subprocess.run(['cp', '--sparse=always', f'{work}/updated.raw', f'{work}/disk.raw'], check=True)


# When the power goes.
MOMENTS = {
    'begins': ('when it begins', lambda state: state['step'] == 'install'),
    'unpacked': ('while files are unpacked', lambda state: state['step'] == 'install' and (state['percent'] or 0) >= 20),
    'set-up': ('while packages are set up', lambda state: state['step'] == 'install' and (state['percent'] or 0) >= 60),
    'after': ('right after it', lambda state: not state['running'] and state['restart']),
}
PARTS = ['back', *MOMENTS, 'backup', 'reset']


def cut_power(work, pictures, name, is_moment, before, versions):
    """Starts an update, takes the power away at a moment, and starts again."""
    say(f'The power goes: {name}')
    take_updated(work)
    log = f'{work}/writes.log'
    short = re.sub('[^a-z]+', '-', name)
    with Machine(work, pictures, log=log) as machine:
        wait_for_desktop(machine, f'{short}-1')
        machine.keeper('update')
        end = time.time() + 900
        while time.time() < end:
            state = machine.keeper('updates')
            if is_moment(state):
                break
            time.sleep(0.3)
        else:
            raise RuntimeError(f'The moment never came: {state}')
        print({key: state.get(key) for key in ('step', 'percent', 'running')})
        machine.process.kill()
    replay(f'{work}/updated.raw', log, f'{work}/disk.raw', name)
    os.remove(log)
    with Machine(work, pictures) as machine:
        wait_for_desktop(machine, f'{short}-2')
        machine.run('for i in $(seq 60); do [ -e /boot/universal-os/trial ] || exit 0; sleep 2; done; exit 1', 150)
        machine.run('for i in $(seq 60); do systemctl is-active --quiet universal-os-drivers.service universal-os-update.service || exit 0; sleep 2; done', 150)
        now = look(machine)
        compare(name, before, now)
        check(f'{name}: it is one of the two versions', now['version'] in versions, now['version'])
        state = machine.keeper('updates')
        print('  the user reads:', (state.get('undone') or {}).get('text'))
        if now['version'] != versions[1]:
            update(machine, f'{short}-again', versions[1])
            restart(machine, f'{short}-3')
            compare(f'{name}, and the update again', before, look(machine), versions[1])


def back_up(work, pictures):
    """Makes a backup on a USB disk with keyboard and mouse, as a person would do it."""
    say('A backup on a USB disk')
    take_updated(work)
    with open(f'{work}/usb.raw', 'wb') as disk:
        disk.truncate(8 << 30)
    subprocess.run(['mkfs.exfat', '-L', 'Blue', f'{work}/usb.raw'], check=True, stdout=subprocess.DEVNULL)
    machine = Machine(work, pictures)
    machine.options += ['-drive', f'file={work}/usb.raw,format=raw,if=none,id=u', '-device', 'usb-storage,drive=u,removable=on']
    with machine:
        wait_for_desktop(machine, 'backup-0')
        # The dock is part of what decides where the window is.
        write_page(machine, '''
          const all = JSON.parse(localStorage.getItem('universal-os'));
          localStorage.setItem('universal-os', JSON.stringify({ ...all, dockHide: false }));''', 'backup-1')
        before = look(machine)
        # Search, "Backup", "Use…", a password two times.
        steps = ['click:1076,14', 'wait:2', 'type:Backup', 'wait:2', 'shot:backup-2', 'key:ret', 'wait:4', 'shot:backup-3', 'click:1066,368', 'wait:4',
                 'shot:backup-4', 'type:blue sky', 'key:tab', 'type:blue sky', 'shot:backup-5', 'key:ret', 'wait:8', 'shot:backup-6']
        for step in steps:
            machine.step(step)
        machine.run(f'for i in $(seq 300); do grep -q last {HOME}/.local/state/universal-os/backup.json && exit; sleep 1; done; exit 1', 330)
        time.sleep(5)
        machine.shot('backup-7')
        place = machine.run("find /media /run/media /mnt -maxdepth 5 -type d -path '*Universal OS Backups/*/data' 2> /dev/null", may_fail=True).strip()
        check('the backup is on the disk', place.endswith('/data'), place)
        restic = f"cd /tmp; RESTIC_PASSWORD='blue sky' restic --no-cache -r '{place}'"
        names = machine.run(f'{restic} ls latest', 120)
        wanted = ['Documents/Plan.md', 'Desktop/قائمة.txt', '.config/universal-os/mail/accounts.json', '.local/share/universal-os/desktop/notes.json', '.var/app/org.vim.Vim/data/notes']
        check('what a person has made is in it', all(f'/{name}\n' in names for name in wanted), names[-2000:])
        check('it is encrypted', machine.run(f"cd /tmp; RESTIC_PASSWORD=wrong restic --no-cache -r '{place}' ls latest > /dev/null 2>&1 || echo closed", 60).strip() == 'closed')
        check('the content is right', machine.run(f'{restic} dump latest /Documents/Plan.md | cmp - {HOME}/Documents/Plan.md && echo same', 60).strip() == 'same')

        say('Things get lost, and everything is brought back')
        machine.as_user('rm Documents/Plan.md .config/universal-os/mail/accounts.json .var/app/org.vim.Vim/data/notes; echo broken > Documents/Work/Report.txt')
        machine.move(880, 500)
        for _ in range(60):
            machine.press(True, 'wheel-down')
            machine.press(False, 'wheel-down')
        # "Restore…", the backup of this computer, the newest version.
        for step in ['wait:1', 'shot:backup-8', 'click:1055,118', 'wait:4', 'shot:backup-9', 'click:701,477', 'wait:10', 'shot:backup-10', 'click:702,521', 'wait:2']:
            machine.step(step)
        machine.run(f'for i in $(seq 200); do [ -e {HOME}/.local/share/universal-os/bringing/ready ] && exit; sleep 1; done; exit 1', 230)
        time.sleep(3)
        machine.shot('backup-11')
        check('the files are back at once', machine.run(f'cat {HOME}/Documents/Plan.md | wc -l').strip() == '500' and 'broken' not in machine.run(f'head -c 100 {HOME}/Documents/Work/Report.txt'))
        restart(machine, 'backup-12')
        compare('after restoring everything', before, look(machine))
    os.remove(f'{work}/usb.raw')


def start_again(work, pictures):
    """Resets the computer with the files, takes it back, and then without them."""
    say('The computer is reset')
    take_updated(work)
    with Machine(work, pictures) as machine:
        wait_for_desktop(machine, 'reset-1')
        write_page(machine, '''
          const all = JSON.parse(localStorage.getItem('universal-os'));
          all.playlists = [{ id: 1, name: 'Road', songs: [{ path: 'Music/a.mp3', name: 'A', artist: '', seconds: 9, size: 9 }] }];
          all.automations = [{ id: 7, name: 'Tea', look: 'cup', color: '#30b158', steps: [{ do: 'wait', seconds: 9 }], when: { on: 'hand' } }];
          localStorage.setItem('universal-os', JSON.stringify(all));''', 'reset-1b')
        before = look(machine)
        is_hidden = lambda path: path.startswith('.')
        made = {path: about for path, about in before['files'].items() if not is_hidden(path)}
        machine.keeper('start-over', what='settings', password=PASSWORD)
        restart(machine, 'reset-2')
        now = look(machine)
        gone = [path for path, about in made.items() if now['files'].get(path) != about]
        check(f'after a reset the {len(made)} files are there', made and not gone, gone)
        check('notes, reminders, events, playlists and automations too', all(now['page'].get(key) == before['page'][key] for key in ('notes', 'reminders', 'events', 'playlists', 'automations') if key in before['page']))
        check('the settings are new', now['page'].get('dock') != before['page'].get('dock') or now['wallpaper'] != before['wallpaper'])
        servers = '.config/universal-os/servers/servers.json'
        check('saved servers are there', now['files'].get(servers) == before['files'][servers])
        own = ['.local/share/universal-os/contacts.vcf', '.local/share/universal-os/sync/' + 'a' * 24 + '/' + 'b' * 24 + '.json', '.local/share/universal-os/notes/1f.webp', '.local/share/universal-os/originals/2f.jpg', '.local/share/universal-os/drawing/7/1-1.png', '.local/share/fonts/Mine.ttf']
        check('contacts, pictures in notes and own fonts are there', all(now['files'].get(path) == before['files'][path] for path in own))
        check('accounts and apps are put aside', '.config/universal-os/mail/accounts.json' not in now['files'] and 'org.vim.Vim' not in now['system']['linux app'])
        check('it can be taken back', machine.keeper('start-over-state')['undo'])
        machine.put(f'{HOME}/Documents/New.txt', b'new\n', mode='644')
        machine.keeper('start-over', what='undo', password=PASSWORD)
        restart(machine, 'reset-3')
        now = look(machine)
        compare('after taking the reset back', before, now)
        check('a file from after the reset is there', 'Documents/New.txt' in now['files'])
        machine.keeper('start-over', what='settings', password=PASSWORD)
        restart(machine, 'reset-4')
        check('it is put aside again', machine.keeper('start-over-state')['undo'])
        machine.keeper('start-over', what='forget', password=PASSWORD)
        aside = machine.run('for i in $(seq 60); do [ -z "$(ls -A /home/.before-reset 2> /dev/null)" ] && exit; sleep 1; done; find /home/.before-reset | head', 90, may_fail=True)
        check('what is put aside can be deleted', not machine.keeper('start-over-state')['undo'] and not aside.strip(), aside)
        machine.keeper('start-over', what='everything', password=PASSWORD)
        restart(machine, 'reset-5')
        left = machine.run(f"find /home -name 'Plan.md' -o -name accounts.json -o -name 'Past.txt'; nmcli -g NAME connection show | grep -x Home; ls /var/lib/bluetooth; ls /home/.versions 2> /dev/null", may_fail=True)
        check('nothing of the user is left', not left.strip(), left)
        check('no older version of the system is left', not machine.keeper('updates')['versions'])


def add_person(machine):
    """A second person, who may not change the computer, with a limit on the time."""
    say('A second person gets an account')
    machine.keeper('add', user='lina', name='Lina Adel', new='third word 3', admin=False, disk=False, password=PASSWORD)
    people = machine.keeper('people')
    check('the account is there, without the rights of the first one', 'lina' in json.dumps(people) and not manages(machine), people)
    machine.put('/home/lina/Documents/Hers.txt', b'hers\n', owner='lina')
    machine.keeper('family-set', user='lina', rules={'day': 90, 'mode': 'block', 'sites': ['example.org']})
    rules = next((one['rules'] for one in machine.keeper('family') if one['user'] == 'lina'), {})
    check('limits can be set', rules.get('day') == 90, rules)
    return password_of_lina(machine)


def manages(machine):
    return 'uos-standard' not in machine.run('id -nG lina').split()


def password_of_lina(machine):
    return machine.run("grep '^lina:' /etc/shadow | cut -d: -f2", may_fail=True).strip()


def compare_person(machine, what, lina_password):
    check(f'{what}: the second account is there', machine.run('id -u lina', may_fail=True).strip() == '1001')
    check(f'{what}: her files are hers', machine.run('cat /home/lina/Documents/Hers.txt; stat -c %U /home/lina/Documents/Hers.txt', may_fail=True) == 'hers\nlina\n')
    check(f'{what}: her password is the same', password_of_lina(machine) == lina_password)
    check(f'{what}: she did not get more rights', not manages(machine))


def back_and_forth(machine, before, old, new):
    """Breaks what can break, goes back to the old version and forward again, and writes in both."""
    say('An earlier version of a file')
    machine.as_user('echo one > Documents/Past.txt')
    machine.run('systemctl is-active universal-os-files.timer; systemctl start universal-os-files.service', 90)
    machine.as_user('echo two > Documents/Past.txt')
    earlier = f'/home/.versions/*{HOME.removeprefix("/home")}/Documents/Past.txt'
    check('it is kept', machine.run(f'cat {earlier}', may_fail=True) == 'one\n', machine.run('ls -lR /home/.versions | head -n 30', may_fail=True))
    machine.as_user(f'echo three > {earlier} || true')
    check('nobody can change it', machine.run(f'cat {earlier}', may_fail=True) == 'one\n')
    check('the keeper knows it', len(machine.keeper('files')['times']) == 1)

    say('A profile of the browser that is broken')
    machine.run(f'systemctl stop universal-os.service; find {HOME}/.config/universal-os/shell -name "*.ldb" -o -name "*.log" -o -name "MANIFEST*" | while read -r file; do head -c 5000 /dev/urandom > "$file"; done; systemctl start universal-os.service')
    wait_for_desktop(machine, 'broken-profile')
    compare('with a broken profile', before, look(machine), new)

    say('Something is written in the new version, and then the user goes back')
    machine.put(f'{HOME}/Documents/Later.txt', b'later\n', mode='644')
    machine.run("nmcli connection add type wifi ifname '*' con-name Cafe ssid Cafe")
    lina_password = add_person(machine)
    before = look(machine)
    versions = machine.keeper('updates')['versions']
    machine.keeper('back', version=versions[0], password=PASSWORD)
    machine.run("nmcli connection add type wifi ifname '*' con-name Late ssid Late")
    restart(machine, 'back')
    compare('after going back', before, look(machine), old)
    compare_person(machine, 'after going back', lina_password)
    names = machine.run('nmcli -g NAME connection show')
    check('networks from the new version are there', 'Cafe' in names, names)
    check('also one that was added after going back', 'Late' in names, names)
    check('the earlier version of the file is still there', machine.run(f'cat {earlier}', may_fail=True) == 'one\n')

    say('A note is written in the old version, and then the user goes forward')
    write_page(machine, '''
      const all = JSON.parse(localStorage.getItem('universal-os'));
      all.notes = [{ id: 77, text: 'Written in the old version' }, ...all.notes];
      localStorage.setItem('universal-os', JSON.stringify(all));''')
    before = look(machine)
    check('the note is there', before['page']['notes'][0]['id'] == 77)
    versions = machine.keeper('updates')['versions']
    machine.keeper('back', version=versions[0], password=PASSWORD)
    restart(machine, 'forward')
    compare('after going forward', before, look(machine), new)
    compare_person(machine, 'after going forward', lina_password)
    check('her limits are there', '"lina"' in machine.run('cat /etc/universal-os/family.json', may_fail=True))
    return before


def main():
    parts = sys.argv[5:] or [*PARTS]
    if len(sys.argv) < 5 or not set(parts) <= {*PARTS, *base.PARTS}:
        raise SystemExit(__doc__)
    iso, this, following, results = (os.path.abspath(path) for path in sys.argv[1:5])
    work = os.environ.get('WORK', '/var/tmp/universal-os-keep')
    pictures = f'{results}/pictures'
    os.makedirs(work, exist_ok=True)
    os.makedirs(pictures, exist_ok=True)
    shutil.copy('/usr/share/OVMF/OVMF_VARS_4M.ms.fd', f'{work}/vars.fd')
    with open(f'{work}/disk.raw', 'wb') as disk:
        disk.truncate(SIZE)

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *words):
            super().__init__(*words, directory=f'{results}/site')

        def log_message(self, *_):
            pass

    threading.Thread(target=http.server.ThreadingHTTPServer(('127.0.0.1', PORT), Quiet).serve_forever, daemon=True).start()
    version_of = lambda package: subprocess.run(['dpkg-deb', '--field', package, 'Version'], capture_output=True, text=True, check=True).stdout.strip()
    publish = lambda package: subprocess.run([f'{results}/publish', package, f'{results}/site'], check=True)
    keep = lambda name: [shutil.copyfile(f'{work}/vars.fd', f'{work}/{name}.fd'), subprocess.run(['cp', '--sparse=always', f'{work}/disk.raw', f'{work}/{name}.raw'], check=True)]

    say('The earlier version is installed')
    with Machine(work, pictures, iso=iso) as machine:
        install(machine)
    with Machine(work, pictures) as machine:
        wait_for_desktop(machine, 'first', OLD_PASSWORD)
        say('It is filled like by a person')
        fill(machine)
        restart(machine, 'filled')
        before = look(machine)
        old = before['version']
        check('the trial has something to lose', len(before['page']['notes']) == 2 and before['wallpaper'] and 'org.vim.Vim' in before['system']['linux app'], before['system'])
        print(f'  version {old}, {len(before["files"])} files')

        new = version_of(this)
        say(f'Update to {new}')
        publish(this)
        update(machine, 'update', new)
        restart(machine, 'updated')
        now = look(machine)
        compare('after the update', before, now, new)
        saved = machine.run(f'ls -l {HOME}/.local/share/universal-os/desktop', may_fail=True)
        check('the second home is there', all(part in saved for part in ('notes.json', 'settings.json', 'calendar.json', 'wallpaper.jpg')), saved)
        say('A program from a file')
        packages(machine)

        if 'back' in parts:
            before = back_and_forth(machine, before, old, new)
        else:
            before = now
        machine.run('for i in $(seq 30); do [ -e /boot/universal-os/trial ] || exit 0; sleep 2; done; exit 1', 90)
        machine.run('systemctl poweroff', may_fail=True)
        machine.process.wait(120)
    keep('updated')

    publish(following)
    both = (new, version_of(following))
    for part in parts:
        try:
            if part in base.PARTS:
                publish(glob.glob(f'{results}/base/*.deb')[0])
                base.PARTS[part](sys.modules['__main__'], work, pictures)
            elif part in MOMENTS:
                cut_power(work, pictures, *MOMENTS[part], before, both)
            elif part != 'back':
                (back_up if part == 'backup' else start_again)(work, pictures)
        except Exception as error:
            check(part, False, f'{type(error).__name__}: {error}')

    print()
    if bad:
        raise SystemExit(f'{len(bad)} checks failed:\n' + '\n'.join(f'- {what}' for what in bad))
    print('All checks passed.')


if __name__ == '__main__':
    main()
