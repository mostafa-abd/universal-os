--- Tests of what can be tried without mpv: lua5.2 player/tests/all.lua
local here = arg[0]:match('^(.*)/tests/[^/]*$') or '..'
for _, folder in ipairs({ '', 'lib/', 'parts/', 'views/' }) do package.path = here .. '/' .. folder .. '?.lua;' .. package.path end

--- An mpv that does nothing.
local nothing = function() end
_G.mp = setmetatable({ get_time = function() return 0 end, get_property_native = nothing }, { __index = function() return nothing end })
package.loaded['mp.utils'] = { file_info = nothing, format_json = nothing, parse_json = nothing }
package.loaded.store = setmetatable({ home = '/home/me', state = '/tmp', config = '/tmp', brief = '/tmp' }, { __index = function() return nothing end })

local tests, failed = {}, 0
local function test(name, run) tests[#tests + 1] = { name, run } end
local function same(value, wanted, about)
  if value ~= wanted then error(('%s: "%s" instead of "%s"'):format(about or 'value', tostring(value), tostring(wanted)), 2) end
end

test('times are written and read', function()
  local words = require 'words'
  same(words.clock(3725), '1:02:05')
  same(words.clock(59.99), '0:59')
  same(words.clock(-90), '-1:30')
  same(words.clock(0 / 0), '0:00')
  same(words.seconds('1:02:05'), 3725)
  same(words.seconds('2:05'), 125)
  same(words.seconds('soon'), nil)
end)

test('names are short and in the order of people', function()
  local words = require 'words'
  same(words.name('/home/me/Films/A. Long Way.mkv'), 'A. Long Way')
  same(words.name('https://example.org/a/My%20Song.mp3?x=1'), 'My Song.mp3')
  same(words.name('https://example.org/'), 'example.org')
  local list = { 'Part 10.mkv', 'part 2.mkv', 'Part 1.mkv' }
  table.sort(list, words.before)
  same(table.concat(list, ','), 'Part 1.mkv,part 2.mkv,Part 10.mkv')
  same(words.bytes(1536000), '1.5 MB')
end)

test('a long name is cut between two letters, and the time behind it stays', function()
  local words, places, keep, app = require 'words', require 'places', require 'keep', require 'app'
  same(words.cut('short', 10), 'short')
  same(words.cut('ab\216\181', 3), 'ab')
  same(words.cut('ab\216\181c', 4), 'ab\216\181')
  local target
  local run = mp.command_native_async
  mp.command_native_async = function(command) target = command.filename end
  app.state.idle, app.state.path = false, '/films/a' .. ('\216\181'):rep(120) .. '.mkv'
  keep.picture()
  app.state.idle, app.state.path, mp.command_native_async = true, nil, run
  local name = target:match('/a([^/]*)$')
  same(name:match('^[\216\181]+'), ('\216\181'):rep(74))
  same(name:match(' [^ ]*$'), ' 0.00.' .. app.prefs.picture_format)
  same(#places.free('/x', ('\216\181'):rep(200), 'jpg'), 3 + 200 + 4)
end)

test('films in a folder with a password are not remembered', function()
  local history, app = require 'history', require 'app'
  local mounts = '90 22 0:50 / /home/a/My\\040Secret rw,nosuid shared:9 - fuse.gocryptfs universal-os-locked rw,user_id=1000\n'
    .. '91 22 0:51 / /home/a/other rw - fuse.gocryptfs /home/a/cipher rw\n'
  same(history.is_secret('/home/a/My Secret/film.mkv', mounts), true)
  same(history.is_secret('/home/a/My Secrets/film.mkv', mounts), false)
  same(history.is_secret('/home/a/other/film.mkv', mounts), false)
  same(history.is_secret('https://example.org/film.mkv', mounts), false)
  local look, state = history.is_secret, app.state
  state.path, state.kind = '/home/a/film.mkv', 'video'
  history.keep()
  same(#history.all(), 1)
  history.is_secret = function() return true end
  history.keep()
  same(#history.all(), 0, 'nor one that was remembered before')
  history.is_secret = look
  history.keep()
  same(#history.all(), 0, 'nor when the folder is locked while it plays')
  state.path, state.kind = nil, nil
end)

test('films of a folder that gets locked are forgotten', function()
  local history, app = require 'history', require 'app'
  history.clear()
  for _, path in ipairs({ '/home/a/Trip/one.mkv', '/home/a/Trips/two.mkv', '/home/a/Trip/old/three.mkv' }) do history.note(path, { kind = 'video' }) end
  app.state.path, app.state.kind = '/home/a/Trip/one.mkv', 'video'
  history.forget_below('/home/a/Trip')
  -- The one that still plays does not come back.
  history.keep()
  same(#history.all(), 1)
  same(history.all()[1].path, '/home/a/Trips/two.mkv')
  history.forget_below('')
  same(#history.all(), 0)
  app.state.path, app.state.kind = nil, nil
end)

test('the words of a song are read with their times', function()
  local lyrics = require 'lyrics'
  local lines, timed = lyrics.parse('\239\187\191[ti:Song]\r\n[offset:+500]\r\n[00:12.50][01:00.00]Again\r\n[00:01:00]First <00:01.50>word\r\n')
  same(timed, true)
  same(#lines, 3)
  same(lines[1].text, 'First word')
  same(lines[2].time, 12)
  same(lines[3].time, 59.5)
  same(lyrics.at(lines, 13), 2)
  same(lyrics.at(lines, 0), 0)
  local plain, has_times = lyrics.parse('\n\nOne\nTwo\n\n')
  same(has_times, false)
  same(#plain, 2)
end)

test('Arabic is known by its letters', function()
  local lyrics = require 'lyrics'
  same(lyrics.is_unicode('صباح الخير'), true)
  same(lyrics.is_unicode('\213\200\199\205'), false)
  same(lyrics.from_right('1. صباح الخير'), true)
  same(lyrics.from_right('Good morning صباح'), false)
end)

test('files are known by their ends', function()
  local places = require 'places'
  same(places.kind('Film.MKV'), 'video')
  same(places.kind('song.flac'), 'sound')
  same(places.kind('list.m3u8'), 'list')
  same(places.kind('notes.txt'), nil)
  same(places.parent('/a/b/c.mkv'), '/a/b')
  same(places.parent('/a'), '/')
end)

test('the picture is cut in its middle', function()
  local picture = require 'picture'
  same(picture.cut('4:3', 1920, 1080), '1440x1080+240+0')
  same(picture.cut('2.35:1', 1920, 1080), '1920x818+0+131')
  same(picture.cut('16:9', 0, 0), '')
end)

test('only what was changed becomes a filter', function()
  local picture = require 'picture'
  same(#picture.filters(picture.now, true, nil), 0)
  local values = setmetatable({ brightness = 20, denoise = 50, wide = true }, { __index = picture.now })
  local list = picture.filters(values, true, nil)
  same(#list, 3)
  same(list[2].params.graph, 'eq=brightness=0.1:contrast=1:saturation=1:gamma=1')
  same(#picture.filters(values, false, nil), 2, 'the graphics card has colors of its own')
end)

test('a picture theme is added to what was chosen for the film', function()
  local picture = require 'picture'
  local plain = picture.mixed(picture.now, picture.read(nil))
  same(#picture.filters(plain, true, nil), 0, 'no theme')
  same(picture.drawing(picture.PLAIN).scale, 'bilinear')
  same(picture.drawing(picture.PLAIN).interpolation, false)
  local look = picture.read({ contrast = 106, saturation = 108, warm = 22, bright = 'x', sharp = 90, motion = 2 })
  same(look.bright, 0, 'only numbers')
  local film = {}
  for key, value in pairs(picture.now) do film[key] = value end
  film.saturation, film.sharpen = 98, -10
  local all = picture.mixed(film, look)
  same(all.contrast, 6)
  same(all.brightness, -6)
  same(all.saturation, 100, 'never beyond the end')
  same(all.sharpen, 35)
  local graph = picture.filters(all, false, nil)
  same(#graph, 1, 'the graphics card does the rest')
  same(graph[1].params.graph, 'colorchannelmixer=rr=1:gg=0.985:bb=0.952')
  same(picture.drawing(look).scale, 'lanczos')
  same(picture.drawing(look)['video-sync'], 'display-resample')
end)

test('small pictures have nothing in the fourth byte', function()
  local thumbs = require 'thumbs'
  same(thumbs.flat('abc\255\n\0d\255'), 'abc\0\n\0d\0')
  same(#thumbs.rounded(('abc\255'):rep(64), 8, 8, 3), 256)
end)

test('HDR becomes usual colors without breaking off', function()
  local picture = require 'picture'
  local lines = {}
  for line in picture.cube(false, 9):gmatch('[^\n]+') do lines[#lines + 1] = line end
  same(#lines, 9 * 9 * 9 + 1)
  same(lines[2], '0.0000 0.0000 0.0000')
  local last = tonumber(lines[#lines]:match('^(%S+)'))
  same(last > 0.98 and last <= 1, true, 'the brightest white')
  local graph = picture.filters(picture.now, true, 'x.cube')[1].params.graph
  same(graph:find('color_trc=bt709', 1, true) ~= nil, true, 'mpv turns nothing twice')
end)

test('200 percent are loud and never break off', function()
  local sound = require 'sound'
  same(sound.gain(100), 1)
  same(sound.gain(200), 4)
  same(#sound.filters({ channels = 'stereo', bands = {} }, 100), 0)
  local loud = sound.filters({ channels = 'stereo', bands = {} }, 200)
  same(loud[1].label, 'limit')
  same(loud[1].params.graph:find('level_in=4.00:limit=0.97', 1, true) ~= nil, true)
  for _, preset in ipairs(sound.PRESETS) do same(#preset[2], #sound.BANDS, preset[1]) end
end)

test('a sound card that hung for a moment is tried again', function()
  local app, sound = require 'app', require 'sound'
  local before = { mp.add_periodic_timer, mp.get_time, mp.get_property, mp.get_property_number, mp.set_property_native, mp.commandv }
  local time, output, look, reloads = 100, 'pipewire', nil, 0
  mp.add_periodic_timer = function(_, run) look = run end
  mp.get_time = function() return time end
  mp.get_property = function(name) return name == 'current-ao' and output or nil end
  mp.get_property_number = function() return 5 end
  mp.set_property_native = function(name, value) if name == 'ao' then output = value == '' and 'pipewire' or value end end
  mp.commandv = function(name) if name == 'ao-reload' then reloads = reloads + 1 end end
  local say = app.say
  app.say = function() end
  sound.start()
  app.change('idle', false)
  for _ = 1, 4 do look() end
  same(output, 'null', 'goes on without sound')
  time = 130
  app.renew('loaded', '/a')
  same(output, 'null', 'not at every file')
  time = 161
  app.change('pause', true)
  same(output, 'null', 'not in a pause')
  app.change('pause', false)
  same(output, 'pipewire', 'the sound is back')
  same(reloads, 2)
  app.renew('loaded', '/b')
  same(reloads, 2, 'nothing to try any more')
  app.change('idle', true)
  app.say = say
  mp.add_periodic_timer, mp.get_time, mp.get_property, mp.get_property_number, mp.set_property_native, mp.commandv = (table.unpack or unpack)(before)
end)

test('subtitles have names that people know', function()
  local subs = require 'subs'
  same(subs.track_name({ id = 2, lang = 'ara' }), 'Arabic')
  same(subs.track_name({ id = 2, lang = 'en', title = 'Commentary' }), 'English · Commentary')
  same(subs.track_name({ id = 3 }), 'Track 3')
end)

--- A list as mpv keeps it, so far as the engine asks for it.
local function pretend(paths, at)
  local list = {}
  for place, path in ipairs(paths) do list[place] = path end
  local calls = {}
  mp.get_property_number = function(name) return name == 'playlist-count' and #list or name == 'playlist-pos' and at or nil end
  mp.get_property = function(name) return list[tonumber(name:match('^playlist/(%d+)/filename$')) + 1] end
  mp.commandv = function(name, a, b)
    calls[#calls + 1] = name
    if name == 'stop' then list, at = {}, -1
    elseif name == 'loadfile' then list[#list + 1] = a
    elseif name == 'playlist-shuffle' then
      local mixed = {}
      for place = #list, 1, -1 do mixed[#mixed + 1] = list[place] end
      list = mixed
    elseif name == 'playlist-play-index' then at = a
    elseif name == 'playlist-remove' then table.remove(list, a + 1)
    elseif name == 'playlist-move' then
      local path = table.remove(list, a + 1)
      table.insert(list, (b > a and b - 1 or b) + 1, path)
    end
  end
  return function() return table.concat(list, ' '), at, calls end
end

test('songs come next, last, or mixed with the chosen one first', function()
  local app, engine = require 'app', require 'engine'
  local look = pretend({ 'a', 'b', 'c' }, 0)
  engine.open({ 'x', 'y' }, { add = true, next = true, only = true })
  same((look()), 'a x y b c')
  engine.open({ 'z' }, { add = true, only = true })
  same((look()), 'a x y b c z')
  look = pretend({ 'a' }, 0)
  engine.open({ 'x', 'y' }, { add = true, next = true, only = true })
  same((look()), 'a x y')
  engine.open({ 'a', 'b', 'c', 'd' }, { at = 2, only = true, shuffle = true })
  local list, at = look()
  same(list, 'b d c a')
  same(at, 0)
  engine.open({ 'a', 'b', 'c' }, { at = 3, only = true, shuffle = false })
  list, at = look()
  same(list, 'a b c')
  same(at, 2)
  app.state.playlist = { 1, 2, 3 }
  engine.list('move', 0, 2)
  same((look()), 'b c a')
  engine.list('move', 2, 0)
  same((look()), 'a b c')
  engine.list('remove', 1)
  same((look()), 'a c')
  engine.list('remove', 7)
  same((look()), 'a c')
  app.state.playlist = {}
  for _, name in ipairs({ 'get_property_number', 'get_property', 'commandv' }) do mp[name] = nil end
end)

test('no key belongs to two actions', function()
  local app = require 'app'
  require 'actions'
  local owners = {}
  for _, action in ipairs(app.actions()) do
    for _, key in ipairs(action.keys or {}) do
      same(owners[key], nil, key .. ' of ' .. action.id)
      owners[key] = action.id
    end
  end
  same(owners.SPACE, 'play-pause')
end)

test('drawings are made of whole numbers', function()
  local path = require 'path'
  same(path.fill(path.parse('M0 0h2v2z'), 1), 'm 0 0 l 16 0 l 16 16')
  same(path.box(10, 10, 0), 'm 0 0 l 80 0 l 80 80 l 0 80')
  same(path.fill(path.parse('M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z'), 1):find('nan'), nil)
end)

for _, case in ipairs(tests) do
  local ok, reason = pcall(case[2])
  if not ok then failed = failed + 1 end
  print((ok and 'ok      ' or 'FAILED  ') .. case[1] .. (ok and '' or '\n        ' .. tostring(reason)))
end
os.exit(failed == 0 and 0 or 1)
