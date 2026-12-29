"""Starts the player in mpv without a screen, plays made up files and runs every action once.

python3 player/tests/live.py, with mpv and ffmpeg installed.
"""
import json, os, re, socket, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
room = tempfile.mkdtemp()
env = {**os.environ, 'HOME': room, 'XDG_RUNTIME_DIR': room, 'UNIVERSAL_OS_GRAPHICS': 'software'}
for name in ('XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME'):
    env.pop(name, None)


def make(name, *args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args, f'{room}/{name}'], check=True)
    return f'{room}/{name}'


TONE = ['-f', 'lavfi', '-i', 'sine=d=20']
film = make('Film.mkv', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=20', *TONE, '-pix_fmt', 'yuv420p')
songs = [make(f'{n} Song.mp3', *TONE, '-metadata', f'title=Song {n}') for n in (1, 2, 10)]
with open(f'{room}/Film.ar.srt', 'wb') as file:
    file.write('1\n00:00:00,000 --> 00:00:19,000\nمرحباً بك، هل تعمل الترجمة؟\n'.encode('cp1256'))

log = open(f'{room}/log.txt', 'w+')
path = f'{room}/socket'
mpv = subprocess.Popen(
    ['mpv', '--no-config', f'--include={HERE}/player.conf', f'--script={HERE}', '--vo=null', '--ao=null', f'--input-ipc-server={path}'],
    env=env, stdout=log, stderr=log)
line = socket.socket(socket.AF_UNIX)
for _ in range(100):
    try:
        line.connect(path)
        break
    except OSError:
        time.sleep(0.1)
answers = line.makefile()
failed = []


def ask(*command):
    line.sendall((json.dumps({'command': command, 'request_id': 7}) + '\n').encode())
    for text in answers:
        answer = json.loads(text)
        if answer.get('request_id') == 7:
            return answer.get('data')
    raise SystemExit('mpv has ended')


def tell(*words):
    ask('script-message-to', 'player', *words)


def play(paths, **more):
    tell('open', json.dumps({'paths': paths, **more}))


def until(about, check, seconds=8):
    end = time.time() + seconds
    while time.time() < end:
        try:
            if check():
                return print('ok      ' + about)
        except (KeyError, TypeError):
            pass
        time.sleep(0.1)
    failed.append(about)
    print('FAILED  ' + about, json.dumps(ask('get_property', 'user-data/player'))[:600])


def state():
    return ask('get_property', 'user-data/player')


until('it starts empty', lambda: state()['open'] is False)
play([film], window=True)
until('a film plays', lambda: state()['kind'] == 'video' and state()['duration'] > 19)
until('Arabic subtitles in an old encoding are read', lambda: 'مرحباً' in ask('get_property', 'sub-text'))
tell('theme', json.dumps({'contrast': 106, 'saturation': 108, 'warm': 22, 'bright': 0, 'sharp': 90, 'motion': 2}))
until('a picture theme is used while a film plays', lambda: 'colorchannelmixer' in json.dumps(ask('get_property', 'vf')))
tell('theme', '{}')
until('and it goes away again', lambda: 'colorchannelmixer' not in json.dumps(ask('get_property', 'vf')))
tell('volume', '200')
until('200 percent go through the limiter', lambda: 'level_in=4.00' in json.dumps(ask('get_property', 'af')))
tell('volume', '100')
tell('seek', '9')
until('it jumps', lambda: 8.5 < state()['position'] < 12)
for key, name, value in (('SPACE', 'paused', True), ('SPACE', 'paused', False), ('m', 'muted', True), ('ة', 'muted', False), ('Ctrl+l', 'paused', False), ('ESC', 'paused', False), ('m', 'muted', True), ('m', 'muted', False)):
    ask('keypress', key)
    until(f'the key {key}: {name} is {value}', lambda: state()[name] is value)

names = re.findall(r"^add\('([a-z0-9-]+)'", open(f'{HERE}/actions.lua').read() + open(f'{HERE}/main.lua').read(), re.M)
# These end the player, or open other programs.
for name in names:
    if name not in ('close', 'stop', 'find-subtitles', 'record'):
        tell('run', name)
        time.sleep(0.05)
tell('run', 'speed-normal')
until(f'it goes on after {len(names)} actions', lambda: state()['open'])

# The keys above may have left the list mixed, so it is said here, as Music does.
play(songs, at=2, window=False, shuffle=False, repeat='off')
until('a list of songs plays without a window', lambda: state()['kind'] == 'music' and state()['at'] == 2 and state()['window'] is False)
until('the name of the song is known', lambda: state()['title'] == 'Song 2')
if state()['paused']:
    tell('run', 'play-pause')
tell('run', 'next')
until('the next song plays', lambda: state()['title'] == 'Song 10')


def order():
    return [os.path.basename(path).split()[0] for path in state()['list']]


play(songs, at=1, window=False, shuffle=False, repeat='all')
until('it repeats all', lambda: state()['repeat'] == 'all' and state()['title'] == 'Song 1' and order() == ['1', '2', '10'])
tell('list', 'move', '2', '0')
until('a song moves to the start', lambda: order() == ['10', '1', '2'] and state()['at'] == 2)
tell('list', 'move', '0', '2')
until('a song moves to the end', lambda: order() == ['1', '2', '10'] and state()['at'] == 1)
tell('list', 'remove', '1')
until('a song leaves the list', lambda: order() == ['1', '10'])
play([songs[1]], add=True, next=True)
until('a song plays next', lambda: order() == ['1', '2', '10'] and state()['title'] == 'Song 1')
play([songs[0]], add=True)
until('a song plays last', lambda: order() == ['1', '2', '10', '1'])
tell('list', 'play', '2')
until('a song of the list is chosen', lambda: state()['title'] == 'Song 10' and state()['at'] == 3)
tell('repeat', 'one')
until('it repeats one', lambda: state()['repeat'] == 'one')
play(songs, at=3, window=False, shuffle=True, repeat='off')
until('the chosen song comes first in a mixed list', lambda: state()['title'] == 'Song 10' and state()['at'] == 1 and state()['shuffle'] and sorted(order()) == ['1', '10', '2'])
play(songs, at=2, window=False, shuffle=False)
until('and it is in order again', lambda: order() == ['1', '2', '10'] and not state()['shuffle'])
play([songs[0]], window=True)
until('one file brings the others of its folder', lambda: len(state()['list']) >= 3 and state()['title'] == 'Song 1')

# The dock and Super Q close the window like this. Music goes on without it, a film ends.
if state()['paused']:
    tell('run', 'play-pause')
ask('keypress', 'CLOSE_WIN')
until('music goes on without a window', lambda: state()['window'] is False and state()['paused'] is False)
play([film], window=True)
until('the film is back', lambda: state()['kind'] == 'video' and state()['window'] is True)
line.sendall(b'{"command": ["keypress", "CLOSE_WIN"]}\n')
try:
    mpv.wait(10)
except subprocess.TimeoutExpired:
    failed.append('the player ends with its film')
    mpv.kill()

log.seek(0)
text = log.read()
for bad in re.findall(r'.*(?:Lua error|stack traceback|attempt to|has incompatible type|invalid color).*', text):
    failed.append(bad)
    print('FAILED  ' + bad)
if failed:
    print(text[-6000:])
sys.exit(1 if failed else 0)
