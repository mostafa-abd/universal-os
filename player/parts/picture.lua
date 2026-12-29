--- Colors, sharpness, noise, turning, cutting and zooming of the picture.
local app = require 'app'
local engine = require 'engine'
local prefs = require 'prefs'
local store = require 'store'
local utils = require 'mp.utils'
local words = require 'words'

local picture = {}
local state = app.state

--- Valid for the film that is open, all from -100 to 100 or 0 to 100.
local NONE = { brightness = 0, contrast = 0, saturation = 0, hue = 0, gamma = 0, sharpen = 0, denoise = 0, turn = 0, wide = false, high = false,
  aspect = 'auto', crop = 'none', zoom = 0, x = 0, y = 0, fill = false, deinterlace = 'auto', hdr = 'auto' }
local now = {}
for key, value in pairs(NONE) do now[key] = value end
picture.now = now

--- What System Settings wants for all films. The choices for one film are added to it.
local PLAIN = { contrast = 100, saturation = 100, warm = 0, bright = 0, sharp = 0, motion = 0 }
local theme = PLAIN
picture.PLAIN = PLAIN

--- The values of a film together with those of the theme.
function picture.mixed(values, look)
  local all = {}
  for key, value in pairs(values) do all[key] = value end
  local function add(name, value) all[name] = math.max(-100, math.min(100, all[name] + value)) end
  -- More contrast keeps the middle where it was. More light does not.
  add('contrast', look.contrast - 100 + look.bright)
  add('brightness', 100 - look.contrast)
  add('saturation', look.saturation - 100)
  add('sharpen', math.floor(look.sharp / 2 + 0.5))
  all.warm = look.warm
  return all
end

--- How mpv draws a film of any size and speed on the display.
function picture.drawing(look)
  local smooth = look.motion > 0
  return {
    scale = look.sharp > 50 and 'lanczos' or look.sharp > 0 and 'spline36' or 'bilinear',
    deband = look.sharp > 50,
    -- Between two pictures of a film, the display shows a mixture of both.
    ['video-sync'] = smooth and 'display-resample' or 'audio',
    interpolation = smooth,
    tscale = look.motion > 1 and 'mitchell' or 'oversample',
    -- Also when the film has nearly as many pictures as the display.
    ['interpolation-threshold'] = look.motion > 1 and -1 or 0.01,
  }
end

--- Only numbers count. Everything else is as if there were no theme.
function picture.read(look)
  local all = {}
  for key, plain in pairs(PLAIN) do all[key] = type(look) == 'table' and tonumber(look[key]) or plain end
  return all
end

picture.ASPECTS = { { 'auto', 'Automatic' }, { '16:9', '16:9' }, { '4:3', '4:3' }, { '16:10', '16:10' }, { '1:1', '1:1' }, { '2.35:1', '2.35:1' }, { '1.85:1', '1.85:1' }, { '9:16', '9:16' } }
picture.CROPS = { { 'none', 'Off' }, { '16:9', '16:9' }, { '4:3', '4:3' }, { '16:10', '16:10' }, { '1:1', '1:1' }, { '2.35:1', '2.35:1' }, { '1.85:1', '1.85:1' }, { '9:16', '9:16' } }

local function number(value) return words.number(value, 3) end

local function eq(values)
  if values.brightness == 0 and values.contrast == 0 and values.saturation == 0 and values.gamma == 0 then return nil end
  -- The same strength as the numbers of a graphics card have.
  return ('eq=brightness=%s:contrast=%s:saturation=%s:gamma=%s'):format(
    number(values.brightness / 200), number(1 + values.contrast / 100), number(1 + values.saturation / 100), number(math.exp(math.log(8) * values.gamma / 100)))
end

--- Filters of FFmpeg for these values. `soft` is a picture that the processor draws.
function picture.filters(values, soft, table_file)
  local list = {}
  local function add(label, graph) list[#list + 1] = { name = 'lavfi', label = label, params = { graph = graph } } end
  if table_file then
    -- Large pictures first get as small as any screen that needs this.
    -- The new names of the colors tell mpv that it has nothing left to turn.
    add('hdr', ("scale=w='min(iw,1920)':h=-2:flags=bilinear,format=gbrp10,lut3d=file=%s:interp=trilinear,"
      .. 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv'):format(table_file))
  end
  if values.denoise > 0 then
    local strength = values.denoise / 100 * 8
    add('denoise', ('hqdn3d=%s:%s:%s:%s'):format(number(strength), number(strength * 0.75), number(strength * 1.5), number(strength * 1.1)))
  end
  if soft then
    local graph = {}
    graph[#graph + 1] = eq(values)
    if values.hue ~= 0 then graph[#graph + 1] = 'hue=h=' .. number(values.hue * 1.8) end
    if values.sharpen ~= 0 then graph[#graph + 1] = 'unsharp=5:5:' .. number(values.sharpen / 100 * 1.5) .. ':5:5:0' end
    if #graph > 0 then add('color', table.concat(graph, ',')) end
  end
  if (values.warm or 0) ~= 0 then
    -- Less blue is warmer, and less red is colder.
    local part = math.abs(values.warm) / 100
    local red, green, blue = 1, 1 - 0.07 * part, 1 - 0.22 * part
    if values.warm < 0 then red, green, blue = 1 - 0.2 * part, 1 - 0.08 * part, 1 end
    add('warmth', ('colorchannelmixer=rr=%s:gg=%s:bb=%s'):format(number(red), number(green), number(blue)))
  end
  local flips = {}
  if values.wide then flips[#flips + 1] = 'hflip' end
  if values.high then flips[#flips + 1] = 'vflip' end
  if #flips > 0 then add('flip', table.concat(flips, ',')) end
  return list
end

--- One number of a film in HDR (PQ, or HLG when `hlg`) as light for a usual screen, 0 to 1.
local function light(value, hlg)
  if hlg then
    local e = value <= 0.5 and value * value / 3 or (math.exp((value - 0.55991073) / 0.17883277) + 0.28466892) / 12
    return e * 1000 / 203
  end
  local power = value ^ (1 / 78.84375)
  return (math.max(power - 0.8359375, 0) / (18.8515625 - 18.6875 * power)) ^ (1 / 0.1593017578125) * 10000 / 203
end

local function bent(value)
  -- Below 0.6 nothing changes. What is brighter bends towards white and never breaks off.
  local knee, most = 0.6, 1000 / 203
  if value <= knee then return value end
  local over, room = (value - knee) / (most - knee), 1 - knee
  local slope = (most - knee) / room
  return math.min(1, knee + room * (slope * over / (1 + (slope - 1) * over)))
end

--- The table that turns HDR into usual colors, 33 steps for each of red, green and blue.
function picture.cube(hlg, size)
  size = size or 33
  local lines = { 'LUT_3D_SIZE ' .. size }
  local steps = {}
  for at = 1, size do steps[at] = light((at - 1) / (size - 1), hlg) end
  for b = 1, size do
    for g = 1, size do
      for r = 1, size do
        local red, green, blue = steps[r], steps[g], steps[b]
        -- From the wide colors of BT.2020 to those of BT.709.
        local x = 1.6605 * red - 0.5876 * green - 0.0728 * blue
        local y = -0.1246 * red + 1.1329 * green - 0.0083 * blue
        local z = -0.0182 * red - 0.1006 * green + 1.1187 * blue
        -- One measure for all three keeps the color.
        local top = math.max(x, y, z, 1e-6)
        local measure = bent(top) / top
        local function out(value) return math.max(0, math.min(1, value * measure)) ^ (1 / 2.2) end
        lines[#lines + 1] = ('%.4f %.4f %.4f'):format(out(x), out(y), out(z))
      end
    end
  end
  return table.concat(lines, '\n') .. '\n'
end

local function hdr_table()
  local gamma = state.gamma
  if not app.software or now.hdr == 'off' or (gamma ~= 'pq' and gamma ~= 'hlg') then return nil end
  local path = store.brief .. '/' .. gamma .. '.cube'
  if not utils.file_info(path) then
    local file = io.open(path, 'w')
    if not file then return nil end
    file:write(picture.cube(gamma == 'hlg'))
    file:close()
  end
  return path
end

--- "16:9" of a picture of this size as a cut "WxH+X+Y".
function picture.cut(ratio, width, height)
  local a, b = ratio:match('^([%d.]+):([%d.]+)$')
  if not a or width < 2 or height < 2 then return '' end
  local wanted = tonumber(a) / tonumber(b)
  local w, h = width, height
  if width / height > wanted then w = math.floor(height * wanted / 2 + 0.5) * 2 else h = math.floor(width / wanted / 2 + 0.5) * 2 end
  return ('%dx%d+%d+%d'):format(w, h, math.floor((width - w) / 2), math.floor((height - h) / 2))
end

local before
local function apply()
  local values = picture.mixed(now, theme)
  local filters = picture.filters(values, app.software, hdr_table())
  local text = utils.format_json(filters)
  if text ~= before then
    before = text
    -- Filters need the picture in the memory of the processor.
    engine.set('hwdec', prefs.hardware and not app.software and (#filters > 0 and 'auto-copy-safe' or 'auto-safe') or 'no')
    engine.set('vf', filters)
  end
  if not app.software then
    for _, name in ipairs({ 'brightness', 'contrast', 'saturation', 'hue', 'gamma' }) do engine.set(name, values[name]) end
    engine.set('sharpen', values.sharpen / 50)
    engine.set('target-colorspace-hint', now.hdr == 'off')
  end
  engine.set('video-rotate', now.turn)
  engine.set('video-aspect-override', now.aspect == 'auto' and 'no' or now.aspect)
  local params = mp.get_property_native('video-dec-params') or {}
  engine.set('video-crop', now.crop == 'none' and '' or picture.cut(now.crop, params.w or 0, params.h or 0))
  engine.set('video-zoom', now.zoom)
  engine.set('video-pan-x', now.x)
  engine.set('video-pan-y', now.y)
  engine.set('panscan', now.fill and 1 or 0)
  engine.set('deinterlace', now.deinterlace)
end

local function use(look)
  theme = picture.read(look)
  if not app.software then
    for name, value in pairs(picture.drawing(theme)) do engine.set(name, value) end
  end
end

local waiting = false
local function soon()
  if waiting then return end
  waiting = true
  mp.add_timeout(0.06, function()
    waiting = false
    apply()
  end)
end

function picture.set(name, value)
  if type(NONE[name]) == 'number' and name ~= 'turn' and name ~= 'zoom' and name ~= 'x' and name ~= 'y' then
    value = math.max(-100, math.min(100, math.floor(value + 0.5)))
  end
  now[name] = value
  soon()
  app.renew('look', now)
end

function picture.is_plain(names)
  for _, name in ipairs(names) do
    if now[name] ~= NONE[name] then return false end
  end
  return true
end

function picture.reset(names)
  for _, name in ipairs(names) do now[name] = NONE[name] end
  soon()
  app.renew('look', now)
end

function picture.turn(by)
  picture.set('turn', (now.turn + by) % 360)
  app.say(now.turn == 0 and 'Upright' or 'Turned by ' .. now.turn .. '°', { symbol = by > 0 and 'turnRight' or 'turnLeft' })
end

--- The next one of a list, for a key that goes round.
local function round(list, name, label)
  local at = 1
  for index, choice in ipairs(list) do
    if choice[1] == now[name] then at = index end
  end
  local choice = list[at % #list + 1]
  picture.set(name, choice[1])
  app.say(label .. ': ' .. choice[2], { symbol = 'picture' })
end
function picture.next_aspect() round(picture.ASPECTS, 'aspect', 'Shape') end
function picture.next_crop() round(picture.CROPS, 'crop', 'Cut') end

function picture.zoom(value)
  value = math.max(-1, math.min(3, value))
  if math.abs(value) < 0.03 then value = 0 end
  now.zoom = value
  if value <= 0 then now.x, now.y = 0, 0 end
  soon()
  app.renew('look', now)
  app.say(('Zoom %d%%'):format(math.floor(2 ^ value * 100 + 0.5)), { symbol = 'search' })
end

function picture.move(x, y)
  if now.zoom <= 0 then return end
  local most = (2 ^ now.zoom - 1) / 2 / 2 ^ now.zoom
  now.x, now.y = math.max(-most, math.min(most, now.x + x)), math.max(-most, math.min(most, now.y + y))
  soon()
end

local OF_FILM = { 'turn', 'wide', 'high', 'aspect', 'crop', 'zoom', 'x', 'y', 'hdr', 'deinterlace' }

function picture.renew()
  before = nil
  soon()
end

function picture.start()
  local look = store.read(store.config .. '/theme.json')
  if look then use(look) end
  mp.register_script_message('theme', function(text)
    use(utils.parse_json(text or ''))
    soon()
  end)
  engine.set('hwdec', prefs.hardware and not app.software and 'auto-safe' or 'no')
  -- Colors stay for all films, turning and cutting belong to one.
  mp.register_event('start-file', function()
    for _, name in ipairs(OF_FILM) do now[name] = NONE[name] end
    soon()
  end)
  mp.observe_property('video-dec-params/gamma', 'string', function(_, value)
    state.gamma = value
    if value then soon() end
  end)
  prefs.on_change(function(name)
    if name == 'hardware' then picture.renew() end
  end)
end

return picture
