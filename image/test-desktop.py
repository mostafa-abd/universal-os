#!/usr/bin/env python3
"""Tries the apps of the desktop in the finished system: opens every one, and does real work with them.

Usage: ./test-desktop.py image.iso folder-for-the-results [parts...]
Without a name, all parts run. BRIDGE=file tries another bridge in the same image, and PDF=file another program
for PDF files. Needs qemu-system-x86, ovmf, xorriso, ffmpeg and python3-pil.

It stands between the bridge and the browser that draws the desktop, so a step can press what a person
presses and can look at the page. Everything below the page is as in a real system.
"""
import gzip
import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time
import traceback
import zipfile

from PIL import Image

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('saver', f'{here}/test-saver.py')
saver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(saver)
keep = saver.keep
check, say = keep.check, keep.say

PLACE = '/var/tmp/trial'
HOME = ''

# ---------- What runs inside ----------

# In the place of the browser. It passes everything on, and has a door of its own for the trial.
BETWEEN = r'''#!/usr/bin/python3
import json, os, socket, subprocess, threading
from_bridge, to_bridge = 3, 4
commands, to_page = os.pipe()
from_page, answers = os.pipe()
def ends():
    a, b = os.dup(commands), os.dup(answers)
    os.dup2(a, 3), os.dup2(b, 4)
    for end in (a, b):
        os.close(end)
import sys
browser = subprocess.Popen(['/opt/brave.com/brave/brave', *sys.argv[1:]], preexec_fn=ends, close_fds=False)
os.close(commands), os.close(answers)
# Numbers that the bridge never reaches, and that still fit into 32 bits.
session, waiting, last = '', {}, 10 ** 9
one = threading.Lock()
def write(end, data):
    while data:
        data = data[os.write(end, data):]
def parts(end):
    rest = b''
    while True:
        data = os.read(end, 1 << 20)
        if not data:
            return
        *found, rest = (rest + data).split(b'\0')
        yield from found
def down():
    for message in parts(from_bridge):
        with one:
            write(to_page, message + b'\0')
def up():
    global session
    for message in parts(from_page):
        if b'Target.attachedToTarget' in message and not session:
            params = json.loads(message)['params']
            if params['targetInfo']['type'] == 'page':
                session = params['sessionId']
        if message.startswith(b'{"id":1000'):
            answer = json.loads(message)
            event = waiting.pop(answer['id'], None)
            if event:
                event[1] = answer
                event[0].set()
            continue
        write(to_bridge, message + b'\0')
    os._exit(0)
def serve(line):
    global last
    with line, line.makefile('rw') as file:
        for text in file:
            asked = json.loads(text)
            with one:
                last += 1
                number, event = last, [threading.Event(), None]
                waiting[number] = event
                message = {'id': number, 'sessionId': session, 'method': asked['method'], 'params': asked['params']}
                write(to_page, json.dumps(message).encode() + b'\0')
            event[0].wait(asked['seconds'])
            file.write(json.dumps(event[1] or {'error': {'message': 'The page did not respond'}}) + '\n')
            file.flush()
door = '/var/tmp/trial-door/door'
if os.path.exists(door):
    os.unlink(door)
listener = socket.socket(socket.AF_UNIX)
listener.bind(door)
listener.listen()
for work in (down, up):
    threading.Thread(target=work, daemon=True).start()
def take():
    while True:
        threading.Thread(target=serve, args=(listener.accept()[0],), daemon=True).start()
threading.Thread(target=take, daemon=True).start()
sys.exit(browser.wait())
'''

TELL = r'''
import socket, sys
line = socket.socket(socket.AF_UNIX)
line.connect('/var/tmp/trial-door/door')
with line.makefile('rw') as file:
    file.write(open('/var/tmp/trial/asked').read() + '\n')
    file.flush()
    print(file.readline())
'''

# In front of every step. `act` presses a thing with this action, `call` asks the bridge as the page does.
HELPERS = r'''
globalThis.trialErrors ??= (() => {
  const all = [];
  // The first one is no error: a size is reported with the next picture.
  addEventListener('error', (event) => event.message?.startsWith('ResizeObserver loop completed') || all.push(`${event.message} ${String(event.error?.stack).split('\n').slice(1, 5).join(' ').replaceAll(/file:\S+html\S*?:(\d+:\d+)/g, '$1')}`));
  addEventListener('unhandledrejection', (event) => all.push(String(event.reason?.stack ?? event.reason)));
  return all;
})();
const call = (...words) => host.call(...words);
const wait = (time) => new Promise((done) => setTimeout(done, time));
const all = (find) => [...document.querySelectorAll(find)];
const one = (find) => document.querySelector(find);
const act = (name, value) => {
  const button = document.createElement('button');
  button.dataset.action = name;
  if (value !== undefined) button.dataset.value = value;
  document.body.append(button);
  button.click();
  button.remove();
};
const until = async (is, time = 8000) => {
  for (const end = Date.now() + time; Date.now() < end; await wait(100)) {
    const found = await is();
    if (found) return found;
  }
  return null;
};
const middle = (node) => {
  const { x, y, width, height } = node.getBoundingClientRect();
  return [x + width / 2, y + height / 2];
};
'''


class Machine(saver.Machine):
    def ask_page(self, method, seconds, **params):
        self.put(f'{PLACE}/asked', json.dumps({'method': method, 'params': params, 'seconds': seconds}).encode(), owner='root')
        return json.loads(self.python(TELL, seconds=seconds + 20))

    def page(self, code, seconds=30):
        """What `code` returns, which runs in the page of the desktop."""
        answer = self.ask_page('Runtime.evaluate', seconds, expression=f'(async () => {{{HELPERS}\n{code}\n}})()', awaitPromise=True, returnByValue=True, userGesture=True)
        result = answer.get('result', {})
        if 'error' in answer or 'exceptionDetails' in result:
            detail = answer.get('error') or result['exceptionDetails'].get('exception', {}).get('description') or result['exceptionDetails']
            raise RuntimeError(f'The page: {str(detail)[:900]}')
        return result['result'].get('value')

    def user(self, command, seconds=120):
        return self.run(f"cd {HOME}; runuser -u live -- env HOME={HOME} XDG_RUNTIME_DIR=/run/user/1000 bash -c {json.dumps(command)}", seconds)

    def types(self, text):
        self.step(f'type:{text}')

    def close_all(self):
        # Something that was written and not kept asks first, and Delete is the first answer.
        self.page('''
          // A panel would stay above the next window and take what is typed.
          act('layer:close');
          for (let time = 0; time < 5 && one('#windows .window'); time += 1) {
            all('#windows .window').forEach((node) => act('window:close', node.dataset.window));
            await wait(500);
            one('#layer:not([hidden]) [role="alertdialog"] button')?.click();
            await wait(500);
          }
        ''')


def start(machine):
    machine.put(f'{PLACE}/between', BETWEEN.encode(), owner='root', mode='755')
    machine.run(f'install -d -m 1777 {PLACE}-door')
    if os.environ.get('BRIDGE'):
        with open(os.environ['BRIDGE'], 'rb') as file:
            machine.put(f'{PLACE}/bridge', file.read(), owner='root', mode='755')
        machine.run(f'mount --bind {PLACE}/bridge /usr/libexec/universal-os/bridge')
    if os.environ.get('PDF'):
        with open(os.environ['PDF'], 'rb') as file:
            machine.put(f'{PLACE}/pdf.gz', gzip.compress(file.read()), owner='root', mode='644')
        machine.run(f'gunzip {PLACE}/pdf.gz; chmod 755 {PLACE}/pdf; mount --bind {PLACE}/pdf /usr/bin/universal-os-pdf')
    machine.run(f"sed 's#/opt/brave.com/brave/brave#{PLACE}/between#; s#installed.json ]; then page#installed.json ] || [ -f {PLACE}/as-installed ]; then page#' /usr/libexec/universal-os/shell > {PLACE}/shell; chmod 755 {PLACE}/shell; mount --bind {PLACE}/shell /usr/libexec/universal-os/shell")


def again(machine, tries=True):
    machine.run('systemctl stop universal-os.service', 90)
    machine.run('systemctl reset-failed universal-os.service; systemctl start universal-os.service')
    ready(machine, tries)


def ready(machine, tries=True):
    saver.wait_for_desktop(machine)
    for _ in range(25):
        try:
            if machine.page("return Boolean(globalThis.host && one('#dock [data-value=\"files\"]'))", 5):
                if tries:
                    machine.page("await until(() => one('.setup-cancel'), 3000); if (one('.setup-cancel')) act('setup:cancel')")
                return
        except (RuntimeError, ValueError):
            pass
        time.sleep(2)
    machine.shot('no-desktop')
    print(machine.run("systemctl status universal-os.service --no-pager -l | tail -25; journalctl -b --no-pager -o short-monotonic -u universal-os.service -t universal-os-shell | tail -40; ls -la /var/tmp/trial; mount | grep libexec || true"))
    raise RuntimeError('The desktop is not there. See no-desktop.png')


def settings(machine, part, tries=True, **changes):
    """Writes into the saved settings, while the desktop is stopped."""
    file = f'{HOME}/.local/share/universal-os/desktop/{part}.json'
    machine.run('systemctl stop universal-os.service', 90)
    text = machine.run(f"cat '{file}' 2> /dev/null || true")
    saved = json.loads(text) if text.strip() else {'format': 1, 'number': 0, 'data': {}}
    saved['data'] |= changes
    saved['number'] = int(saved.get('number', 0)) + 1000
    machine.put(file, json.dumps(saved).encode(), owner='live')
    machine.run('systemctl reset-failed universal-os.service; systemctl start universal-os.service')
    ready(machine, tries)


# ---------- The parts ----------


def try_or_install(machine):
    """The start from the medium leads straight to the installation, in both languages, and only once."""
    look = "const page = () => one('.window[data-window=\"setup\"]'); const leave = () => one('.setup-cancel')?.textContent;"
    look += "const seen = (name) => getComputedStyle(one(name)).visibility === 'visible'; const parts = ['#menu-bar', '#dock-zone', '#desktop'];"
    settings(machine, 'settings', tries=False, wasWelcomed=False)
    found = machine.page(look + '''
      await until(() => page() && leave(), 15000);
      const english = leave();
      const box = page().getBoundingClientRect();
      const alone = !parts.some(seen) && box.x === 0 && box.y === 0 && box.width === innerWidth && box.height === innerHeight;
      one('[data-action="setup:language"][data-value="ar"]')?.click();
      await until(() => document.documentElement.lang === 'ar', 8000);
      await wait(600);
      return { english, arabic: leave(), goes: Boolean(one('.setup-go')), alone };
    ''', 40)
    machine.shot('try-or-install')
    check('the installation opens by itself', found['english'] == 'Try Without Installing' and found['goes'], found)
    check('it has the whole screen, without the desktop', found['alone'], found)
    check('it is in Arabic too', found['arabic'] not in (None, found['english']), found)
    closed = machine.page(look + '''
      one('[data-action="setup:language"][data-value="en"]').click();
      await until(() => document.documentElement.lang === 'en', 8000);
      one('.setup-cancel').click();
      const closed = Boolean(await until(() => !page())) && parts.every(seen);
      // Changes go to the disk together, at most every 1.5 seconds. The next step stops the desktop at once.
      await wait(2500);
      return closed;
    ''', 20)
    check('it can be closed to try the system, and the desktop is there', closed)
    again(machine, tries=False)
    time.sleep(4)
    check('whoever tries it is not asked again', not machine.page(look + 'return Boolean(page())'))
    now = machine.page(look + "act('window:open', 'setup'); await until(leave); const now = leave(); act('window:close', 'setup'); return now")
    check('the icon then opens it like any other window', now == 'Cancel', now)


def every_page(machine):
    found = machine.page('''
      trialErrors.length = 0;
      act('settings:open', 'general');
      await until(() => one('#settings-nav'));
      const panes = [...new Set(all('#settings-nav [data-action="settings:open"]').map((node) => node.dataset.value))];
      const empty = [];
      for (const pane of panes) {
        act('settings:open', pane);
        await wait(500);
        if ((one('.window[data-window="settings"]')?.innerText.length ?? 0) < 60) empty.push(pane);
      }
      act('window:close', 'settings');
      return { panes, empty, errors: trialErrors.splice(0) };
    ''', 180)
    print(f'  {len(found["panes"])} pages of System Settings')
    check('there are pages', len(found['panes']) > 25, found['panes'])
    check('no page is empty', not found['empty'], found['empty'])
    check('no page has an error', not found['errors'], found['errors'][:8])


def every_app(machine):
    names = ('files archives office mail calendar contacts reminders notes photos drawing music player phone messages editor dictionary '
             'maps weather clock calculator fonts scanner screenshot automations activity cleaner past tips store camera').split()
    found = machine.page(f'''
      trialErrors.length = 0;
      const missing = [], errors = [], times = {{}};
      for (const name of {json.dumps(names)}) {{
        const begin = performance.now();
        try {{ act('window:open', name); }} catch (error) {{ missing.push(`${{name}}: ${{error}}`); }}
        const there = await until(() => one(`.window[data-window="${{name}}"]`), 5000);
        times[name] = Math.round(performance.now() - begin);
        if (!there) missing.push(name);
        await wait(700);
        act('window:close', name);
        await wait(150);
        errors.push(...trialErrors.splice(0).map((error) => `${{name}}: ${{error}}`));
      }}
      return {{ missing, times, errors }};
    ''', 240)
    slow = {name: time for name, time in found['times'].items() if time > 700}
    print(f'  slower than 700 ms: {slow or "none"}')
    check('every app opens', not [name for name in found['missing'] if name not in ('player', 'camera', 'recorder', 'past')], found['missing'])
    check('no app has an error', not found['errors'], found['errors'][:8])


APPS = ('files archives office mail calendar contacts reminders notes photos drawing music player phone messages editor dictionary '
        'maps weather clock calculator fonts scanner screenshot automations activity cleaner past tips store camera settings things').split()
# Texts that stay as they are: names, and what comes from outside.
STAYS = os.environ.get('STAYS', r'^[\w.+-]+@|https?:|^[A-Z][\w-]*( [A-Z0-9][\w.-]*)*$|\.(txt|svg|png|js|desktop)$')


MEMORY = r'''while sleep 3; do
  { date +%T; awk '/MemAvailable|SwapFree|^Shmem:/ {printf "%s %d MB  ", $1, $2 / 1024}' /proc/meminfo; grep some /proc/pressure/memory
    ps -eo rss,comm,args --sort=-rss --no-headers | head -4 | cut -c1-130; } > /dev/ttyS0
done'''


def visit(machine, name):
    """Presses whatever is there, in every app. SEED=2 presses other things, and SECONDS is the time for one app."""
    with open(f'{here}/robot.js', encoding='utf-8') as file:
        robot = file.read()
    seconds, seed = int(os.environ.get('SECONDS', 20)), int(os.environ.get('SEED', 1))
    problems, english, few = [], {}, []
    # When the computer stops to answer, serial.txt still says what its memory was like.
    machine.put(f'{PLACE}/memory', MEMORY.encode(), owner='root')
    machine.run(f'systemd-run --quiet --collect --unit=trial-memory --property=Nice=-15 --property=OOMScoreAdjust=-1000 sh {PLACE}/memory || true')
    for app in APPS:
        machine.run(f'echo "--- {app}" > /dev/ttyS0')
        try:
            done = machine.page(f"{robot}\nreturn robot.visit('{app}', {seconds}, {seed})", seconds + 40)
            found = machine.page('return robot.report()')
        except RuntimeError as error:
            problems.append(f'{app}: the page did not answer: {str(error)[:300]}')
            machine.shot(f'{name}-stuck-{app}')
            again(machine)
            continue
        if done < 8:
            few.append(f'{app}: {done}')
        problems += [f'{app}: {one}' for one in found['said']]
        english |= {one.split(' | ', 1)[1]: app for one in found['english']}
        if found['said']:
            machine.shot(f'{name}-{app}')
        # A page that was locked or left on purpose begins again.
        machine.page('location.reload()', 5) if machine.page("return Boolean(one('#lock-screen:not([hidden])'))") else machine.close_all()
        ready(machine)
    for one in problems:
        print('  ', one)
    print('   few buttons:', few or 'none')
    check('no app says something wrong', not problems, f'{len(problems)}, see above')
    return english


def robot(machine):
    visit(machine, 'robot')


def robot_arabic(machine):
    settings(machine, 'settings', language='ar')
    english = visit(machine, 'robot-arabic')
    for text, app in english.items():
        if not re.search(STAYS, text):
            print(f'   English in {app}: {text}')
    settings(machine, 'settings', language='en')


def long_running(machine):
    """Opens and closes every app again and again. What is taken has to be given back."""
    def taken():
        machine.ask_page('HeapProfiler.collectGarbage', 60)
        page = machine.page("return [Math.round(performance.memory.usedJSHeapSize / 1e5) / 10, document.querySelectorAll('*').length]")
        bridge = int(machine.run("ps -C universal-os-bridge,bridge -o rss= | sort -n | tail -1") or 0) // 1024
        files = int(machine.run("ls /proc/$(pgrep -f libexec/universal-os/bridge | head -1)/fd | wc -l"))
        free = int(machine.run("awk '/MemAvailable/ {print $2}' /proc/meminfo")) // 1024
        return {'page': page[0], 'nodes': page[1], 'bridge': bridge, 'open files': files, 'free': free}

    rounds = []
    for number in range(int(os.environ.get('ROUNDS', 8))):
        for app in APPS:
            machine.page(f"act('window:open', '{app}'); await wait(350); act('window:close', '{app}'); await wait(120)", 40)
        machine.close_all()
        rounds.append(taken())
        print('  ', number + 1, rounds[-1], flush=True)
    # The first rounds fill what is kept on purpose.
    begin, end = rounds[len(rounds) // 2 - 1], rounds[-1]
    check('the page gives its memory back', end['page'] < begin['page'] * 1.15 + 3, rounds)
    check('the page gives its parts back', end['nodes'] < begin['nodes'] * 1.1 + 50, rounds)
    check('the bridge gives its memory back', end['bridge'] < begin['bridge'] * 1.15 + 8, rounds)
    check('the bridge closes its files', end['open files'] <= begin['open files'] + 5, rounds)


def files(machine):
    machine.user('mkdir -p Trial/One Trial/Two; echo "some words" > Trial/One/letter.txt; ln -sf letter.txt Trial/One/link; dd if=/dev/zero of=Trial/large bs=1M count=3 status=none')
    found = machine.page(f'''
      act('files:open-path', 'Trial');
      await wait(1200);
      const before = all('.window[data-window^="files"]').length;
      act('files:window');
      await wait(1200);
      const alias = await call('files.alias', 'Trial/One', 'Trial/Two');
      const page = await call('files.list', 'Trial/Two', false);
      return {{ before, after: all('.window[data-window^="files"]').length, alias, page }};
    ''')
    machine.shot('files')
    check('Files opens one window', found['before'] == 1, found)
    check('Files opens a second window', found['after'] == 2, found)
    check('the alias is in the folder', 'One' in json.dumps(found['page']), found['page'])
    # In a window that is open already, as a person types it.
    seen = machine.page('''
      act('files:find');
      const field = await until(() => one('#files-find'));
      if (!field) return 'no field';
      field.focus();
      field.value = 'letter';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      const list = () => all('.window[data-window^="files"]').map((win) => win.innerText).join('\\n');
      await until(() => list().includes('letter.txt'), 20000);
      return list();
    ''', 40)
    machine.shot('files-search')
    check('a search finds a file in another folder', 'letter.txt' in seen, seen[:600])
    machine.close_all()


def comes_back(machine):
    """The page stops during a copy, and then the program below all windows."""
    machine.user('mkdir -p Long/From Long/To; dd if=/dev/urandom of=Long/From/large bs=1M count=40 status=none')
    # It rests from its first moment, so it is there for as long as the trial needs it.
    machine.page('''
      await call('files.pause', 7, true);
      call('files.transfer', { job: 7, kind: 'copy', paths: ['Long/From'], to: 'Long/To' }).catch(() => {});
      await wait(1500);
    ''')
    machine.run('pkill -9 -f type=[r]enderer')
    time.sleep(3)
    ready(machine)
    text = machine.page("await until(() => one('#file-jobs'), 15000); return one('#file-jobs')?.innerText ?? ''", 30)
    machine.shot('copy-goes-on')
    check('a copy that goes on has its panel again', 'Copying files' in text and 'Continue' in text, text)
    machine.page("""one('#file-jobs [data-action="jobs:pause"]')?.click(); await until(() => !one('#file-jobs'), 20000)""", 40)
    same = machine.user('cmp Long/From/large Long/To/From/large && echo same || true').strip()
    check('it can be continued, and the copy is whole', same == 'same', same)

    before = machine.run('pgrep -x labwc | head -1').strip()
    for _ in range(2):
        machine.run('pkill -9 -x labwc; sleep 3')
        ready(machine)
    after = machine.run('pgrep -x labwc | head -1').strip()
    check('the desktop comes back when everything below it stops', after and after != before, (before, after))
    said = machine.run('journalctl -b --no-pager -o cat | grep -c "did not end by itself\\|could not be moved away" || true').strip()
    print(f'  the browser from before had to be ended {said} times')
    machine.shot('desktop-again')


def tags(machine):
    # "Old.txt" has the label of an older version, and "Other.txt" a tag of another desktop.
    machine.user('mkdir -p Tagged; cd Tagged; touch Old.txt Other.txt New.txt; python3 -c \'import os; os.setxattr("Old.txt", "user.universal-os.tag", b"red"); os.setxattr("Other.txt", "user.xdg.tags", b"Holiday")\'')
    found = machine.page('''
      const tagsIn = async (folder) => Object.fromEntries((await call('files.list', folder, false)).map(({ name, tags }) => [name, tags]));
      const before = await tagsIn('Tagged');
      const work = (await call('tags.save', '', 'Work', 'gray')).find(({ name }) => name === 'Work').id;
      const told = await call('files.tags', 'Tagged/New.txt', ['blue', work]);
      await call('tags.save', work, 'Office', 'green');
      const renamed = await tagsIn('Tagged');
      await call('files.rename', 'Tagged/New.txt', 'Newer.txt');
      return { before, work, told, renamed, moved: await tagsIn('Tagged') };
    ''')
    work = found['work']
    check('the label of an older version is a tag', found['before']['Old.txt'] == ['red'], found)
    check('a tag of another desktop is there', found['before']['Other.txt'] == ['=Holiday'], found)
    check('a file keeps two tags when one of them and the file get a new name', found['renamed']['New.txt'] == found['moved']['Newer.txt'] == ['blue', work], found)

    def names():
        return machine.user('python3 -c \'import os; print(os.getxattr("Tagged/Newer.txt", "user.xdg.tags").decode())\'').strip()

    def becomes(wanted):
        for _ in range(30):
            if names() == wanted:
                return True
            time.sleep(1)
        return False

    check('the new name of a tag is written at the file', becomes('Blue,Office'), names())
    machine.page("act('window:open', 'files'); await wait(800); act('files:go', 'tag-blue'); await wait(2500)")
    machine.shot('tags')
    check('a tag shows its files', machine.page("return one('.window[data-window^=\"files\"]').innerText.includes('Newer.txt')"))
    machine.page(f"await call('tags.remove', '{work}')")
    check('a deleted tag is taken off the file', becomes('Blue'), names())
    machine.close_all()


def share(machine):
    machine.user("mkdir -p Shared; printf 'some words' > 'Shared/Plan 1 & 2.txt'")
    # The page of the desktop runs in the same browser as the pages of messengers.
    found = machine.page('''
      const field = document.createElement('textarea');
      document.body.append(field);
      const pasted = new Promise((done) => field.addEventListener('paste', async ({ clipboardData }) => {
        done(await Promise.all([...clipboardData.files].map(async (file) => [file.name, await file.text()])));
      }));
      await call('files.toClipboard', ['Shared/Plan 1 & 2.txt'], true);
      await wait(800);
      field.focus();
      await call('paste');
      const files = await Promise.race([pasted, wait(5000)]);
      field.remove();
      return { files, inFiles: await call('files.fromClipboard') };
    ''')
    check('a copied file is pasted into a page as a file', found['files'] == [['Plan 1 & 2.txt', 'some words']], found)
    check('Files can paste it too', found['inFiles'].get('paths') == ['Shared/Plan 1 & 2.txt'], found)


def disk_image(machine):
    folder = f'{machine.folder}/iso'
    os.makedirs(folder, exist_ok=True)
    with open(f'{folder}/inside.txt', 'w') as out:
        out.write('inside\n')
    subprocess.run(['xorriso', '-as', 'mkisofs', '-quiet', '-J', '-R', '-V', 'TRIAL', '-o', f'{machine.folder}/small.iso', folder], check=True, stderr=subprocess.DEVNULL)
    with open(f'{machine.folder}/small.iso', 'rb') as file:
        machine.put(f'{HOME}/small.iso', file.read(), owner='live', mode='644')
    found = machine.page(f'''
      const opened = await call('disks.image', 'small.iso');
      const disk = await until(async () => JSON.stringify(await call('disks.list')).includes('TRIAL'), 10000);
      return {{ opened, disk }};
    ''')
    check('an ISO file opens as a disk', found['disk'], found)
    inside = machine.run("find /media /run/media /mnt -name inside.txt 2> /dev/null | head -1 || true").strip()
    check('its files are there', bool(inside), machine.run('findmnt -rn | tail -5'))


def notes(machine):
    machine.page('''
      act('window:open', 'notes');
      await wait(800);
      act('notes:new-with', 'Shopping\\nMilk and bread');
      await wait(1200);
    ''')
    found = machine.page(f'''
      const sent = await call('notes.export', 'Documents', 'Out', {{ files: [{{ name: 'a.md', text: 'One' }}, {{ name: 'a.md', text: 'Two' }}] }});
      const there = await call('online.notes', {{}});
      return {{ sent, there, text: one('.window[data-window="notes"]').innerText }};
    ''')
    check('a text becomes a note', 'Milk and bread' in found['text'], found['text'][:300])
    check('notes are written as files', len(machine.run(f"find {HOME}/Documents -name '*.md'").split()) >= 2, machine.run(f'find {HOME}/Documents'))
    check('notes go nowhere without an account', found['there'] is None, found['there'])
    machine.page("act('font:open', 'notes'); await wait(1200)")
    machine.shot('font-panel')
    check('the panel of fonts has fonts', machine.page("return document.body.innerText.includes('DejaVu') || all('[data-action^=\"font:\"]').length > 5"))
    machine.close_all()


def tabs(machine):
    found = machine.page('''
      const names = (app) => all(`.window[data-window="${app}"] .tab b`).map((tab) => tab.textContent);
      const press = (node) => node.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
      act('window:open', 'notes');
      await wait(800);
      act('notes:new-with', 'First\\nin one tab');
      await wait(800);
      act('notes:new-with', 'Second\\nin another');
      await wait(800);
      press(all('.note-row').find((row) => row.innerText.includes('First')));
      await wait(800);
      const notes = names('notes');
      act('tabs:step', '-1');
      await wait(600);
      const text = one('#note-text').innerText;
      act('window:open', 'photos');
      await wait(1000);
      press(one('.photos .sidebar [data-value="favorites"]'));
      await wait(800);
      return { notes, text, photos: names('photos') };
    ''')
    machine.shot('tabs')
    check('a middle click opens a note in a new tab', found['notes'] == ['Second', 'First'], found)
    check('each tab has its own note', 'in another' in found['text'], found)
    check('Photos has tabs', len(found['photos']) == 2, found)
    machine.close_all()


def terminal(machine):
    program = '/usr/libexec/universal-os/terminal'
    shells = lambda: int(machine.run('pgrep -c -P "$(pgrep -f "[u]niversal-os/terminal" | head -1)" || true').strip() or 0)
    machine.python(saver.START, program)
    time.sleep(5)
    machine.keys('ctrl', 'shift', 't')
    time.sleep(2)
    check('each tab of the terminal has a shell', shells() == 2, shells())
    machine.types('sleep 300\n')
    time.sleep(1)
    machine.keys('ctrl', 'shift', 'w')
    time.sleep(1.5)
    machine.shot('terminal')
    check('a tab with something running asks before it closes', shells() == 2, shells())
    machine.keys('esc')
    time.sleep(0.5)
    machine.run('pkill -f "[u]niversal-os/terminal" || true')
    time.sleep(1)


def drawing(machine):
    place = machine.page('''
      act('window:open', 'drawing');
      const sheet = await until(() => one('.window[data-window="drawing"] canvas'));
      await wait(800);
      return middle(sheet);
    ''')
    x, y = place
    machine.step(f'drag:{x - 120},{y - 60},{x + 120},{y + 60}')
    time.sleep(2)
    machine.shot('drawing')
    # Unsaved, and then the desktop ends as after a crash.
    kept = machine.page("return until(async () => (await call('drawing.kept')).length, 40000)", 60)
    check('an unsaved drawing is kept', bool(kept), kept)
    # First only the page stops, then everything.
    machine.run('pkill -9 -f type=[r]enderer')
    time.sleep(3)
    ready(machine)
    check('the page comes back when it stops by itself', machine.page("return Boolean(one('#dock'))"))
    machine.shot('page-again')
    machine.run('systemctl kill -s KILL universal-os.service; sleep 2; systemctl reset-failed universal-os.service; systemctl restart universal-os.service', 90)
    ready(machine)
    machine.page("act('window:open', 'drawing'); await wait(2500)")
    machine.shot('drawing-after-crash')
    check('it is still there after a crash', machine.page("return (await call('drawing.kept')).length > 0"))
    machine.close_all()


def music(machine):
    folder = f'{machine.folder}/songs'
    os.makedirs(folder, exist_ok=True)
    for number, (title, artist, album) in enumerate([('First Song', 'Mona', 'Sea'), ('Second Song', 'Mona', 'Sea'), ('أغنية', 'فيروز', 'مساء')], 1):
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', f'sine=frequency={300 * number}:duration=20', '-metadata', f'title={title}', '-metadata',
                        f'artist={artist}', '-metadata', f'album={album}', '-metadata', f'track={number}', f'{folder}/{number}.flac'], check=True)
        with open(f'{folder}/{number}.flac', 'rb') as file:
            machine.put(f'{HOME}/Music/{number}.flac', file.read(), owner='live', mode='644')
    text = machine.page('''
      act('window:open', 'music');
      // The list fills step by step.
      await until(() => ['Mona', 'مساء'].every((word) => one('.window[data-window="music"]').innerText.includes(word)), 20000);
      return one('.window[data-window="music"]').innerText;
    ''', 40)
    check('the albums have the names from the files', 'Mona' in text and 'مساء' in text, text[:400])
    state = machine.page('''
      one('[data-action="music:go"][data-value^="albums "]').click();
      await until(() => one('[data-action="music:play"]'));
      one('[data-action="music:play"]').click();
      await wait(3500);
      return call('player.state');
    ''')
    machine.shot('music')
    check('music plays', bool(state) and 'flac' in json.dumps(state, ensure_ascii=False), state)
    machine.page("await call('player.run', 'stop').catch(() => null)")
    machine.close_all()


def automations(machine):
    machine.user('mkdir -p Trial; echo large > Trial/large')
    # Like somebody who has just signed in on an installed system. Only there something starts.
    machine.run(f'rm -f /run/user/1000/universal-os-started; touch {PLACE}/as-installed')
    settings(machine, 'automations', automations=[
        {'id': 1, 'name': 'Trial', 'look': 'star', 'color': 'blue', 'when': {'on': 'hand'}, 'steps': [
            {'do': 'app', 'target': 'calculator'}, {'do': 'look', 'theme': 'light'}, {'do': 'volume', 'value': 30},
            {'do': 'copy', 'text': 'from the automation'}, {'do': 'wait', 'seconds': 1}, {'do': 'say', 'text': 'All steps are done'}, {'do': 'app', 'target': 'clock'}]},
        {'id': 2, 'name': 'Pack', 'look': 'star', 'color': 'green', 'when': {'on': 'hand'}, 'steps': [{'do': 'pack', 'format': 'zip'}]},
        {'id': 3, 'name': 'In the evening', 'look': 'moon', 'color': 'purple', 'when': {'on': 'login'}, 'steps': [{'do': 'app', 'target': 'weather'}]},
    ])
    check('one starts after signing in', machine.page("return until(() => Boolean(one('.window[data-window=weather]')), 20000)", 40))
    machine.run(f'rm {PLACE}/as-installed')
    found = machine.page('''
      act('window:open', 'automations');
      await wait(900);
      act('automations:run', '1');
      const done = await until(() => Boolean(one('.window[data-window=clock]')), 15000);
      return { done, opened: Boolean(one('.window[data-window="calculator"]')), theme: document.documentElement.dataset.theme ?? document.documentElement.className };
    ''')
    machine.shot('automations')
    check('all steps run', found['done'], found)
    check('it opens an app', found['opened'], found)
    machine.page(f"act('automations:run-files', JSON.stringify([2, ['Trial/large']])); await wait(5000)")
    packed = machine.run(f'ls {HOME}/Trial').split()
    check('a file is packed', any(name.endswith('.zip') for name in packed), packed)
    machine.close_all()


def locked(machine):
    """A folder with a password: what the disk has while it is closed, and that all comes back."""
    secret = 'the-treasure-is-under-the-tree'
    machine.user(f'mkdir -p Secrets/Deep; echo {secret} > Secrets/letter.txt; seq 200000 > Secrets/Deep/numbers.txt')
    before = machine.run(f'sha256sum < {HOME}/Secrets/Deep/numbers.txt').strip()
    found = machine.page("""
      const key = await call('vault.key');
      const say = (work) => work.then((answer) => ({ answer }), (error) => ({ error: error.message }));
      const lock = await say(call('vault.lock', 'Secrets', { password: 'a long one 7', key }));
      const opened = await say(call('vault.open', 'Secrets', { password: 'a long one 7' }));
      const list = await call('vault.list');
      const close = await say(call('vault.close', 'Secrets', false));
      const wrong = await say(call('vault.open', 'Secrets', { password: 'not this one' }));
      return { key, lock, opened, list, close, wrong };
    """, 90)
    check('a folder gets a password', 'error' not in found['lock'] and 'error' not in found['close'], found)
    inside = machine.run(f'ls -A {HOME}/Secrets').split()
    check('nothing is seen in it while it is closed', inside == ['.locked'], inside)
    check('no word of it is on the disk', not machine.run(f'grep -rl {secret} {HOME} /tmp /var/tmp 2>/dev/null || true').strip(), found)
    check('a wrong password does not open it', 'error' in found['wrong'], found['wrong'])
    machine.page("act('files:open-path', 'Secrets'); await wait(1500)")
    machine.shot('locked-folder')
    again = machine.page(f"""
      const say = (work) => work.then((answer) => ({{ answer }}), (error) => ({{ error: error.message }}));
      return say(call('vault.open', 'Secrets', {{ key: {json.dumps(found['key'])} }}));
    """, 60)
    # Only the person sees into the open folder, root does not.
    after = machine.user(f'cat {HOME}/Secrets/letter.txt; sha256sum < {HOME}/Secrets/Deep/numbers.txt').split('\n')
    check('the recovery key opens it, and everything is the same', after[:2] == [secret, before], (again, after))
    # A program works in it: it must not lose what it writes.
    machine.python(saver.START, 'sh', '-c', f'exec 3>>{HOME}/Secrets/open.txt; sleep 25')
    time.sleep(2)
    busy = machine.page("return call('vault.close', 'Secrets', false).then((answer) => ({ answer }), (error) => ({ error: error.message }))", 60)
    check('it stays open while a program writes in it', 'letter.txt' in machine.user(f'ls {HOME}/Secrets'), busy)
    machine.close_all()


MARKED = r"""
import os, subprocess
first = subprocess.run(['pgrep', '-of', '^/opt/brave.com/brave/brave --user-data-dir=.*/universal-os/shell '], capture_output=True, text=True).stdout.strip()
parents = {}
for number in filter(str.isdigit, os.listdir('/proc')):
    try:
        parents[number] = open(f'/proc/{number}/stat').read().rsplit(')', 1)[1].split()[1]
    except OSError:
        pass
def belongs(number):
    while number in parents and number != first:
        number = parents[number]
    return number == first
places = {open(f'/proc/{number}/cgroup').read().split('::')[1].strip() for number in parents if belongs(number)}
print(*places, 'yes' if places and not any('/app.slice/' in path for path in places) else 'no')
"""

HUNGRY = """
import os, time
parts = []
while True:
    parts.append(bytearray(os.urandom(8 << 20)))
    # All of it is in use, so nothing can be put aside.
    for part in parts:
        for place in range(0, len(part), 4096):
            part[place] ^= 1
"""


def little_memory(machine):
    """What the system needs by itself, on the computer with 2 GB. The trial itself takes about 25 MB of it."""
    def used():
        time.sleep(20)
        print(machine.run('cat /sys/kernel/mm/transparent_hugepage/enabled /proc/sys/vm/min_free_kbytes; ps -eo rss,args --sort=-rss --no-headers | grep -E "type=|bridge" | cut -c1-110 | head -12'))
        return int(machine.run("awk '/MemTotal/ {all = $2} /MemAvailable/ {print int((all - $2) / 1024)}' /proc/meminfo"))

    again(machine)
    begin = used()
    for app in 'files notes reminders calendar photos music mail messages calculator weather activity'.split():
        machine.page(f"act('window:open', '{app}'); await wait(900)", 40)
    full = used()
    machine.close_all()
    end = used()
    print(f'  in use: {begin} MB, with 11 windows {full} MB, and {end} MB after they were closed')
    check('the desktop needs little memory', begin < 480, begin)
    check('11 windows need little memory', full < 570, full)
    check('closed windows give their memory back', end < begin + 60, end)
    check('nothing for sound runs before it is needed', not machine.run('pgrep -f [a]udio.mojom.AudioService || true').strip())


def full_memory(machine):
    """An app takes all the memory. It is closed, the desktop stays, and a notice says it."""
    check('the computer knows how long programs wait for memory', machine.run('cat /proc/pressure/memory || true').startswith('some'))
    check('the guard runs', machine.run('systemctl is-active systemd-oomd || true').strip() == 'active')
    print(machine.run('oomctl || true'))
    user = '/sys/fs/cgroup/user.slice/user-1000.slice'
    low = machine.run(f'cat {user}/../memory.low {user}/memory.low {user}/user@1000.service/memory.low {user}/user@1000.service/session.slice/memory.low {user}/session-*.scope/memory.low').split()
    check('the desktop has memory that apps do not take', len(low) >= 5 and '0' not in low, low)
    check('the compositor waits for apps that do not listen', machine.run('grep -c /patience.so /proc/$(pgrep -ox labwc)/maps || true').strip() not in ('', '0'))
    check('the compositor moves the windows of apps', machine.run('grep -c /motion.so /proc/$(pgrep -ox labwc)/maps || true').strip() not in ('', '0'))
    check('the page knows that', machine.run("grep -lsz 'motion=composito[r]' /proc/[0-9]*/cmdline | head -n 1 || true").strip() != '')
    check('nothing else is loaded into the programs that it starts', machine.run("grep -lsz ^LD_PRELOAD= /proc/[0-9]*/environ | grep -v \"^/proc/$(pgrep -ox labwc)/\" || true").strip() == '')
    # Of the browser that shows the desktop, no part may be in a group between those of the apps.
    machine.put(f'{PLACE}/marked.py', MARKED.encode(), owner='root', mode='644')
    marked = machine.run(f'python3 {PLACE}/marked.py').strip()
    check('the desktop itself is never closed for it', marked.endswith('yes'), marked)
    rights = machine.page("return Promise.all(['clipboard-read', 'camera'].map((name) => navigator.permissions.query({ name }).then(({ state }) => state)))")
    check('the page may copy, and may not look', rights[0] == 'granted' and rights[1] != 'granted', rights)
    before = machine.run('pgrep -f "^/usr/libexec/universal-os/bridge" | head -1').strip()
    machine.put(f'{PLACE}/hungry.py', HUNGRY.encode(), owner='root', mode='644')
    machine.user(f'systemd-run --user --quiet --scope --slice=app.slice --unit=uos-app-trial python3 {PLACE}/hungry.py > /dev/null 2>&1 < /dev/null &')
    begin, slowest, is_there = time.time(), 0, True
    while is_there and time.time() - begin < 300:
        time.sleep(3)
        asked = time.time()
        try:
            is_there = bool(machine.run('pgrep -f hungry.py$ || true', 60).strip())
        except (RuntimeError, OSError) as error:
            print('  no answer:', str(error)[:200])
        slowest = max(slowest, time.time() - asked)
    print(f'  closed after {time.time() - begin:.0f} s, the slowest answer took {slowest:.0f} s')
    print(machine.run('journalctl -b --no-pager -o cat -u systemd-oomd | tail -5; journalctl -b --no-pager -o cat -t universal-os-shell -g "memory is almost full" | tail -3; journalctl -b --no-pager -k -g "Out of memory" | tail -5 || true'))
    check('the app is closed', not is_there)
    check('the computer always answered', slowest < 30, f'{slowest:.0f} s')
    check('the desktop is the same one', machine.run('pgrep -f "^/usr/libexec/universal-os/bridge" | head -1').strip() == before)
    # The card itself is drawn by another program and leaves again. The list keeps what it said.
    said = machine.page("""
      const list = one('#notification-center');
      if (list.hidden) one('#clock').click();
      const said = await until(() => list.innerText.includes('The memory of this computer was full'), 20000);
      return said || list.innerText.slice(0, 600);
    """, 40)
    machine.shot('full-memory')
    check('a notice says it', said is True, said)


def chats(machine):
    """A service stands beside the list of Messages, goes with it, and its notifications are in the list."""
    settings(machine, 'apps', installed=['wa'])
    settings(machine, 'settings', messagesBeside=True, messagesAwake=[])
    found = machine.page("""
      act('messages:new-sms', 'Words from another app');
      await until(() => one('.window[data-window="messages"]'));
      await wait(1500);
      const text = one('.window[data-window="messages"]').innerText;
      act('messages:open-service', 'wa');
      const win = await until(async () => (await call('windows.list')).find(({ app }) => app.includes('web.whatsapp.com')), 60000);
      await wait(4000);
      const box = one('.window[data-window="messages"]').getBoundingClientRect();
      return { text, app: win?.app, part: box.width / innerWidth, beside: one('.window[data-window="messages"]').classList.contains('beside') };
    """, 120)
    machine.shot('chats')
    check('a new message can begin in another app', 'phone' in found['text'], found['text'])
    check('the service opens beside the list', bool(found['app']) and found['beside'] and found['part'] < 0.4, found)
    zones = machine.page("return call('windows.zones')")
    check('the service has the rest of the screen', zones == ['rightTwoThirds'], zones)
    machine.python(saver.START, 'gdbus', 'call', '--session', '--dest', 'org.freedesktop.Notifications', '--object-path', '/org/freedesktop/Notifications',
        '--method', 'org.freedesktop.Notifications.Notify', 'Brave', '0', '', 'Ada', 'web.whatsapp.com\n\nSee you at ten', '[]', "{'desktop-entry': <'brave-browser'>}", '8000')
    time.sleep(2)
    row = machine.page("return one('.window[data-window=\"messages\"] [data-key=\"wa\"]')?.innerText")
    check('the list says who wrote', 'Ada: See you at ten' in (row or ''), row)
    left = machine.page("act('window:close', 'messages'); await wait(5000); return call('windows.list')", 30)
    check('the service closes with Messages', not left, left)
    machine.close_all()


# A web app with two pages: on one the link has the keys, and the other presses a hidden link itself.
LINKS = r'''
import http.server
LINK = '<a id="a" href="http://localhost:8099/{}" target="_blank" rel="noopener noreferrer">A link</a>'
HIDDEN = """<button id="a" onclick="const link = document.createElement('a'); Object.assign(link,
  {href: 'http://localhost:8099/hidden', target: '_blank', rel: 'noopener noreferrer'}); document.body.append(link); link.click(); link.remove()">Go</button>"""
class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = HIDDEN if self.path == '/second' else LINK.format('plain')
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.end_headers()
        self.wfile.write(f'<title>Trial</title>{body}<script>a.focus()</script>'.encode())
http.server.ThreadingHTTPServer(('127.0.0.1', 8099), Page).serve_forever()
'''


def web_links(machine):
    """A link in a web app opens in the browser that System Settings names, and an app that hangs can be ended."""
    machine.put(f'{PLACE}/links.py', LINKS.encode(), owner='root', mode='644')
    machine.run(f'systemd-run --quiet --collect --unit=trial-links python3 {PLACE}/links.py')
    # The other browser only writes down what it was given.
    machine.user('mkdir -p .local/share/applications')
    entry = f"""[Desktop Entry]
Type=Application
Name=Trial Browser
Exec={HOME}/trial-browser %u
MimeType=x-scheme-handler/http;x-scheme-handler/https;text/html;
"""
    machine.put(f'{HOME}/trial-browser', f'#!/bin/sh\nprintf "%s\\n" "$1" >> {HOME}/links-given\n'.encode(), owner='live', mode='755')
    machine.put(f'{HOME}/.local/share/applications/trial-browser.desktop', entry.encode(), owner='live', mode='644')
    machine.user('xdg-mime default trial-browser.desktop x-scheme-handler/http x-scheme-handler/https text/html')
    windows = "(await call('windows.list')).filter(({ app }) => app.includes('brave'))"
    leave = f"for (const {{ id }} of {windows}) await call('windows.act', id, 'close'); await until(async () => !{windows}.length); await wait(1500)"
    # A paper that was printed before may still be open in Brave.
    machine.page(leave)
    for page, wanted in (('first', 'plain'), ('second', 'hidden')):
        shown = machine.page(f"""
          await call('web.launch', 'http://127.0.0.1:8099/{page}', 'web-trial', 'Trial');
          await until(async () => {windows}.length, 40000);
          await wait(4000);
          return {windows};
        """, 60)
        check(f'the web app opens ({page})', len(shown) == 1, shown)
        machine.keys('ret')
        time.sleep(4)
        given = machine.user('cat links-given 2> /dev/null || true').split()
        check(f'the browser of the person gets the link ({page})', given[-1:] == [f'http://localhost:8099/{wanted}'], given)
        after = machine.page(f'return {windows}')
        check(f'Brave opens no second window ({page})', [one['id'] for one in after] == [one['id'] for one in shown], after)
        machine.shot(f'web-link-{page}')
        machine.page(leave)
    machine.user('rm -f trial-browser links-given .local/share/applications/trial-browser.desktop .config/mimeapps.list')
    machine.run('systemctl stop trial-links')

    machine.page(f"act('dock:open', 'browser'); await until(async () => {windows}.length, 40000); await wait(5000)", 60)
    brave = machine.run("ps -u live -o pid=,args= | awk '$2 == \"/opt/brave.com/brave/brave\" && !/--type=/ && !/--user-data-dir=/ {print $1; exit}'").strip()
    machine.run(f'kill -STOP {brave}')
    said = machine.page("""
      act('window:close', 'browser');
      await wait(10000);
      const list = one('#notification-center');
      if (list.hidden) one('#clock').click();
      await wait(800);
      return list.innerText;
    """, 40)
    machine.shot('stays-open')
    check('an app that hangs is said to be open', 'Brave is still open' in said, said[:300])
    left = machine.page(f"act('force-quit:do', 'browser'); await until(async () => !{windows}.length, 8000); return {windows}")
    check('Force Quit ends it', not left, left)
    machine.close_all()


def screenshots(machine):
    """A picture of the screen is saved and copied. When it is changed, so is the copy, but only as long as it is there."""
    display = machine.run("ls /run/user/1000 | grep -E '^wayland-[0-9]+$' | head -n 1").strip()
    paste = lambda words: machine.user(f'env WAYLAND_DISPLAY={display} wl-paste {words} 2>&1 || true')
    machine.page("return call('clipboard.put', 'before')")
    machine.step('key:print')
    time.sleep(4)
    machine.shot('screenshot')
    path = machine.user('ls -t Pictures/Screenshots/*.png | head -n 1').strip()
    check('a picture of the screen is saved', path.endswith('.png'), path)
    same = lambda: machine.user(f"env WAYLAND_DISPLAY={display} wl-paste --type image/png | cmp - '{path}' && echo same || true").strip() == 'same'
    check('it is on the clipboard at once', paste('--list-types').split() == ['image/png'] and same(), paste('--list-types'))

    change = "await call('capture.save', " + json.dumps(path) + """, await new Promise((done) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 20, height: %d });
      canvas.getContext('2d').fillRect(0, 0, 9, 9);
      done(canvas.toDataURL('image/png').split(',')[1]);
    }))"""
    machine.page(change % 10)
    check('a changed picture takes the place of the copy', machine.run(f"stat -c %s '{HOME}/{path}'").strip().isdigit() and same())
    machine.page("return call('clipboard.put', 'words of mine')")
    machine.page(change % 12)
    check('what was copied later stays', paste('--no-newline') == 'words of mine', paste('--no-newline'))


def reports(machine):
    """A program stops by itself. The report is shown, and has no names and places."""
    machine.user('mkdir -p "Private Papers"')
    tell = lambda: (machine.python(saver.START, 'gdbus', 'call', '--session', '--dest', 'org.freedesktop.Notifications', '--object-path', '/org/freedesktop/Notifications',
        '--method', 'org.freedesktop.Notifications.Notify', 'Trial', '0', '', 'A message', 'Some words', '[]', '{}', '8000'), time.sleep(4))
    tell()
    machine.shot('message')
    machine.run("pkill -SEGV -f '^/usr/libexec/universal-os/overlay'")
    time.sleep(2)
    tell()
    machine.shot('message-again')
    check('what lies above the windows comes back', bool(machine.run("pgrep -f '^/usr/libexec/universal-os/overlay' || true").strip()))
    trouble = machine.page("return call('report.trouble')")
    check('the computer noticed it', any(stop['program'] == 'overlay' for stop in trouble), trouble)
    machine.page("""
      const [stop] = (await call('report.trouble')).filter(({ program }) => program === 'overlay');
      act('report:open', `overlay ${stop.time}`);
      await wait(2500);
    """)
    machine.shot('report')
    text = machine.page("return all('.window[data-window=\"report\"] textarea').map((field) => field.value).join('\\n')")
    print('  report: ' + text.replace('\n', ' | ')[:900])
    name = machine.run('hostname').strip()
    check('the report says what stopped', 'Stopped unexpectedly: ' in text and 'Version' in text, text)
    check('it has no names and places', not any(word in text for word in (HOME, 'Private Papers', name)), text)
    buttons = machine.page("return all('.window[data-window=\"report\"] button').map((button) => button.innerText.trim()).filter(Boolean)")
    check('the ways are there', any('GitHub' in button for button in buttons) and any('Copy' in button for button in buttons), buttons)
    machine.close_all()


def words(machine):
    settings(machine, 'settings', correctWords=True, correctLanguages=['ar', 'en'])
    place = machine.page('''
      act('window:open', 'editor');
      const field = await until(() => one('.window[data-window="editor"] textarea, .window[data-window="editor"] [contenteditable]'));
      await wait(1500);
      return middle(field);
    ''')
    machine.click(*place)
    machine.types('I recieve teh letter ')
    time.sleep(1.5)
    read = "const field = one('.window[data-window=\"editor\"] textarea, .window[data-window=\"editor\"] [contenteditable]'); return field.value ?? field.innerText"
    text = machine.page(read)
    check('wrong words are put right', 'receive' in text and ' the ' in text, text)
    machine.shot('correction')
    machine.types('teh ')
    machine.keys('backspace')
    time.sleep(1)
    text = machine.page(read)
    check('Backspace brings the word back', text.rstrip().endswith('teh'), text)
    machine.close_all()
    # A terminal has to get what is typed, also when it is wrong.
    machine.python(saver.START, saver.TERMINAL, '--', 'sh', '-c', f'read line; echo "$line" > {HOME}/typed')
    time.sleep(6)
    machine.shot('terminal')
    machine.types('teh recieve \n')
    time.sleep(2)
    machine.shot('terminal-after')
    text = machine.run(f'cat {HOME}/typed || true').strip()
    check('a terminal gets what was typed', text == 'teh recieve', text)
    settings(machine, 'settings', correctWords=False)


def spelling(machine):
    """Wrong words have a line, in both languages, and a right click repairs them."""
    settings(machine, 'settings', spelling=True, correctWords=False, layouts=['us', 'ara'], ownWords=['mostafo'])
    found = machine.page("return call('spell.check', ['ar', 'en'], ['recieve', 'letter', 'wrold', 'هاذا', 'جميل', 'بيقولوا'])")
    check('wrong words are told from right ones', sorted(found) == sorted(['recieve', 'wrold', 'هاذا']), found)
    place = machine.page('''
      act('window:open', 'editor');
      const field = await until(() => one('.window[data-window="editor"] textarea'));
      await wait(1500);
      return middle(field);
    ''')
    machine.click(*place)
    machine.types('I recieve a letter from mostafo and teh wrold ')
    marks = "[...(CSS.highlights.get('spelling') ?? [])]"
    words = machine.page(f"await until(() => {marks}.length > 2); return {marks}.map(String)")
    check('they have a line, and own words have none', words == ['recieve', 'teh', 'wrold'], words)
    machine.shot('spelling')
    box = machine.page(f"const box = {marks}[0].getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]")
    machine.step(f'right:{int(box[0])},{int(box[1])}')
    names = machine.page('''
      await until(() => one('#context-menu [data-action="spelling:use"]'));
      return all('#context-menu [data-action="spelling:use"]').map((button) => button.innerText.trim());
    ''')
    machine.shot('spelling-menu')
    check('a right click has suggestions', 'receive' in names, names)
    text = machine.page(f"""
      all('#context-menu [data-action="spelling:use"]')[{names.index('receive') if 'receive' in names else 0}].click();
      await wait(800);
      return one('.window[data-window="editor"] textarea').value;
    """)
    check('a suggestion takes the place of the word', text.startswith('I receive a letter'), text)
    known = machine.page("return [await call('word.look', 'houses'), await call('word.look', 'كتاب')]")
    check('words are known without the internet', bool(known[0]['parts']) and known[0]['word'] == 'house' and bool(known[0]['arabic']) and 'book' in known[1]['english'], str(known)[:600])
    # The desktop tells other apps some time after the start.
    time.sleep(45)
    own = machine.run(f"cat {HOME}/.config/enchant/en_US.dic || true")
    check('other apps know the own words', 'mostafo' in own, own)
    machine.close_all()


def sound_check(machine):
    """A virtual computer may have no sound card. The check has to tell what is there."""
    facts = machine.page("return call('sound-check.look')")
    check('the sound answers', facts['answers'] is True, facts)
    read = "(one('.sound-step')?.innerText ?? '')"
    if facts['output']:
        machine.page("await call('sound-check.level', 'output', 40, true)")
    text = machine.page(f"""
      act('settings:open', 'sound-check');
      await until(() => one('.sound-step'));
      act('sound-check:kind', 'silent');
      await until(() => !one('[data-action="sound-check:kind"]') && !{read}.startsWith('Searching'));
      return {read};
    """)
    machine.shot('sound-check')
    if not facts['output']:
        check('it says what is missing', 'no speakers' in text or 'two notes' in text, text)
    else:
        check('it finds that the sound is off', 'turned off' in text, text)
        text = machine.page(f"act('sound-check:repair'); await until(() => {read}.includes('two notes')); return {read}")
        now = machine.page("return (await call('sound-check.look')).output")
        check('it turns the sound on', now == {'volume': 40, 'muted': False}, now)
        now = machine.page("act('sound-check:undo', '0'); await wait(3000); return (await call('sound-check.look')).output")
        check('and undoes that', now == {'volume': 40, 'muted': True}, now)
        machine.page("await call('sound-check.level', 'output', 40, false)")
    # Nothing at all, as long as nothing was ever used.
    uses = machine.page("return call('uses.now')")
    check('nothing listens', not (uses or {}).get('microphone'), uses)
    machine.close_all()


def emoji(machine):
    font = machine.run("fc-match emoji family file; fc-list | grep -ci emoji").strip()
    print('  ' + font.replace('\n', ' '))
    check('the new emoji are used', 'universal-os' in font.lower() or 'fluent' in font.lower(), font)
    # Letters of every script, and none of them changes the font of the others.
    far = machine.run("for one in zh-cn ja ko ar he hi th; do echo $one $(fc-list :lang=$one file | wc -l); done; fc-match sans-serif; fc-match sans-serif:lang=ar")
    counts = [line.split() for line in far.splitlines()[:7]]
    check('texts of every script can be read', len(counts) == 7 and all(count != '0' for _, count in counts), far)
    check('and Latin and Arabic keep their fonts', 'wqy' not in far.lower().split('th ', 1)[-1], far)
    machine.keys('meta_l', 'dot')
    time.sleep(3)
    machine.shot('emoji')
    machine.keys('esc')


def right_click(machine):
    place = machine.page("act('window:open', 'files'); await wait(1200); return middle(one('.window[data-window=\"files\"]'))")
    down = lambda is_down: machine.ask('input-send-event', events=[{'type': 'key', 'data': {'down': is_down, 'key': {'type': 'qcode', 'data': 'ctrl'}}}])
    settings_before = machine.page("return Boolean(one('#context-menu:not([hidden])'))")
    machine.step(f'right:{place[0]},{place[1]}')
    time.sleep(1)
    check('the right button opens a menu', machine.page("return Boolean(one('#context-menu')?.innerText.length)"), settings_before)
    machine.keys('esc')
    down(True)
    machine.click(*place)
    down(False)
    time.sleep(1)
    machine.shot('ctrl-click')
    machine.keys('esc')
    machine.close_all()


def services(machine):
    found = machine.page('''
      act('window:open', 'editor');
      const field = await until(() => one('.window[data-window="editor"] textarea, .window[data-window="editor"] [contenteditable]'));
      await wait(800);
      field.focus();
      document.execCommand('insertText', false, 'four words in here');
      field.select?.();
      await wait(200);
      return true;
    ''')
    # The menu remembers what was marked when it opened.
    machine.page('''
      all('#menu-bar button, header button').find((node) => node.innerText.trim() === 'Text Editor')?.click();
      await wait(500);
      act('services:do', 'note');
      await wait(1500);
    ''')
    machine.shot('services')
    check('a service makes a note of the marked text', machine.page("return (one('.window[data-window=\"notes\"]')?.innerText ?? '').includes('four words in here')"), found)
    machine.close_all()


def airplane(machine):
    if 'FATAL' in machine.run('modprobe mac80211_hwsim radios=1 2>&1 || true'):
        print('  this kernel has no Wi-Fi for trials')
        return
    time.sleep(6)
    machine.page("await call('radios.set', { wifi: false, bluetooth: false, mobile: false }).catch((error) => String(error))")
    print('  ' + machine.run('nmcli -t radio; rfkill -no TYPE,SOFT 2> /dev/null || true').replace('\n', ' '))
    machine.page("act('settings:open', 'network'); await wait(1500)")
    machine.shot('airplane')
    machine.close_all()


# A router on the second of two radios that exist only in memory: channel 13 and WPA2, as in many homes.
ROUTER = r'''
modprobe -r mac80211_hwsim mac80211 cfg80211 2> /dev/null
modprobe cfg80211 ieee80211_regdom=EG
modprobe mac80211_hwsim radios=2 && sleep 5
set -- $(ls -d /sys/devices/virtual/mac80211_hwsim/*/net/* | xargs -n 1 basename)
nmcli device set "$2" managed no
printf '%s\n' 'country=EG' 'network={' 'ssid="Trial of Wi-Fi"' 'mode=2' 'frequency=2472' 'key_mgmt=WPA-PSK' 'proto=RSN' 'pairwise=CCMP' 'psk="right-password"' '}' > /run/router.conf
wpa_supplicant -B -i "$2" -c /run/router.conf > /dev/null
ip address add 10.77.0.1/24 dev "$2"
nft insert rule inet filter input iifname "$2" udp dport 67 accept
dnsmasq --conf-file=/dev/null --interface="$2" --bind-interfaces --port=0 --dhcp-range=10.77.0.10,10.77.0.50,1h --dhcp-leasefile=/run/router.leases
sleep 5; ip -brief address show dev "$2"; echo "$1"
'''


def wifi(machine):
    print('  ' + machine.run(ROUTER, may_fail=True).strip().replace('\n', '; '))
    seen = machine.page('''
      for (let i = 0; i < 8; i++) {
        const all = await call('wifi.list', true).catch(() => []);
        const found = all.find(({ name }) => name === 'Trial of Wi-Fi');
        if (found) return found;
        await wait(3000);
      }
    ''', 90)
    is_found = bool(seen and seen['secured'] and not seen['known'])
    check('the Wi-Fi network is found', is_found, seen)
    if not is_found:
        return
    machine.page("act('settings:open', 'wifi'); await wait(4000); act('wifi:join', 'Trial of Wi-Fi'); await wait(800)")
    # A router with a list of devices needs the address of the adapter, and has to see the same one.
    shown = machine.page("return one('.own-address bdi')?.textContent ?? null")
    check('the dialog shows the address of this computer', bool(shown) and shown.count(':') == 5, shown)

    def password(text):
        return machine.page(f'''
          const field = one('#wifi-password');
          field.value = '{text}';
          field.form.requestSubmit();
          await wait(500);
          for (let i = 0; i < 160 && one('#wifi-password')?.form.querySelector('.primary').disabled; i++) await wait(500);
          return one('#wifi-password')?.form.querySelector('p').textContent ?? null;
        ''', 100)

    said = password('wrong-password')
    machine.shot('wifi-wrong')
    check('a wrong password is named in plain words', said == 'The password is not correct', said)
    said = password('right-password')
    time.sleep(4)
    machine.shot('wifi-joined')
    check('the right password joins the network', said is None, said)
    leases = machine.run('cat /run/router.leases')
    check('the network assigned an address', '10.77.0.' in leases, leases)
    check('the router sees the address that was shown', bool(shown) and shown.lower() in leases.lower(), leases)
    check('the network is used again by itself', machine.run("nmcli --terse --get-values connection.autoconnect connection show id 'Trial of Wi-Fi'").strip() == 'yes')
    machine.close_all()


def activity(machine):
    text = machine.page('''
      act('window:open', 'activity');
      await wait(7000);
      return one('.window[data-window="activity"]').innerText;
    ''')
    machine.shot('activity')
    check('Activity shows apps', 'Universal OS' in text and 'MB' in text, text[:400])
    machine.close_all()


def reach(machine):
    found = machine.page("return call('files.reach')")
    print(f'  {len(found.get("apps", found)) if found else 0} apps in the list of folders')
    check('the list of apps and folders is there', found is not None, found)
    check('the page of passwords answers', machine.page("return call('passwords.list').then(() => true, (error) => String(error))") is True)


# A small program of GTK that asks for a file, as "Open" and "Save As" of any app do.
ASKS = r'''
import ctypes, os, sys
gtk = ctypes.CDLL('libgtk-3.so.0')
for name in ('gtk_file_chooser_native_new', 'gtk_file_chooser_get_filename', 'gtk_window_new'):
    getattr(gtk, name).restype = ctypes.c_void_p
gtk.gtk_init(None, None)
window = ctypes.c_void_p(gtk.gtk_window_new(0))
gtk.gtk_window_set_title(window, b'Trial of files')
gtk.gtk_widget_show_all(window)
is_save = sys.argv[1] == 'save'
box = ctypes.c_void_p(gtk.gtk_file_chooser_native_new(b'Trial', window, int(is_save), None, None))
gtk.gtk_file_chooser_set_current_folder(box, os.path.expanduser('~/Trial/Apps').encode())
if is_save:
    gtk.gtk_file_chooser_set_current_name(box, b'new.txt')
answer = gtk.gtk_native_dialog_run(box)
name = gtk.gtk_file_chooser_get_filename(box) if answer == -3 else None
print(answer, ctypes.string_at(name).decode() if name else '-', flush=True)
'''


def files_of_apps(machine):
    """An app that is not ours gets the window of the shell through the portal."""
    machine.put(f'{PLACE}/asks.py', ASKS.encode(), owner='root', mode='644')
    machine.user('mkdir -p Trial/Apps; echo "some words" > Trial/Apps/letter.txt; echo old > Trial/Apps/old.txt')

    def ask(what, code):
        # With the variables of the desktop, which have to send it to the portal.
        machine.python(saver.START, 'bash', '-c', f'python3 {PLACE}/asks.py {what} > {PLACE}-door/{what} 2>&1')
        found = machine.page(f"""
          const box = await until(() => one('#layer .file-dialog'), 15000);
          if (!box) return null;
          const label = box.getAttribute('aria-label');
          const go = async (name) => {{
            const row = await until(() => all('#layer .file-dialog [data-path]').find((node) => node.dataset.path.endsWith(name)));
            row?.dispatchEvent(new MouseEvent('dblclick', {{ bubbles: true }}));
          }};
          const press = () => one('#layer .file-dialog .primary').click();
          {code}
          await wait(1500);
          return {{ label, left: Boolean(one('#layer .file-dialog')), text: one('#layer .file-dialog')?.innerText }};
        """, 60)
        machine.shot(f'files-of-apps-{what}')
        return found, machine.run(f'cat {PLACE}-door/{what}')

    found, answer = ask('open', "await go('/letter.txt');")
    check('an app opens a file in our window', '/Trial/Apps/letter.txt' in answer, [found, answer])
    found, answer = ask('save', "one('#layer .file-dialog [name=name]').value = 'old.txt'; press(); await wait(500); press();")
    check('an app saves over a file after a question', '/Trial/Apps/old.txt' in answer, [found, answer])
    found, answer = ask('cancel', "one('#layer .file-dialog [data-action=\"layer:close\"]').click();")
    check('Cancel reaches the app', '-6 -' in answer.splitlines(), [found, answer])


def unknown_programs(machine):
    """A program that is one file is asked about before the first start, and again when it changed."""
    # A program of the system with the mark of an AppImage. It writes "y" until somebody stops it.
    machine.python(f"""
with open('/usr/bin/yes', 'rb') as file:
    program = bytearray(file.read())
program[8:11] = b'AI' + bytes([2])
with open('{PLACE}-door/trial', 'wb') as file:
    file.write(program)
""")
    machine.user(f'mkdir -p Trial; cp {PLACE}-door/trial Trial/trial.AppImage; chmod 644 Trial/trial.AppImage')
    refused = machine.page("return call('programs.start', 'Trial/trial.AppImage').then(() => 'started', ({ message }) => message)")
    check('it does not start without a question', 'agreed' in refused, refused)
    open_it = "act('files:open-path', 'Trial/trial.AppImage'); const box = await until(() => one('#layer [role=\"alertdialog\"]'), 6000);"
    text = machine.page(f"{open_it} await wait(1000); return box?.innerText ?? ''")
    machine.shot('unknown-program')
    check('the question says what is known', 'not signed' in text and 'Its origin is unknown' in text, text)
    machine.page("one('#layer [data-action=\"programs:start\"]').click(); await wait(3000)")
    runs = "pgrep -u live -f trial.AppImage || true"
    check('it starts after the question', bool(machine.run(runs).strip()), machine.page("return one('#layer')?.innerText"))
    machine.run('pkill -u live -f trial.AppImage || true')
    check('it is asked once', not machine.page("return (await call('programs.look', 'Trial/trial.AppImage')).asks"))
    machine.user('echo more >> Trial/trial.AppImage')
    check('it is asked again when the file changed', machine.page("return (await call('programs.look', 'Trial/trial.AppImage')).asks"))
    machine.page("act('layer:close')")
    machine.close_all()


def paper(red, blue, field):
    """A PDF with one page: a red and a blue square, a line of text, and a field for a name."""
    drawn = f'0.784 0.118 0.157 rg {red} re f 0.118 0.235 0.784 rg {blue} re f BT /F 20 Tf 0 g 70 770 Td (A form of the trial) Tj ET'
    left, bottom, width, height = map(int, field.split())
    things = [
        '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] /DR << /Font << /F 5 0 R >> >> /DA (/F 14 Tf 0 g) >> >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Annots [6 0 R] /Resources << /Font << /F 5 0 R >> >> >>',
        f'<< /Length {len(drawn)} >>\nstream\n{drawn}\nendstream',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        f'<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /F 4 /P 3 0 R /DA (/F 14 Tf 0 g) /Rect [{left} {bottom} {left + width} {bottom + height}] >>',
    ]
    text, places = '%PDF-1.7\n', []
    for number, thing in enumerate(things, 1):
        places.append(len(text))
        text += f'{number} 0 obj\n{thing}\nendobj\n'
    start = len(text)
    text += f'xref\n0 {len(things) + 1}\n0000000000 65535 f \n' + ''.join(f'{place:010} 00000 n \n' for place in places)
    return (text + f'trailer << /Size {len(things) + 1} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n').encode()


INSIDE = r"""
import re, sys, zlib
data = open(sys.argv[1], 'rb').read()
found = [data]
for part in re.finditer(rb'stream\r?\n', data):
    try:
        found.append(zlib.decompressobj().decompress(data[part.end():]))
    except zlib.error:
        pass
text = b'\n'.join(found)
# Words can be written with two bytes for each letter, and as numbers.
numbers = b'\n'.join(bytes.fromhex(one.decode()) for one in re.findall(rb'<((?:[0-9A-Fa-f]{2})+)>', text))
# Letters that no standard font has are drawn with a font that is made for the page.
print('made fonts:', len(re.findall(rb'/PCTh\d*', text)), end=' ')
print({word: any(form in text + numbers for form in (word.encode(), word.encode('utf-16-be'))) for word in sys.argv[2:]}, len(data))
"""


def pdf(machine):
    """Writes on a PDF, fills in its field, saves it, and looks for both in the file."""
    machine.put(f'{PLACE}/inside.py', INSIDE.encode(), owner='root', mode='644')
    machine.user('mkdir -p Trial')
    machine.put(f'{HOME}/Trial/form.pdf', paper('70 700 40 40', '70 640 40 40', '130 645 200 30'), owner='live')
    is_open = "until(async () => (await call('windows.list')).find(({ title, app }) => /form.pdf|^PDF/.test(title) || /pdf/.test(app)), 30000)"
    machine.page("act('files:open-path', 'Trial/form.pdf')")
    window = machine.page(f'return {is_open}', 40)
    check('a PDF opens', bool(window), window)
    time.sleep(4)
    places = places_of(machine, 'pdf-1', 70)
    check('its page is drawn', set(places) == set(COLORS), places)
    red, blue = places['red'], places['blue']
    wide = red[2] - red[0]
    middle = lambda box: ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)

    look = lambda *words: machine.run(f"python3 {PLACE}/inside.py {HOME}/Trial/form.pdf {' '.join(words)}")

    def tool(words, name):
        """Takes a tool by its name."""
        machine.step('key:ctrl-k')
        time.sleep(1)
        machine.types(words)
        time.sleep(1)
        machine.shot(f'pdf-{name}')
        machine.step('key:ret')
        time.sleep(2)

    # The field, which is beside the blue square. It is saved while the caret is still in it.
    x, y = middle(blue)
    machine.step(f'click:{x + wide * 2},{y}')
    time.sleep(1)
    machine.types('mona')
    time.sleep(1)
    machine.shot('pdf-2')
    machine.step('key:ctrl-s')
    time.sleep(4)
    machine.shot('pdf-3')
    found = look('mona', 'trial')
    check('a field that is still being filled in is saved', "'mona': True" in found, found)
    machine.step('key:tab')
    time.sleep(1)

    # A text beside the red square. The page is smaller by then.
    tool('add a text box', '4')
    places = places_of(machine, 'pdf-5', 70)
    red = places.get('red', red)
    wide = red[2] - red[0]
    x, y = middle(red)
    x += wide * 4
    machine.step(f'click:{x},{y}')
    time.sleep(1)
    machine.types('hello')
    time.sleep(1)
    machine.shot('pdf-6')
    machine.step(f'click:{x + 39},{y + 138}')
    time.sleep(1)
    machine.shot('pdf-7')
    machine.step('key:ctrl-s')
    time.sleep(4)
    machine.shot('pdf-8')
    found = look('mona', 'hello', 'trial')
    check('a text on the page is saved', "'mona': True" in found and "'hello': True" in found, found)

    # Arabic words, which come from the clipboard.
    tool('add a text box', '9')
    machine.page("return call('clipboard.put', 'مرحبا بالعالم')")
    machine.step(f'click:{x - 60},{y + 60}')
    time.sleep(1)
    machine.step('key:ctrl-v')
    time.sleep(1)
    machine.shot('pdf-10')
    machine.step(f'click:{x - 60 + 39},{y + 60 + 138}')
    time.sleep(1)

    # A signature, with an Arabic name.
    tool('fill & sign: sign', '11')
    machine.page("return call('clipboard.put', 'منى')")
    machine.step('key:ctrl-v')
    time.sleep(1)
    machine.shot('pdf-12')
    time.sleep(1)
    with Image.open(f'{machine.folder}/pdf-12.png') as image:
        gray = image.convert('L')
        # Dark on light by day, and the other way round in the evening.
        background = gray.getpixel((455, 364))
        ink = [y for y in range(364, 456) for x in range(455, 745) if abs(gray.getpixel((x, y)) - background) > 120]
    check('the name fits into its preview', ink and min(ink) > 368 and max(ink) < 452, (ink[:1], ink[-1:]))
    machine.step('click:786,526')
    time.sleep(2)
    machine.step(f'click:{x - 100},{y + 160}')
    time.sleep(2)
    machine.shot('pdf-13')
    machine.step('key:esc')
    machine.step('key:ctrl-s')
    time.sleep(4)
    machine.shot('pdf-14')
    # Whether the signature becomes a part of the page. Yes is the button on the right.
    machine.step('click:808,465')
    time.sleep(4)
    machine.shot('pdf-15')
    found = look('mona', 'hello', 'مرحبا', 'trial')
    check('Arabic words on the page are saved', "'مرحبا': True" in found, found)
    check('they are drawn as letters', 'made fonts: 0' not in found, found)
    machine.page(f"return call('windows.act', {window['id']}, 'close')")
    time.sleep(3)
    print(machine.page("return call('windows.list')"))

    # Opened again, everything is there. What is not saved is asked about at the end.
    machine.page("act('files:open-path', 'Trial/form.pdf')")
    window = machine.page(f'return {is_open}', 40)
    time.sleep(5)
    # An empty place of the page, and Tab goes to the first field.
    machine.shot('pdf-16')
    machine.step('click:581,620')
    time.sleep(1)
    machine.step('key:tab')
    time.sleep(1)
    machine.step('key:ctrl-a')
    machine.page("return call('clipboard.put', 'محمد علي 12')")
    machine.step('key:ctrl-v')
    time.sleep(1)
    machine.shot('pdf-17')
    machine.step('key:tab')
    time.sleep(1)
    machine.shot('pdf-18')
    machine.page(f"return call('windows.act', {window['id']}, 'close')")
    time.sleep(3)
    machine.shot('pdf-19')
    check('a change that is not saved is not thrown away without a question', bool(machine.page(f'return {is_open.replace("30000", "1000")}')))
    # "Don't Save". The question would keep the next file waiting.
    machine.step('click:604,431')
    time.sleep(3)
    check('after the answer the window closes', not machine.page(f'return {is_open.replace("30000", "1000")}'))


def packed(**parts):
    """An Office file with only the parts that it cannot be without."""
    kinds = ''.join(f'<Override PartName="/{name}" ContentType="application/vnd.openxmlformats-officedocument.{kind}+xml"/>' for name, (kind, _) in parts.items())
    data = io.BytesIO()
    with zipfile.ZipFile(data, 'w', zipfile.ZIP_DEFLATED) as file:
        file.writestr('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' + kinds + '</Types>')
        def relations(*all):
            links = ''.join(f'<Relationship Id="r{number}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}" Target="{target}"/>' for number, (kind, target) in enumerate(all, 1))
            return f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{links}</Relationships>'
        file.writestr('_rels/.rels', relations(('officeDocument', next(iter(parts)))))
        if 'xl/workbook.xml' in parts:
            file.writestr('xl/_rels/workbook.xml.rels', relations(('worksheet', 'sheet1.xml'), ('styles', 'styles.xml')))
        for name, (_, text) in parts.items():
            file.writestr(name, '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + text)
    return data.getvalue()


def office_print(machine):
    """Adds printing and a printer as a person does, and prints from the programs of Office."""
    machine.user('mkdir -p Trial')
    word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    sheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    files = {
        'paper.pdf': paper('70 700 40 40', '70 640 40 40', '130 645 200 30'),
        'paper.docx': packed(**{'word/document.xml': ('wordprocessingml.document.main', f'<w:document xmlns:w="{word}"><w:body><w:p><w:r><w:t>A letter of the trial</w:t></w:r></w:p></w:body></w:document>')}),
        'paper.xlsx': packed(**{
            'xl/workbook.xml': ('spreadsheetml.sheet.main', f'<workbook xmlns="{sheet}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="One" sheetId="1" r:id="r1"/></sheets></workbook>'),
            'xl/sheet1.xml': ('spreadsheetml.worksheet', f'<worksheet xmlns="{sheet}"><sheetData><row r="1"><c r="A1"><v>42</v></c><c r="B1"><v>7</v></c></row></sheetData></worksheet>'),
            'xl/styles.xml': ('spreadsheetml.styles', f'<styleSheet xmlns="{sheet}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf/></cellXfs></styleSheet>'),
        }),
    }
    for name, data in files.items():
        machine.put(f'{HOME}/Trial/{name}', data, owner='live', mode='644')
    done = machine.page("""
      const asked = await call('computer.ask', 'add', { what: 'printing' }).then(() => '', ({ message }) => message);
      const end = Date.now() + 400000;
      let state;
      do { await wait(3000); state = (await call('computer.state')).extras; } while (state.work && Date.now() < end);
      return { asked, error: state.error, there: state.parts.find(({ id }) => id === 'printing')?.there };
    """, 430)
    check('printing is added', done['there'] and not done['asked'], done)
    # A printer that has only a network and a folder.
    print(machine.run('(apt-get update; apt-get install -y --no-install-recommends cups-ipp-utils) 2>&1 | tail -3', 300))
    machine.run(f'mkdir -p {PLACE}-paper; systemd-run --unit trial-printer ippeveprinter -p 8631 -r off -k -d {PLACE}-paper -f application/pdf,image/pwg-raster,image/urf Trial; sleep 3; systemctl is-active trial-printer')
    added = machine.page("return call('computer.ask', 'printer-add', { name: 'Trial Printer', address: 'ipp://localhost:8631/ipp/print', driver: '' }).then(() => '', ({ message }) => message)", 100)
    check('a printer is added', not added, added)
    print(machine.run('lpstat -t; ls /etc/cups/ppd'))
    count = lambda: len(machine.run(f'ls {PLACE}-paper').split())
    known = "(await call('windows.list')).map(({ id }) => id)"
    # Slides begins with a new presentation. Only its page and that of Tables have a button instead of the return key.
    for name, button in [('paper.pdf', ''), ('paper.docx', ''), ('paper.xlsx', '338,321'), ('slides', '311,206')]:
        before, old = count(), machine.page(f'return {known}')
        machine.page(f"act('files:open-path', 'Trial/{name}')" if '.' in name else f"act('office:start', '{name}')")
        window = machine.page(f"return until(async () => (await call('windows.list')).find(({{ id }}) => !{json.dumps(old)}.includes(id)), 30000)", 40)
        time.sleep(6)
        machine.step('key:ctrl-p')
        time.sleep(4)
        machine.shot(f'print-{name}-1')
        machine.step(f'click:{button}' if button else 'key:ret')
        if name == 'slides':
            # It makes a PDF, which opens in our PDF, and that one prints.
            time.sleep(12)
            machine.shot('print-slides-pdf')
            machine.step('key:ctrl-p')
            time.sleep(4)
            machine.step('key:ret')
        for _ in range(12):
            time.sleep(2)
            if count() > before:
                break
        machine.shot(f'print-{name}-2')
        check(f'{name} is printed', count() > before, machine.run(f'ls -la {PLACE}-paper; lpstat -W all -o'))
        if window:
            machine.step('key:esc')
            machine.page(f"return call('windows.act', {window['id']}, 'close')")
            time.sleep(3)


def arabic(machine):
    settings(machine, 'settings', language='ar')
    found = machine.page('''
      trialErrors.length = 0;
      act('settings:open', 'general');
      await wait(1500);
      return { direction: document.documentElement.dir, text: one('.window[data-window="settings"]').innerText, errors: trialErrors };
    ''')
    machine.shot('arabic')
    check('everything is from right to left', found['direction'] == 'rtl', found)
    check('no error in Arabic', not found['errors'], found['errors'])
    for name in ('calendar', 'music', 'automations', 'drawing'):
        machine.page(f"act('window:open', '{name}'); await wait(1500)")
        machine.shot(f'arabic-{name}')
        machine.page(f"act('window:close', '{name}')")
    settings(machine, 'settings', language='en')


COLORS = {'red': (200, 30, 40), 'blue': (30, 60, 200)}


def open_window(machine, name, *before):
    """A terminal with nothing in it but its color, and its name as the title."""
    color = '%02x%02x%02x' % COLORS[name]
    # The background, no cursor, and the title, in the words that every terminal knows.
    words = f"printf '\\033]11;#{color}\\007\\033[?25l\\033]2;{name}\\007'; exec sleep 900"
    machine.python(saver.START, *before, '/usr/libexec/universal-os/terminal', '--', 'sh', '-c', words)
    for _ in range(30):
        if any(win['title'] == name for win in machine.page("return call('windows.list')")):
            return
        time.sleep(1)
    raise RuntimeError(f'The {name} window did not open')


def is_near(dot, name):
    return all(abs(part - wanted) < 14 for part, wanted in zip(dot, COLORS[name]))


def places_of(machine, shot, size=None):
    """Where each color is on the display, as (left, top, right, bottom). What is not larger than `size` is
    looked for only near most of the color, because the calendar and the weather have some of it too."""
    machine.shot(shot)
    time.sleep(1)
    with Image.open(f'{machine.folder}/{shot}.png') as image:
        image = image.convert('RGB')
        found = {}
        for name in COLORS:
            dots = [(x, y) for y in range(0, image.height, 4) for x in range(0, image.width, 4) if is_near(image.getpixel((x, y)), name)]
            if size and dots:
                x, y = (sorted(dot[i] for dot in dots)[len(dots) // 2] for i in (0, 1))
                dots = [dot for dot in dots if abs(dot[0] - x) < size and abs(dot[1] - y) < size]
            if len(dots) > 50:
                found[name] = (min(x for x, _ in dots), min(y for _, y in dots), max(x for x, _ in dots), max(y for _, y in dots))
        return found


def windows_of(machine):
    wanted = ('title', 'active', 'minimized', 'maximized', 'full')
    return [{name: win[name] for name in wanted} for win in machine.page("return call('windows.list')")]


def close_terminals(machine):
    machine.run("pkill -f '[s]leep 900' || true")
    time.sleep(2)


def show_desktop(machine):
    machine.page("act('window:open', 'files'); await wait(2500)")
    for name in ('red', 'blue'):
        open_window(machine, name)
        time.sleep(2)
    before, seen = windows_of(machine), places_of(machine, 'show-desktop-1')
    check('the windows are there', set(seen) == set(COLORS), seen)
    toggle = "act('desktop:show'); await wait(2500); return document.body.classList.contains('desktop-shown')"
    check('Show Desktop begins', machine.page(toggle))
    gone = places_of(machine, 'show-desktop-2')
    check('no window of an installed app is seen', not gone, gone)
    machine.page(toggle)
    after, back = windows_of(machine), places_of(machine, 'show-desktop-3')
    check('every window is back where it was', back == seen, [seen, back])
    check('the windows have the same order and state', after == before, [before, after])
    # One that was put away before stays there.
    machine.page("const win = (await call('windows.list')).find(({ title }) => title === 'red'); await call('windows.act', win.id, 'minimize'); await wait(1500)")
    machine.page(toggle)
    machine.page(toggle)
    states = {win['title']: win['minimized'] for win in windows_of(machine)}
    check('a minimized window stays minimized', states == {'red': True, 'blue': False}, states)
    # The page starts again while the desktop is shown.
    machine.page(toggle)
    machine.run('pkill -9 -f type=[r]enderer')
    time.sleep(8)
    ready(machine)
    time.sleep(4)
    check('the windows come back when the page starts again', 'blue' in places_of(machine, 'show-desktop-4'))
    # A new window ends it.
    machine.page(toggle)
    close_terminals(machine)
    open_window(machine, 'red')
    time.sleep(4)
    check('a new window can be seen', 'red' in places_of(machine, 'show-desktop-5'))
    close_terminals(machine)
    machine.close_all()


def small_pictures(machine):
    # The second one covers the first, or most of it.
    for name in ('red', 'blue'):
        open_window(machine, name)
        time.sleep(6)
    found = machine.page('''
      const list = await call('windows.list');
      const pictures = await call('windows.pictures', list.map(({ id }) => id));
      const result = {};
      for (const { id, title } of list) {
        if (!pictures[id]) continue;
        const image = new Image();
        image.src = pictures[id];
        await image.decode();
        const { naturalWidth: width, naturalHeight: height } = image;
        const paper = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d');
        paper.drawImage(image, 0, 0);
        const dots = [];
        for (let y = 0.3; y < 1; y += 0.15) for (let x = 0.1; x < 1; x += 0.2) dots.push([...paper.getImageData(width * x, height * y, 1, 1).data]);
        result[title] = { width, height, dots, size: pictures[id].length };
      }
      return result;
    ''')
    print('  ' + ', '.join(f"{name}: {one['width']} x {one['height']}, {one['size']} letters" for name, one in found.items()))
    for name in COLORS:
        dots = found.get(name, {}).get('dots')
        check(f'the {name} window has its own picture', bool(dots) and all(is_near(dot, name) for dot in dots), dots)
    shown = machine.page('''
      const icon = one('#dock [data-value="terminal"]');
      icon.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      await until(() => all('#dock-windows [data-extra="picture"]').length > 1, 4000);
      return all('#dock-windows [data-extra="picture"]').length;
    ''')
    # The desktop comes above the windows a moment later.
    time.sleep(1)
    machine.shot('small-pictures-dock')
    check('the preview over the dock shows both', shown == 2, shown)
    machine.keys('esc')
    time.sleep(1)
    hold = lambda down, *names: machine.ask('input-send-event', events=[{'type': 'key', 'data': {'down': down, 'key': {'type': 'qcode', 'data': name}}} for name in names])
    hold(True, 'alt')
    hold(True, 'tab')
    hold(False, 'tab')
    time.sleep(2)
    machine.shot('small-pictures-switcher')
    shown = machine.page("return all('#switcher:not([hidden]) [data-extra]').length")
    hold(False, 'alt')
    check('the app switcher shows one of them', shown > 0, shown)
    left = machine.page("const ids = (await call('windows.list')).map(({ id }) => id); await call('windows.pictured', []); return Object.keys(await call('windows.pictures', ids)).length")
    check('a window that may have none loses its picture at once', left == 0, left)
    close_terminals(machine)
    # Programs for the older X11, such as those for Windows, have windows of the same kind.
    open_window(machine, 'red', 'env', 'GDK_BACKEND=x11', 'DISPLAY=:0')
    time.sleep(6)
    size = machine.page("const { id } = (await call('windows.list')).find(({ title }) => title === 'red'); return ((await call('windows.pictures', [id]))[id] ?? '').length")
    check('a window of X11 has a picture too', size > 0, size)
    close_terminals(machine)


# A mouse with sixteen buttons and a wheel that tilts, as the kernel would show a real one.
# It presses what is written into its pipe: the number of a button, or "left" and "right" for the wheel.
MOUSE = r'''
import fcntl, os, struct, time
device = os.open('/dev/uinput', os.O_WRONLY)
for request, values in ((0x40045564, (1, 2)), (0x40045565, range(0x110, 0x120)), (0x40045566, (0, 1, 6, 8))):
    for value in values:
        fcntl.ioctl(device, request, value)
fcntl.ioctl(device, 0x405c5503, struct.pack('4H80sI', 3, 0x1d6b, 0x1234, 1, b'Mouse of the trial', 0))
fcntl.ioctl(device, 0x5501)
def send(*events):
    for kind, code, value in (*events, (0, 0, 0)):
        os.write(device, struct.pack('qqHHi', 0, 0, kind, code, value))
while True:
    with open('PIPE') as pipe:
        for word in pipe.read().split():
            if word in ('left', 'right'):
                send((2, 6, -1 if word == 'left' else 1))
            else:
                send((1, int(word), 1))
                time.sleep(0.08)
                send((1, int(word), 0))
            time.sleep(0.3)
'''


def mouse_buttons(machine):
    """Finds every button of a mouse with many of them, gives them work, and sees whether it is done."""
    pipe = '/run/trial-mouse'
    machine.put(f'{PLACE}/mouse.py', MOUSE.replace('PIPE', pipe).encode(), owner='root')

    def press(button):
        machine.run(f'echo {button} > {pipe}')
        time.sleep(1.2)

    rows = """all('.window[data-window="settings"] .mouse-button').map((row) => row.innerText.split('\\n')[0])"""
    machine.page("act('settings:open', 'pointer'); await until(() => one('[data-action=\"mouse:find\"]'))")
    # The mouse of a virtual computer puts the pointer at a place, and moves nothing.
    listed = machine.page(f'return {rows}')
    check('the mouse of a virtual computer has its wheel', 'Middle button' in listed, listed)
    machine.run(f'modprobe uinput; mkfifo {pipe}; systemd-run --quiet --collect --unit=trial-mouse python3 {PLACE}/mouse.py')
    time.sleep(3)

    def find(button):
        machine.page("one('[data-action=\"mouse:find\"]').click(); await wait(900)")
        press(button)
        return machine.page("""
          const row = await until(() => one('.mouse-button[data-found]'), 2500);
          const looks = one('[data-action="mouse:find"]').innerText === 'Cancel';
          if (looks) one('[data-action="mouse:find"]').click();
          await wait(500);
          return row && { name: row.innerText.split('\\n')[0], id: row.querySelector('[data-mouse-button]').dataset.mouseButton };
        """)

    def choose(button, act):
        machine.page(f"""
          const menu = one('[data-mouse-button="{button}"]');
          menu.value = '{act}';
          menu.dispatchEvent(new Event('change', {{ bubbles: true }}));
          await wait(1500);
        """)

    found = {}
    for button in [*range(0x112, 0x120), 'left', 'right']:
        found[button] = find(button)
    machine.shot('mouse-found')
    print('  found:', found)
    check('every button is found', all(found.values()), found)
    names = [one['id'] for one in found.values() if one]
    check('each of them is another one', len(set(names)) == len(names), names)
    listed = machine.page(f'return {rows}')
    check('all that were found stay in the list', len(listed) >= len(names), listed)

    # Whoever wants keys for a button and does not press any finds the button again, with a hint.
    choose('button-9', 'press')
    machine.page("one('[data-window=\"settings\"] h3').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await wait(600)")
    machine.page("one('[data-action=\"mouse:find\"]').click(); await wait(300); one('[data-action=\"mouse:find\"]').click(); await wait(600)")
    hint = machine.page("return one('[data-mouse-button=\"button-9\"]')?.closest('.mouse-button').innerText.includes('No keys were chosen yet')")
    check('a button without its keys stays and says so', hint, hint)

    # The steps of a person: the wheel gets work, and then the next button is looked for.
    find(0x112)
    choose('middle', 'launcher')
    find(0x113)
    listed = machine.page(f'return [{rows}, (await import("./src/core/prefs.js").catch(() => ({{}}))).prefs?.mouseButtons]')
    check('the wheel is still there after the next search', any('iddle' in row or 'heel' in row for row in listed[0]), listed)
    kept = machine.page('return one(\'[data-mouse-button="middle"]\')?.value')
    check('its work is still chosen', kept == 'launcher', kept)

    is_open = "return Boolean(await until(() => one('#launcher:not([hidden]), .launcher:not([hidden])'), 1500))"
    machine.move(400, 300)
    press(0x112)
    check('the wheel opens Apps', machine.page(is_open))
    machine.shot('mouse-launcher')
    machine.keys('esc')
    time.sleep(1)

    # Keys that are pressed on the keyboard for a button.
    choose('middle', 'press')
    machine.keys('ctrl', 'a')
    time.sleep(1.5)
    shown = machine.page("return one('[data-mouse-button=\"middle\"]')?.closest('.mouse-button')?.innerText")
    print('  the row with keys:', shown)
    machine.shot('mouse-keys')
    machine.page("act('window:close', 'settings'); act('window:open', 'notes'); await wait(1200)")
    machine.page("""
      const field = Object.assign(document.createElement('textarea'), { id: 'trial-field', value: 'three small words' });
      field.style = 'position:fixed;z-index:99999;left:300px;top:200px;width:400px;height:200px;background:#fff;color:#000';
      document.body.append(field);
    """)
    machine.click(500, 300)
    press(0x112)
    chosen = machine.page("const field = one('#trial-field'); return [field.selectionStart, field.selectionEnd, document.activeElement === field]")
    check('the wheel presses its keys', chosen[:2] == [0, 17], chosen)
    machine.shot('mouse-pressed')

    # Every kind of work, over the desktop itself.
    for act, result in (
        ('copy', "return (await navigator.clipboard.readText().catch(({ message }) => message)) === 'three small words'"),
        ('app:files', "return Boolean(await until(() => one('.window[data-window=\"files\"]'), 3000))"),
        ('mission-control', "return Boolean(await until(() => document.body.classList.contains('overview'), 2000))"),
    ):
        machine.page("act('settings:open', 'pointer'); await until(() => one('[data-mouse-button=\"middle\"]'))")
        choose('middle', act.split(':')[0])
        machine.page("act('window:close', 'settings'); await wait(700)")
        if act == 'copy':
            machine.click(500, 300)
            machine.keys('ctrl', 'a')
        press(0x112)
        check(f'the wheel does {act}', machine.page(result), machine.page('return document.body.className'))
        machine.shot(f'mouse-{act.split(":")[0]}')
        machine.keys('esc')
        time.sleep(0.7)
    machine.page("one('#trial-field')?.remove()")
    machine.close_all()

    # Over a window of a program, with an unusual button too.
    for button, code in (('middle', 0x112), ('side', 0x113), ('button-11', 0x11a)):
        machine.page("act('settings:open', 'pointer'); await until(() => one('[data-mouse-button=\"middle\"]'))")
        choose(button, 'press')
        machine.keys('ctrl', 'c')
        time.sleep(1.5)
        machine.page("act('window:close', 'settings'); await wait(500)")
        open_window(machine, 'red')
        left, top, right, bottom = places_of(machine, f'mouse-window-{button}')['red']
        machine.click((left + right) / 2, (top + bottom) / 2)
        press(code)
        time.sleep(1)
        check(f'the button {button} presses its keys for a program', not machine.run("pgrep -f '[s]leep 900' || true").strip())
        close_terminals(machine)
    machine.page("act('settings:open', 'pointer'); await until(() => one('[data-action=\"mouse:restore\"]')); act('mouse:restore'); await wait(800)")
    # The mouse still says which named buttons it has. The ones with a number are only known from presses.
    listed = machine.page(f'return {rows}')
    check('Restore Defaults forgets what was found', listed and not any(name.startswith('Button') for name in listed), listed)
    machine.run('systemctl stop trial-mouse')
    machine.close_all()


# The packages of their makers, with the place of the key, and the words in the title of the first window.
MAKERS = {
    'chrome': ('google-chrome-stable', 'https://dl.google.com/linux/linux_signing_key.pub'),
    'edge': ('microsoft-edge-stable', 'https://packages.microsoft.com/keys/microsoft.asc'),
    'claude': ('claude-desktop', 'https://downloads.claude.ai/claude-desktop/key.asc'),
    'antigravity': ('antigravity-app', 'https://us-central1-apt.pkg.dev/doc/repo-signing-key.gpg'),
}


def our_buttons(path, apart=23):
    """Where red, yellow and green stand side by side, as the title bars of the system have them."""
    colors = [(255, 95, 87), (254, 188, 46), (40, 200, 64)]
    near = lambda dot, color: all(abs(one - other) < 26 for one, other in zip(dot, color))
    with Image.open(path) as image:
        image = image.convert('RGB')
        found = []
        for y in range(30, image.height - 90, 2):
            for x in range(0, image.width - 2 * apart - 14, 2):
                if near(image.getpixel((x, y)), colors[0]) and all(any(near(image.getpixel((x + step + more, y)), color) for more in range(-6, 7, 2)) for step, color in ((apart, colors[1]), (2 * apart, colors[2]))):
                    found.append((x, y))
    return [place for i, place in enumerate(found) if all(abs(place[0] - x) + abs(place[1] - y) > 30 for x, y in found[:i])]


# How far the buttons are from each other where the program places them itself. Antigravity draws
# signs of its own as a part of its page, and nothing outside can change them.
PLACED_BY_THEM = {'com.anthropic.Claude': 37, 'antigravity-app': None}


def makers(machine):
    """Programs from their own makers: they are apps like all others, with our three buttons, and only once."""
    # The live system lies in memory, and these programs are large.
    machine.run('''modprobe overlay; mkfs.ext4 -q /dev/disk/by-id/virtio-trial; mkdir -p /mnt/large; mount /dev/disk/by-id/virtio-trial /mnt/large
        for place in opt usr var/cache/apt var/lib/apt; do
          mkdir -p /$place /mnt/large/new/$place /mnt/large/work/$place
          mount -t overlay -o lowerdir=/$place,upperdir=/mnt/large/new/$place,workdir=/mnt/large/work/$place overlay /$place
        done''')
    for name, (package, key) in MAKERS.items():
        machine.run(f'''set -e
          mkdir -p /etc/universal-os /mnt/large/lists; curl -fsSL '{key}' | gpg --dearmor --yes -o /etc/universal-os/{name}.gpg
          cat /usr/share/universal-os/{name}.sources > /mnt/large/lists/{name}.sources''', 90)
    machine.run('cp /mnt/large/lists/*.sources /etc/apt/sources.list.d/; apt-get update -q', 240)
    for name, (package, _) in MAKERS.items():
        machine.run(f'DEBIAN_FRONTEND=noninteractive apt-get install -qy --no-install-recommends {package} && apt-get clean', 600)
        print(machine.run(f"dpkg -L {package} | grep -E '/applications/|bin/' || true"))
    apps = machine.page("await wait(3000); return (await call('apps.list')).filter(({ entry }) => entry?.startsWith('entry-')).map(({ entry, name, windows }) => ({ entry, name, windows }))", 60)
    print(json.dumps(apps, indent=1))
    names = [app['name'] for app in apps]
    check('every program is there, and only once', len(names) == len(set(names)) == len(MAKERS), names)
    # A sign-in in the browser comes back through such a link. Nobody has started the program yet.
    for ask in ('xdg-mime query default x-scheme-handler/claude', 'gio mime x-scheme-handler/claude'):
        said = machine.user(f'{ask} 2>&1 || true')
        check(f'a link finds its program: {ask.split()[0]}', 'com.anthropic.Claude.desktop' in said, said)
    for app in apps:
        name = app['entry'].removeprefix('entry-')
        said = machine.page(f"return call('apps.launch', '{app['entry']}').then(() => 'started', ({{ message }}) => message)", 60)
        time.sleep(25)
        shown = machine.page("return call('windows.list')")
        print(f'  {name}: {said}; {shown}')
        machine.shot(f'maker-{name}')
        time.sleep(1)
        apart = PLACED_BY_THEM.get(name, 23)
        if apart:
            found = our_buttons(f'{machine.folder}/maker-{name}.png', apart)
            check(f'{app["name"]} has our three buttons, once', len(found) == 1, found)
        else:
            check(f'{app["name"]} opens its window', len(shown) == 1, shown)
        machine.page("for (const { id } of await call('windows.list')) await call('windows.act', id, 'close').catch(() => {}); await wait(3000)")
        machine.page(f"await call('apps.end', '{app['entry']}').catch(() => {{}}); await wait(2000)")
        machine.shot(f'maker-{name}-closed')


PARTS = [try_or_install, every_page, every_app, show_desktop, small_pictures, files, comes_back, tags, share, disk_image, notes, tabs, terminal, drawing, music, automations, words, spelling, sound_check, emoji, right_click, mouse_buttons, makers, services, airplane, wifi, activity, reach, chats, files_of_apps, unknown_programs, arabic, locked, screenshots, reports, robot, robot_arabic, long_running, little_memory, full_memory, pdf, office_print, web_links]


def why(machine):
    """What the computer wrote down about a desktop that ended, or a process that was closed for its memory."""
    print(machine.run("""systemctl show universal-os.service -p ActiveState -p SubState -p Result -p NRestarts -p ExecMainStartTimestamp -p InvocationID
        journalctl -b --no-pager -o short-precise -k | grep -iE 'killed process|out of memory|oom-kill|segfault|trap ' | cut -c1-300 | tail -15
        journalctl -b --no-pager -o short-precise -u universal-os.service -u systemd-oomd.service | cut -c1-300 | tail -30
        journalctl -b --no-pager -o short-precise -t universal-os-shell | cut -c1-300 | tail -30
        ls -lat /var/lib/systemd/coredump 2> /dev/null | tail -5 || true"""))


def main():
    global HOME
    names = {part.__name__: part for part in PARTS}
    wanted = sys.argv[3:] or list(names)
    if len(sys.argv) < 3 or not set(wanted) <= set(names):
        raise SystemExit(f'{__doc__}\nParts: {" ".join(names)}')
    iso, results = (os.path.abspath(path) for path in sys.argv[1:3])
    work = os.environ.get('WORK', '/var/tmp/universal-os-desktop')
    for folder in (work, results):
        os.makedirs(folder, exist_ok=True)
    shutil.copy('/usr/share/OVMF/OVMF_VARS_4M.ms.fd', f'{work}/vars.fd')
    with open(f'{work}/disk.raw', 'wb') as disk:
        disk.truncate((12 if 'makers' in wanted else 1) << 30)
    with Machine(work, results, iso) as machine:
        machine.wait_for_agent()
        saver.wait_for_desktop(machine)
        HOME = machine.run('getent passwd live | cut -d: -f6').strip()
        start(machine)
        again(machine)
        for name in wanted:
            say(name.replace('_', ' ').capitalize())
            try:
                names[name](machine)
            except Exception as error:  # The other parts can still say something.
                machine.shot(f'broken-{name}')
                traceback.print_exc(limit=2)
                check(f'{name} runs to its end', False, str(error)[:900])
                why(machine)
        errors = machine.run("journalctl -b --no-pager -o cat -t universal-os-shell | grep -vE 'ERROR:|WARNING:' | sort | uniq -c | sort -rn | head -30 || true")
        print(f'\nWhat the desktop wrote down:\n{errors}')
    if keep.bad:
        raise SystemExit(f'{len(keep.bad)} checks failed:\n' + '\n'.join(f'- {what}' for what in keep.bad))


if __name__ == '__main__':
    main()
