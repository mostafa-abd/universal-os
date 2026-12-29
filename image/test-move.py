#!/usr/bin/env python3
"""The whole way from Windows, like a person goes it: installs in the place of Windows with the pages of the
installer, brings the files, programs and sign-ins along, removes Windows, and compares every file by its
checksum after each step.

Usage: ./test-move.py image.iso folder-of-the-disk folder-for-the-results usual|encrypted|cuts|straight
The folder of the disk is what move-prepare.ps1 made on a real Windows: disk.vhdx and truth.json. "cuts" takes
the power away while it installs, while it brings the files, and while it removes Windows. "straight" goes
without the package that the program in Windows makes: the installer finds the files and programs itself.
Needs qemu-system-x86, qemu-utils, ovmf and python3-pil, and ntfs-3g and sudo for "straight". It needs the internet, for the Linux programs.
"""
import importlib.util
import json
import os
import struct
import subprocess
import sys
import time
import traceback

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('desktop', f'{here}/test-desktop.py')
desktop = importlib.util.module_from_spec(spec)
spec.loader.exec_module(desktop)
keep = desktop.keep
check, say = keep.check, keep.say

SIZE = 256060514304
PASSWORD = 'second word 2'
HOME = '/home/mona'
# What the system knows about the removal of Windows.
NOTE = '/var/lib/universal-os/windows/windows.json'
# What the installer writes down about the choices.
CHOICES = '/var/lib/universal-os/windows/move.json'
# The programs that stay when nothing was packed in Windows.
CHOSEN = ('trial-notes', 'trial-game', 'filezilla', 'chrome', 'git')
# In sectors of the made-up disk, as an old computer has them.
SECTOR = 512

# In front of every step in the page, after the helpers of test-desktop.py.
FORMS = r'''
const shown = (id) => one(`.window[data-window="${id}"]`);
const fill = (node, value) => {
  node.value = value;
  node.dispatchEvent(new Event('input', { bubbles: true }));
  node.dispatchEvent(new Event('change', { bubbles: true }));
};
const form = (name) => one(`form[data-form="${name}"]`);
'''

# Compares what is in a folder with what was in Windows.
COMPARE = r'''
import hashlib, json, os, sys
wrong, right = [], 0
for path, bytes_, sum_, time_ in json.load(open('/var/tmp/trial/wanted.json')):
    try:
        about = os.stat(path)
        digest = hashlib.sha256()
        with open(path, 'rb') as file:
            while part := file.read(1 << 20):
                digest.update(part)
        if about.st_size != bytes_ or digest.hexdigest() != sum_:
            wrong.append(f'{path}: other content')
        elif abs(about.st_mtime - time_) > 2:
            wrong.append(f'{path}: another time')
        else:
            right += 1
    except OSError as error:
        wrong.append(f'{path}: {error.strerror}')
print(json.dumps([right, wrong]))
'''


class Machine(desktop.Machine):
    """An old computer: it starts with a BIOS, and its disk is a SATA one."""

    def __init__(self, work, pictures, iso=None):
        super().__init__(work, pictures, iso)
        kept, options = [], iter(self.options)
        for option in options:
            value = next(options) if option in ('-drive', '-global', '-machine') else None
            if value is None:
                kept.append(option.replace('virtio-blk-pci,drive=disk', 'ide-hd,bus=ide.1,drive=disk').replace('ide-cd,', 'ide-cd,bus=ide.0,'))
            elif option == '-machine':
                kept += ['-machine', 'q35']
            elif 'pflash' not in value:
                kept += [option, value]
        self.options = kept

    def page(self, code, seconds=30):
        return super().page(f'{FORMS}\n{code}', seconds)


def door(machine, password=PASSWORD, name='start'):
    """Until the desktop is there, with a way to press its buttons."""
    keep.wait_for_desktop(machine, f'{name}-first', password)
    desktop.start(machine)
    machine.run('systemctl stop universal-os.service', 90)
    machine.run('systemctl reset-failed universal-os.service; systemctl start universal-os.service')
    keep.wait_for_desktop(machine, name, password)
    for _ in range(40):
        try:
            if machine.page("return Boolean(globalThis.host && one('#dock [data-value=\"files\"]'))", 5):
                return
        except (RuntimeError, ValueError):
            time.sleep(2)
    machine.shot('no-desktop')
    raise RuntimeError('The desktop is not there. See no-desktop.png')


def language_of_start(machine, language):
    """The question for the password of the disk is in the language of the desktop."""
    line = machine.run('cat /proc/cmdline')
    check(f'the menu passes the language on: {language}', f' universal-os.language={language}' in line, line)
    there = machine.run('ls /run/universal-os').split()
    check('the start-up screen knows it', f'start-language-{language}.png' in there, there)


def arrow_of_start(machine, name):
    """While the password is asked, a white arrow is where the mouse is, and it goes along."""
    from PIL import Image

    white = lambda spot: sum(value > 200 for value in Image.open(f'{machine.folder}/{name}.png').convert('L').crop((spot[0], spot[1], spot[0] + 20, spot[1] + 26)).getdata())
    first, second = (300, 200), (1000, 640)
    for spot, other in ((first, second), (second, first)):
        machine.move(*spot)
        time.sleep(2)
        machine.shot(name)
        check(f'the arrow is at {spot}', white(spot) > 60 and white(other) == 0, (white(spot), white(other)))


def pages_of_start(machine, name):
    """The line under the field leads to the boxes for the recovery key, and back. By mouse and by keyboard."""
    from PIL import Image

    middle = (keep.screens.WIDTH // 2, keep.screens.HEIGHT // 2)

    def boxes(what):
        machine.shot(f'{name}-{what}')
        picture = Image.open(f'{machine.folder}/{name}-{what}.png').convert('L')
        # In the first and in the last box, where the page of the password is black.
        return [picture.getpixel((middle[0] + x, middle[1] + y)) > 20 for x, y in ((-160, 80), (240, 126))]

    check('the password has one field', boxes('password') == [False, False])
    machine.click(middle[0], middle[1] + 121)
    time.sleep(3)
    check('a click on the line opens the boxes of the key', boxes('key') == [True, True])
    machine.step('type:bcdfh')
    machine.step('key:ret')
    time.sleep(1)
    machine.shot(f'{name}-key-short')
    machine.click(middle[0], middle[1] + 169)
    time.sleep(3)
    check('and back to the password', boxes('back') == [False, False])
    # On the page for the password the first Tab goes to the eye. That one shows the letters and stays.
    for tabs, expected in ((1, False), (2, True), (1, False)):
        for _ in range(tabs):
            machine.step('key:tab')
        machine.step('key:ret')
        time.sleep(3)
        check(f'{tabs} times Tab and Enter do the same', boxes('tab') == [expected] * 2)


def start(machine, encrypted, name):
    """The start of the installed system, with the question for the password of the disk."""
    if encrypted:
        end, tried, moved = time.time() + 300, False, False
        while time.time() < end:
            time.sleep(20)
            machine.shot(f'{name}-disk')
            if not moved:
                moved = True
                arrow_of_start(machine, f'{name}-disk-mouse')
                pages_of_start(machine, f'{name}-disk')
            if name == 'last' and not tried:
                tried = True
                machine.step('type:wrong one')
                machine.shot(f'{name}-disk-typed')
                machine.step('key:ret')
                time.sleep(12)
                machine.shot(f'{name}-disk-wrong')
            machine.step(f'type:{PASSWORD}')
            machine.step('key:ret')
            time.sleep(15)
            try:
                machine.run('test -e /etc/universal-os/installed.json && mountpoint -q /home', 5)
                break
            except (OSError, RuntimeError):
                pass
    door(machine, name=name)


# ---------- The disk ----------


def prepare(source, work, truth):
    disk = f'{work}/disk.raw'
    subprocess.run(['qemu-img', 'convert', '-O', 'raw', f'{source}/disk.vhdx', disk], check=True)
    os.truncate(disk, SIZE)
    # The package names the number of the drive C where it was made. This disk has a copy of that drive.
    with open(disk, 'r+b') as file:
        table = file.read(512)
        starts = [struct.unpack('<II', table[446 + 16 * at + 8:446 + 16 * at + 16]) for at in range(4)]
        print('  partitions:', starts)
        begin, count = starts[1]
        for sector in (begin, begin + count - 1):
            file.seek(sector * SECTOR + 0x48)
            old = file.read(8)
            file.seek(sector * SECTOR)
            if file.read(8)[3:7] != b'NTFS':
                raise RuntimeError(f'No NTFS at {sector}')
            file.seek(sector * SECTOR + 0x48)
            file.write(struct.pack('<I', int(truth['serial'].replace('-', ''), 16)) + old[4:])
    subprocess.run(['cp', '/usr/share/OVMF/OVMF_VARS_4M.ms.fd', f'{work}/vars.fd'], check=True)


def without_package(work):
    """Takes the package off the drive F, as if nobody had ever run the program in Windows."""
    place = f'{work}/drive-f'
    os.makedirs(place, exist_ok=True)
    device = subprocess.run(['sudo', 'losetup', '-P', '-f', '--show', f'{work}/disk.raw'], capture_output=True, text=True, check=True).stdout.strip()
    try:
        subprocess.run(['sudo', 'udevadm', 'settle'], check=True)
        subprocess.run(['sudo', 'mount', '-t', 'ntfs-3g', f'{device}p4', place], check=True)
        print('  on drive F:', os.listdir(place))
        subprocess.run(['sudo', 'rm', '-rf', f'{place}/Universal OS Move'], check=True)
        print('  on drive F now:', os.listdir(place))
        subprocess.run(['sudo', 'umount', place], check=True)
    finally:
        subprocess.run(['sudo', 'losetup', '-d', device], check=True)


# ---------- The installer ----------


def choose_programs(machine):
    """On the page of the programs: none, and then the chosen ones."""
    found = machine.page('''
      const text = shown('setup').innerText;
      const ids = all('[data-action="move:program"]').map((node) => node.dataset.value);
      act('move:all', 'no');
      await wait(500);
      for (const id of %s) if (ids.includes(id)) { act('move:program', id); act('move:data', id); await wait(100); }
      await wait(500);
      const on = all('[data-action="move:program"][aria-checked="true"]').map((node) => node.dataset.value);
      const data = all('[data-action="move:data"][aria-checked="true"]').map((node) => node.dataset.value);
      return { ids, on, data, text, locked: Boolean(one('.setup-locked')) };
    ''' % json.dumps(CHOSEN), 60)
    print('  | ' + found['text'][:6000].replace('\n', '\n  | '))
    check('the installer found the programs by itself', set(CHOSEN) <= set(found['ids']), found['ids'])
    check('only the chosen programs stay, with their data', set(found['on']) == set(found['data']) == set(CHOSEN), (found['on'], found['data']))
    check('a browser says that its passwords open only in Windows', found['locked'])


def install(machine, encrypted, cut_at=None, is_straight=False):
    machine.wait_for_agent()
    desktop.start(machine)
    machine.run('systemctl stop universal-os.service', 90)
    machine.run('systemctl reset-failed universal-os.service; systemctl start universal-os.service')
    # One way goes through the pages as they come after the start, on the whole screen. The others open
    # the installation on the desktop.
    desktop.ready(machine, tries=not is_straight)
    machine.page(f"{'' if is_straight else 'act(`window:open`, `setup`); '}await until(() => shown('setup'))")
    seen, end = [], time.time() + 900
    while time.time() < end:
        title = machine.page("return shown('setup')?.querySelector('.setup-head h2')?.textContent ?? ''")
        if not seen or seen[-1] != title:
            seen.append(title)
            print('  page:', title, flush=True)
        if machine.page("return Boolean(one('[data-setup=confirmed]'))"):
            break
        problem = machine.page('''
          const step = shown('setup');
          const disk = one('[data-action="setup:disk"]');
          if (disk) {
            disk.click();
            await wait(500);
            const place = one('[data-action="setup:mode"][data-value="replace"]:not([disabled])');
            if (!place) return `Windows cannot be replaced: ${step.innerText}`;
            place.click();
          } else if (one('[data-setup=password]')) {
            fill(one('[data-setup=name]'), 'Mona Adel');
            fill(one('[data-setup=user]'), 'mona');
            fill(one('[data-setup=password]'), '%s');
            fill(one('[data-setup=again]'), '%s');
          }
          // The Windows of the trial does not say where it is.
          if (one('[data-setup=region]')?.value === '') fill(one('[data-setup=region]'), 'EG');
          const encrypt = one('[data-action="setup:encrypt"]');
          if (encrypt && encrypt.getAttribute('aria-checked') !== '%s') { encrypt.click(); await wait(300); }
          if (one('[data-setup=lastGroup]')) {
            const key = await until(() => one('.recovery-key span:last-child')?.textContent);
            fill(one('[data-setup=lastGroup]'), key ?? '');
          }
          const go = await until(() => one('.setup-go:not([disabled])') ?? one('[data-setup=confirmed]'), 120000);
          await wait(300);
          return go ? null : step.innerText.slice(0, 1500);
        ''' % (PASSWORD, PASSWORD, 'true' if encrypted else 'false'), 150)
        machine.shot(f'setup-{len(seen):02}')
        if problem:
            raise RuntimeError(f'The installer does not go on: {problem}')
        if is_straight and machine.page("return Boolean(one('[data-action=\"move:all\"]'))"):
            choose_programs(machine)
            machine.shot(f'setup-{len(seen):02}-chosen')
        machine.page("one('.setup-go:not([disabled])')?.click(); await wait(1500)")
    # The room is counted, and only then it can start.
    text = machine.page('''
      await until(() => shown('setup')?.innerText.includes('GB') && !/Counting|Calculating/.test(shown('setup').innerText), 200000);
      await wait(3000);
      const box = one('[data-setup=confirmed]');
      box.checked = true;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await until(() => one('.setup-buttons [data-action="setup:next"]:not([disabled])'), 200000);
      return shown('setup').innerText;
    ''', 420)
    machine.shot('setup-summary')
    print('  | ' + text.replace('\n', '\n  | '))
    if 'Windows' not in text or 'Erase and Install' in text:
        raise RuntimeError('This is not the page for replacing Windows')
    machine.page("one('.setup-buttons [data-action=\"setup:next\"]:not([disabled])').click(); await wait(500)")
    end, last = time.time() + 2400, ''
    while time.time() < end:
        time.sleep(1 if cut_at else 4)
        now = machine.page("return shown('setup')?.innerText ?? ''").replace('\n', ' ')
        if now[:300] != last:
            last = now[:300]
            print('  ', time.strftime('%H:%M:%S'), last[-200:], flush=True)
        if cut_at and cut_at in now:
            time.sleep(6)
            return 'cut'
        if 'Universal OS Is Installed' in now or 'Was Not Installed' in now:
            machine.shot('setup-end')
            check('the system is installed', 'Is Installed' in now, now)
            alone = machine.page("return document.body.classList.contains('installing')")
            check('the installation had the whole screen until its end' if is_straight else 'the installation was a window', alone == is_straight)
            if 'Is Installed' not in now:
                print(machine.run('journalctl -b --no-pager -u "universal-os-installer*" | tail -n 60', may_fail=True))
                raise RuntimeError('It was not installed')
            return 'done'
    raise RuntimeError('The installation did not end')


def leave(machine):
    machine.run('sync; systemd-run --on-active=1 systemctl poweroff', may_fail=True)
    machine.process.wait(120)


# As soon as the medium is gone, the computer forgets everything that it could read again. That can happen
# at any time when little memory is left, and then the usual end stands still.
FORGET = """
import ctypes, fcntl, os, time
ctypes.CDLL(None).mlockall(3)
drive = os.open('/dev/sr0', os.O_RDONLY | os.O_NONBLOCK)
caches = os.open('/proc/sys/vm/drop_caches', os.O_WRONLY)
fcntl.ioctl(drive, 0x5326, 0)
os.write(caches, b'1')
while fcntl.ioctl(drive, 0x5326, 0) == 4:
    time.sleep(0.05)
while True:
    os.write(caches, b'3')
    time.sleep(0.05)
"""


def leave_by_hand(machine):
    """Presses the button, and takes the medium away as soon as the screen is black, as the page says."""
    machine.run(f"cat > /run/forget.py <<'END'\n{FORGET}\nEND\nsystemd-run --unit=trial-forget -p DefaultDependencies=no -p SurviveFinalKillSignal=yes -p LimitMEMLOCK=infinity python3 -I /run/forget.py")
    time.sleep(2)
    print('  forgetting:', machine.run('systemctl is-active trial-forget; systemctl list-unit-files "universal-os-leave*" --no-legend', may_fail=True))
    # A restart ends the virtual computer.
    machine.ask('set-action', reboot='shutdown')
    # The page answers first, and is gone after that.
    machine.page("setTimeout(() => one('.setup-buttons [data-action=\"setup:next\"]').click(), 300)")
    for _ in range(40):
        machine.shot('setup-restart')
        if keep.screens.is_dark(f'{machine.folder}/setup-restart.png', 3):
            break
        time.sleep(0.25)
    machine.ask('eject', device='c', force=True)
    try:
        machine.process.wait(100)
    except subprocess.TimeoutExpired:
        machine.shot('setup-restart-stuck')
    check('the computer restarts without the medium', machine.process.poll() is not None)


# ---------- What comes along ----------


def look(machine):
    return machine.page("return call('move.look')", 90)


def states(found):
    return {name: (item.get('state'), item.get('why', '')) for name, item in found['state'].get('items', {}).items()}


def bring(machine, truth, cut_after=0):
    found = look(machine)
    check('the folder from Windows is found', bool(found.get('package')), found)
    check('the window opened by itself', bool(machine.page("return Boolean(shown('things') || one('[data-window=things]'))")) or found['state'].get('seen'))
    machine.page("if (!shown('things')) act('window:open', 'things'); await until(() => one('[data-key=top]')); await wait(1500)")
    machine.shot('things-1')
    machine.page(f'''
      if (one('[data-action="things:unlock"]')) {{
        act('things:unlock');
        const ask = await until(() => form('things-unlock'));
        fill(ask.querySelector('#things-word'), {json.dumps(truth['password'])});
        ask.requestSubmit();
      }} else act('things:start');
      await wait(4000);
    ''', 60)
    if cut_after:
        time.sleep(cut_after)
        print('  at the cut:', states(look(machine)))
        return
    follow(machine)


def follow(machine, seconds=2700):
    end, last = time.time() + seconds, None
    while time.time() < end:
        time.sleep(5)
        found = look(machine)
        now = states(found)
        if now != last:
            for name, state in now.items():
                if (last or {}).get(name) != state:
                    print('  ', time.strftime('%H:%M:%S'), name, *state, flush=True)
            last = now
        if not found['state'].get('busy'):
            return found
    machine.shot('things-stuck')
    raise RuntimeError('Bringing the things did not end')


def sign_in(machine, truth):
    """The sign-ins of Edge go into Brave, which is in the system."""
    say('The sign-ins')
    answer = machine.page(f'''
      act('things:signins', 'edge');
      const ask = await until(() => form('things-signins'));
      if (!ask) return 'no question';
      fill(ask.querySelector('#things-target'), 'brave');
      fill(ask.querySelector('#things-password'), {json.dumps(truth['password'])});
      ask.requestSubmit();
      // The own password comes before it.
      const own = await until(() => all('form').find((one) => one !== ask && one.querySelector('input[type=password]')), 5000);
      if (own) {{
        fill(own.querySelector('input[type=password]'), {json.dumps(PASSWORD)});
        own.requestSubmit();
      }}
      await until(() => !form('things-signins') && /cookies|sign-ins/i.test(shown('things').innerText), 120000);
      await wait(4000);
      return shown('things').innerText;
    ''', 170)
    machine.shot('things-signins')
    print('  | ' + str(answer)[:3000].replace('\n', '\n  | '))
    follow(machine)


def decide(machine, truth):
    """Says yes to what a person can see, and gives away only what is no file of the person."""
    found = look(machine)
    for name, item in found['state']['items'].items():
        check(f'{name} has a state for a person', item['state'] in ('ready', 'ask', 'no'), item)
    for name in [name for name, item in found['state']['items'].items() if item['state'] == 'ask' and item.get('look')]:
        machine.page(f"act('things:good', {json.dumps(name)}); await wait(1500)")
    follow(machine)
    for _ in range(4):
        left = look(machine)['state'].get('kept', {}).get('left', [])
        if not left:
            break
        for one in left:
            print('   left:', one['from'], '|', one['why'], flush=True)
        if any('It is a link' in one['why'] for one in left):
            print(machine.run("find /run/universal-os/old-windows -maxdepth 5 -type l -printf '%p -> %l\\n' 2>&1 | head -20; findmnt -t fuseblk,fuse || true"), flush=True)
        own = [one['from'] for one in left if any(one['from'].lower() == file['from'].lower() for file in truth['files'])]
        check('no file of the person is left behind', not own, own[:10])
        for one in left:
            machine.page(f'''
              act('things:give', {json.dumps(one['from'])});
              const ask = await until(() => form('things-give'));
              ask?.requestSubmit();
              await until(() => !form('things-give'), 20000);
              await wait(700);
            ''', 60)
        follow(machine)
    found = look(machine)
    machine.shot('things-2')
    check('everything is in place', found['state'].get('kept', {}).get('complete') is True, json.dumps(found['state'].get('kept', {}))[:3000])
    return found


def places(machine, truth, package):
    """Where each file of Windows has to be now. The longest entry decides, as the package says it."""
    roots = {name[:1]: place for name, place in drives(machine).items()}
    wanted = []
    entries = [(entry['from'].rstrip('\\'), entry['to']) for entry in package['files'] if entry.get('keep') and entry.get('to')]
    for file in truth['files']:
        letter, rest = file['from'][0], file['from'][3:].replace('\\', '/')
        if letter != 'C':
            path = f'{roots.get(letter, "/nowhere")}/{rest}'
        else:
            under = [(old, new) for old, new in entries if (file['from'] + '\\').lower().startswith(old.lower() + '\\')]
            if not under:
                check('the package knows every file', False, file['from'])
                continue
            old, new = max(under, key=lambda pair: len(pair[0]))
            path = f'{HOME}{new[1:]}{file["from"][len(old):]}'.replace('\\', '/')
        wanted.append([path, file['bytes'], file['sha256'], file['time']])
    return wanted


def drives(machine):
    """The drives of Windows that Files shows, by their names."""
    shown = machine.page("return (await call('disks.list')).disks", 60)
    return {one['name']: one['root'] for one in shown if one.get('inside') and one['root']}


def compare(machine, truth, package, what):
    wanted = places(machine, truth, package)
    # A name that this disk cannot hold is shorter here. The window has said so.
    long = [one for one in wanted if any(len(part.encode()) > 255 for part in one[0].split('/'))]
    wanted = [one for one in wanted if one not in long]
    machine.put('/var/tmp/trial/wanted.json', json.dumps(wanted).encode(), owner='root')
    right, wrong = json.loads(machine.python(COMPARE, seconds=600))
    sums = {one[2] for one in long}
    if sums:
        found = machine.run(f"find '{HOME}/From Windows' -type f -size -2k -print0 | xargs -0 sha256sum | cut -c1-64", 120).split()
        check(f'{what}: {len(sums)} files with a very long name are there', sums <= set(found), sums - set(found))
    check(f'{what}: {right} files are the same as in Windows', not wrong and right > 300, wrong[:20])


def data_of_programs(machine, truth):
    """The data of the programs is somewhere in the home folder, where their version here looks for it."""
    for one in truth['data']:
        there = machine.run(f"find {HOME} /home/.* -type f -name '{one['name']}' -print0 2> /dev/null | xargs -0r sha256sum", 120, may_fail=True)
        print('  ', one['id'], there.strip())
        check(f"{one['id']}: {one['name']} came along", one['sha256'] in there, there)
    settings = machine.run(f"grep -rh -A3 -i 'Trial Notes' {HOME}/.local/share/universal-os/windows/*/wine/user.reg | head -20", may_fail=True)
    check('the settings of a program came along', '"Colour"="blue"' in settings, settings)


def programs(machine):
    say('The programs')
    found = look(machine)['state']['items']
    print(machine.run("runuser -u mona -- flatpak list --app --columns=application 2> /dev/null; flatpak list --app --columns=application; dpkg -l git gh nodejs google-chrome-stable microsoft-edge-stable 2> /dev/null | grep ^ii | awk '{print $2, $3}'", may_fail=True))
    for name in ('git', 'github-cli', 'nodejs', 'edge', 'chrome', 'firefox'):
        if name in found:
            check(f'{name} is there', found[name]['state'] in ('ready', 'ask'), found[name])
    print(machine.run(f"cd {HOME}/.local/share/universal-os; ls -la windows old-letters.json move 2>&1 | head -60; find windows -maxdepth 6 -ipath '*trial*' | head -40", may_fail=True))
    for name in [name for name in found if 'trial' in name]:
        state = found[name]
        check(f'{name} came along', state['state'] in ('ready', 'ask') and not state.get('later'), state)


def shown_in_files(machine):
    names = drives(machine)
    print('  drives:', names)
    check('Files shows the drives of Windows by their letters', {'E:', 'F:'} <= set(names) and len(names) == 2, names)
    text = machine.page('''
      act('window:open', 'files');
      await until(() => shown('files')?.innerText.includes('E:'));
      return shown('files')?.innerText ?? '';
    ''')
    machine.shot('files')
    check('they are in the list at the side', 'E:' in text and 'F:' in text, text[:400])
    hidden = machine.page("return (await call('files.list', 'Desktop', false)).map(({ name }) => name).filter((name) => /^desktop.ini$/i.test(name))")
    check('what Windows hides on its desktop is not shown', not hidden, hidden)
    machine.page("act('window:close', 'files')")


# ---------- The last yes ----------


# The links as they are shown, and the programs in whose view the drive of Windows is still open.
WHO_HOLDS = r'''find /run/universal-os/old-windows -maxdepth 5 -type l -printf '%p -> %l\n' 2>&1 | head -20; pgrep -a ntfs-3g
for one in $(grep -lE 'fuseblk /dev/sda2 ' /proc/[0-9]*/mountinfo 2>/dev/null); do cut -c1-160 "${one%mountinfo}cmdline" | tr '\0' ' '; echo; done | sort | uniq -c | sort -rn | head -20'''


def remove_windows(machine, cut=False):
    before = int(machine.run("df --output=size -B1 / | tail -1"))
    text = machine.page('''
      act('window:open', 'old-windows');
      await until(() => one('[data-action="old-windows:erase"]'));
      await wait(1500);
      return shown('old-windows').innerText;
    ''')
    machine.shot('windows-1')
    print('  | ' + text.replace('\n', '\n  | '))
    if 'There is no previous Windows' in text:
        return False
    if one_compare(machine):
        machine.shot('windows-2')
    machine.page(f'''
      act('old-windows:erase');
      const ask = await until(() => form('old-windows-erase'));
      fill(ask.querySelector('input'), {json.dumps(PASSWORD)});
      ask.requestSubmit();
    ''')
    if cut:
        # Its last look at the files is over, and the disk is being changed.
        machine.run(f'for round in $(seq 3000); do grep -q erasing {NOTE} && exit 0; sleep .1; done; exit 1', 320)
        return True
    text = machine.page('''
      return await until(() => {
        const ask = form('old-windows-erase');
        if (ask) return !ask.querySelector('button:disabled') && ask.innerText;
        const { innerText: text } = shown('old-windows');
        return /was removed|Nothing was removed|not finished/.test(text) && text;
      }, 600000);
    ''', 620)
    machine.shot('windows-3')
    if 'Windows was removed' not in (text or ''):
        print(machine.run('journalctl -b --no-pager -o short-monotonic -u "universal-os-keeper*" -t universal-os-keeper | tail -n 60; lsblk; findmnt -l | tail -20', may_fail=True))
        print(machine.run(WHO_HOLDS, may_fail=True))
    check('Windows is removed', bool(text) and 'Windows was removed' in text, text)
    after = int(machine.run("df --output=size -B1 / | tail -1"))
    print(f'  the system had {before / 1e9:.0f} GB and has {after / 1e9:.0f} GB')
    check('its space belongs to the system', after > before, (before, after))
    return True


def one_compare(machine):
    return machine.page('''
      const go = one('[data-action="old-windows:compare"][data-value="start"]:not([disabled])');
      if (!go) return false;
      const stop = () => one('[data-action="old-windows:compare"][data-value="stop"]');
      go.click();
      // The page says that it runs only after the keeper has answered.
      await until(stop, 30000);
      await until(() => !stop(), 600000);
      return true;
    ''', 640)


def outside(work, truth):
    """What this computer sees on the disk, without the new system."""
    say('The disk from outside')
    print(subprocess.run(['sfdisk', '-l', f'{work}/disk.raw'], capture_output=True, text=True).stdout)


def main():
    if len(sys.argv) != 5:
        raise SystemExit(__doc__)
    iso, source, results, way = sys.argv[1:]
    encrypted, cuts, straight = way == 'encrypted', way == 'cuts', way == 'straight'
    work = '/var/tmp/universal-os-move'
    os.makedirs(work, exist_ok=True)
    os.makedirs(results, exist_ok=True)
    results = os.path.abspath(results)
    os.environ.setdefault('MEMORY', '4096')
    truth = json.load(open(f'{source}/truth.json', encoding='utf-8'))
    package = json.load(open(f'{source}/move.json', encoding='utf-8-sig'))
    say('The disk')
    prepare(source, work, truth)
    if straight:
        without_package(work)
    outside(work, truth)

    if cuts:
        say('Installing, and the power goes while the system is copied')
        with Machine(work, results, iso) as machine:
            install(machine, encrypted, 'Copying the system')
            machine.process.kill()
    say('Installing in the place of Windows')
    with Machine(work, results, iso) as machine:
        install(machine, encrypted, is_straight=straight)
        leave_by_hand(machine) if straight else leave(machine)
    outside(work, truth)

    say('The first start')
    if cuts:
        with Machine(work, results) as machine:
            start(machine, encrypted, 'first-cut')
            bring(machine, truth, cut_after=12)
            machine.process.kill()
    with Machine(work, results) as machine:
        start(machine, encrypted, 'first')
        if encrypted:
            language_of_start(machine, 'en')
            machine.keeper('start-language', language='ar')
        if straight:
            package = json.loads(machine.run(f'cat {CHOICES}'))
            check('the installer knows the drives of Windows', {one['drive'] for one in package['from'].get('drives', [])} >= {'E', 'F'}, package['from'])
        shown_in_files(machine)
        say('Bringing the things')
        bring(machine, truth)
        machine.shot('things-3')
        compare(machine, truth, package, 'after bringing them')
        if any(program['id'] == 'edge' and program.get('signin') for program in package['programs']):
            sign_in(machine, truth)
        decide(machine, truth)
        programs(machine)
        if straight:
            data_of_programs(machine, truth)
        if not encrypted:
            keep.restart(machine, 'second')
            door(machine, name='second-door')
        say('Removing Windows')
        size = int(machine.run('df --output=size -B1 / | tail -1'))
        remove_windows(machine, cuts)
        if cuts:
            machine.process.kill()
        else:
            compare(machine, truth, package, 'after Windows was removed')
            leave(machine)
    outside(work, truth)

    say('The start without Windows')
    with Machine(work, results) as machine:
        start(machine, encrypted, 'last')
        if encrypted:
            language_of_start(machine, 'ar')
            end = time.time() + 30
            while 'uos_language=en' not in machine.run('cat /boot/grub/grubenv') and time.time() < end:
                time.sleep(2)
            check('the desktop tells the start its language', 'uos_language=en' in machine.run('cat /boot/grub/grubenv'))
        if cuts and not remove_windows(machine):
            # It was faster than the hand at the plug.
            now = int(machine.run('df --output=size -B1 / | tail -1'))
            check('the removal was complete when the power went', now > size, (size, now))
        shown_in_files(machine)
        compare(machine, truth, package, 'after a new start')
        state = machine.page("return call('windows-old.state')", 60)
        check('no Windows is left', state.get('state') in ('none', 'done'), state)
        failed = machine.run('systemctl --failed --no-legend --plain', may_fail=True)
        check('no service has failed', not failed.strip(), failed)
        machine.shot('end')
        leave(machine)
    outside(work, truth)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        traceback.print_exc()
        check('the trial went to its end', False, 'see above')
    print(f'\n{len(keep.bad)} checks failed' if keep.bad else '\nEverything is as it should be')
    for one in keep.bad:
        print('-', one)
    sys.exit(bool(keep.bad))
