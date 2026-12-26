/**
 * The things on the tiles of the built-in apps, on a grid of 64 by 64. Original artwork for
 * Universal OS. Each drawing gets the colors that fit its tile: `face` and `side` of white things,
 * `shade` for shadows, `ink` for marks, `line` for text that is only hinted at.
 */
import { t } from '../core/language.js';
import { arabicDays } from './arabic-days.js';
import { everydayArt, everydayTiles } from './everyday-art.js';
import { digits, letters } from './letters.js';
import {
  ball,
  circle,
  fade,
  groove,
  mix,
  rounded,
  soften,
  solid,
  stop,
  SQUIRCLE,
} from './light.js';

/**
 * A word as one shape, centered on `x` and standing on `y`. `text` can also be a list of parts that
 * have one outline each.
 */
export function word(text, x, y, height, { from = letters, space = 0 } = {}) {
  const scale = height / 364;
  const shapes = [...text].map((letter) => from[letter]).filter(Boolean);
  const width = shapes.reduce((sum, [wide]) => sum + wide * scale + space, -space);
  let at = x - width / 2;
  const place = ([wide, path]) => {
    const drawn = `<path d="${path}" transform="translate(${at.toFixed(2)} ${y}) scale(${scale.toFixed(4)})"/>`;
    at += wide * scale + space;
    return drawn;
  };
  return shapes.map(place).join('');
}

/** Evenly spaced teeth around a circle, drawn as one outline. */
function gear(teeth, outer, inner) {
  const step = (2 * Math.PI) / teeth;
  const point = (radius, angle) =>
    `${(32 + radius * Math.sin(angle)).toFixed(2)} ${(32 - radius * Math.cos(angle)).toFixed(2)}`;
  const tooth = (_, i) => {
    const a = i * step;
    return `${point(inner, a - step * 0.33)}L${point(outer, a - step * 0.21)}A${outer} ${outer} 0 0 1 ${point(outer, a + step * 0.21)}L${point(inner, a + step * 0.33)}`;
  };
  return `M${Array.from({ length: teeth }, tooth).join('L')}Z`;
}

/** A star of four points, cut like a stone: each arm has a light and a dark side. */
function gem(x, y, size, waist, [light, bright, middle, dark]) {
  const at = (dx, dy) => `${(x + dx).toFixed(2)} ${(y + dy).toFixed(2)}`;
  const side = (color, a, b) => `<path d="M${at(0, 0)}L${at(...a)}L${at(...b)}Z" fill="${color}"/>`;
  const [s, w] = [size, waist];
  const outline = `M${at(0, -s)}L${at(w, -w)}L${at(s, 0)}L${at(w, w)}L${at(0, s)}L${at(-w, w)}L${at(-s, 0)}L${at(-w, -w)}Z`;
  const facets =
    side(light, [0, -s], [-w, -w]) +
    side(middle, [0, -s], [w, -w]) +
    side(bright, [s, 0], [w, -w]) +
    side(dark, [s, 0], [w, w]) +
    side(dark, [0, s], [w, w]) +
    side(bright, [0, s], [-w, w]) +
    side(middle, [-s, 0], [-w, w]) +
    side(light, [-s, 0], [-w, -w]);
  return { outline, facets };
}

const inside = (drawing) => `<g clip-path="url(#@c)">${drawing}</g>`;
const gradient = ([define, fill], draw) => `<defs>${define}</defs>${draw(fill)}`;

/* ---------- Files, Browser, Messages, Mail, Photos ---------- */

const files = (c) => {
  const back =
    'M10.500 21.500a4.500 4.500 0 0 1 4.500-4.500h8.800c1.500 0 2.600.500 3.600 1.500l2 2H49a4.500 4.500 0 0 1 4.500 4.500V44h-43z';
  const front =
    'M8.800 31.200a3.900 3.900 0 0 1 3.900-4.200h38.600a3.900 3.900 0 0 1 3.900 4.200l-1.200 15a5 5 0 0 1-5 4.600H15a5 5 0 0 1-5-4.600z';
  return (
    solid(back, {
      face: [mix(c.face[0], c.shade, 0.22), mix(c.face[1], c.shade, 0.32)],
      side: c.side,
      thick: 0,
      color: c.shade,
    }) +
    solid(rounded(15, 21.5, 34, 18, 2.4), {
      face: c.paper,
      side: c.side,
      thick: 0,
      soft: 0.8,
      rim: 0,
      strong: 0.16,
      color: c.shade,
    }) +
    solid(front, {
      face: c.face,
      side: c.side,
      thick: 1.5,
      soft: 1.2,
      strong: 0.34,
      color: c.shade,
    })
  );
};

const browser = () => {
  const sea = ball('#8fe3ff', '#2791ff', '#0a35c4', { at: '.34 .25', size: 0.86 });
  const globe = circle(30.5, 30.5, 20);
  const lines =
    '<g fill="none" stroke="#fff" stroke-width="1.500"><g stroke-opacity=".8"><ellipse cx="30.500" cy="30.500" rx="8.800" ry="19.700"/><path d="M10.800 30.500h39.400M13.900 20q16.600 6 33.200 0M13.900 41q16.600-6 33.200 0"/></g></g>';
  const gloss = `<defs><linearGradient id="@gl" x2="0" y2="1">${stop('#fff', 0, 0.7)}${stop('#fff', 1, 0)}</linearGradient></defs><ellipse cx="26.500" cy="19.300" rx="12.500" ry="7.500" fill="url(#@gl)" transform="rotate(-22 26.500 19.300)"/>`;
  const arrow =
    'M34.600 33.300c-.900-2.200 1.100-4.200 3.300-3.300l18 7.300c2.500 1 2.300 4.500-.300 5.200l-6.600 1.800-1.900 6.600c-.700 2.600-4.200 2.800-5.200.300z';
  return (
    gradient(sea, (fill) =>
      solid(globe, {
        face: fill,
        side: '#0a2f9e',
        thick: 0.8,
        down: 1.6,
        soft: 1.8,
        more: lines + gloss,
        rim: 0.7,
        color: '#0a2a6a',
      }),
    ) +
    solid(arrow, {
      face: ['#ffa36b', '#f4501e'],
      side: '#a92a06',
      thick: 1.3,
      soft: 1.3,
      strong: 0.4,
      color: '#06123c',
    })
  );
};

const messages = (c) =>
  `<g opacity=".72">${solid(
    'M42.500 25.500c8 0 13.500 4.600 13.500 10.900 0 3.700-1.900 6.800-5 8.700.1 1.900.9 3.500 2.100 4.900-3-.2-5.500-1.200-7.400-2.700-1 .2-2.100.3-3.200.3-8 0-13.500-4.800-13.500-11.200s5.500-10.900 13.500-10.900z',
    {
      face: [mix(c.face[0], c.shade, 0.12), mix(c.face[1], c.shade, 0.3)],
      side: c.side,
      thick: 0.9,
      color: c.shade,
    },
  )}</g>` +
  solid(
    'M28 12.500c11.300 0 19.500 6.500 19.500 15.200S39.300 42.900 28 42.900c-1.900 0-3.700-.2-5.400-.5-2.500 2-5.900 3.400-9.900 3.700 1.700-1.900 2.800-4.100 3-6.600-4.500-2.800-7.200-7-7.200-11.800C8.500 19 16.700 12.500 28 12.500z',
    { face: c.face, side: c.side, thick: 1.5, soft: 1.5, strong: 0.34, color: c.shade },
  );

const mail = (c) => {
  const body = rounded(9.5, 17, 45, 30.5, 6.2);
  const flap =
    'M10.300 19.800c.900-1.700 2.700-2.800 4.800-2.800h33.800c2.100 0 3.900 1.100 4.800 2.800L36.100 36.300a6 6 0 0 1-8.200 0z';
  const folds = `<path d="m11.500 45.300 14-13.200M52.500 45.300l-14-13.200" stroke="${c.shade}" stroke-opacity=".3" stroke-width="1.100" stroke-linecap="round"/>`;
  return (
    solid(body, {
      face: [mix(c.face[0], c.shade, 0.1), c.face[1]],
      side: c.side,
      thick: 1.5,
      soft: 1.5,
      strong: 0.34,
      more: folds,
      color: c.shade,
    }) +
    solid(flap, {
      face: c.face,
      side: mix(c.face[1], c.shade, 0.25),
      thick: 0.7,
      down: 0.8,
      soft: 0.9,
      strong: 0.3,
      color: c.shade,
    })
  );
};

const photos = () => {
  const sun = ball('#fffbe0', '#ffdc55', '#ffab1f', { at: '.4 .32', size: 0.75 });
  const peak = (path, light, dark, ridge) => {
    const [a, b] = [fade(...light), fade(...dark)];
    return `<defs>${a[0]}${b[0]}</defs><path d="${path}" fill="${a[1]}"/><path d="${ridge}" fill="${b[1]}"/>`;
  };
  return inside(
    soften('<circle cx="43" cy="20.500" r="11" fill="#fff" fill-opacity=".6"/>', 3) +
      gradient(sun, (fill) =>
        solid(circle(43, 20.5, 7.2), {
          face: fill,
          side: '#f09a1a',
          thick: 0.5,
          strong: 0.12,
          rim: 0.6,
        }),
      ) +
      peak(
        'M24 62 41.300 35.800a4 4 0 0 1 6.700 0L66 62z',
        ['#e2edff', '#9dbcf6'],
        ['#a9c4f8', '#5d83de'],
        'M43 62c3.500-7-1.500-9 2-14.500 1.500-2.600-1.800-5-.400-13.500 1.400.100 2.600.7 3.400 1.800L66 62z',
      ) +
      soften(
        '<path d="M-6 62 19.900 29.300a4.800 4.800 0 0 1 7.500 0L52 62z" fill="#08245f" fill-opacity=".5"/>',
        1.6,
      ) +
      peak(
        'M-6 62 19.900 29.300a4.800 4.800 0 0 1 7.500 0L52 62z',
        ['#ffffff', '#d3e1fb'],
        ['#cfdcf6', '#7f9fe4'],
        'M20 62c4.200-8-2.300-11 1.600-18 1.900-3.600-1.200-7 1.900-16.500 1.500 0 2.900.6 3.900 1.800L52 62z',
      ),
  );
};

/* ---------- Calendar, Reminders, Notes, Text Editor ---------- */

const calendar = (c) => {
  const now = new Date();
  const day = now.toLocaleString('en', { weekday: 'short' });
  const name = t(day);
  const label = arabicDays[name]
    ? word([name], 32, 15.5, 8, { from: arabicDays })
    : word(day.toUpperCase(), 32, 16.7, 7.4, { space: 0.5 });
  const band = 'M0 0H64V20.500H0z';
  return (
    inside(
      // The sheets below the first one.
      `<path d="${SQUIRCLE}" transform="translate(0 -1.300)" fill="none" stroke="${c.shade}" stroke-opacity=".16" stroke-width=".5"/><path d="${SQUIRCLE}" transform="translate(0 -2.600)" fill="none" stroke="${c.shade}" stroke-opacity=".16" stroke-width=".5"/>` +
        solid(band, {
          face: ['#ff7a6b', '#ee2d25'],
          side: '#b9130f',
          thick: 1,
          rim: 0,
          soft: 0.9,
          strong: 0.3,
        }),
    ) +
    `<g fill="#7a0906" fill-opacity=".45" transform="translate(0 .6)">${label}</g><g fill="#fff">${label}</g>` +
    `<g fill="${c.ink}">${word(String(now.getDate()), 32, 49.2, 21.5, { from: digits, space: -0.3 })}</g>`
  );
};

const reminders = (c) => {
  const rows = [
    ['#6cc0ff', '#0a78f5', '#0552b4', 18],
    ['#ff8f85', '#f8382c', '#b3170f', 32],
    ['#ffcf62', '#ff9a08', '#bb6500', 46],
  ];
  const tick =
    '<path d="m15.500 18.300 1.900 1.900 3.500-4" fill="none" stroke="#fff" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round"/>';
  return rows
    .map(([light, dark, side, y], i) => {
      const [define, fill] = ball(light, dark, side, { size: 0.95 });
      return (
        `<defs>${define}</defs>` +
        solid(circle(18.2, y, 5.3), {
          face: fill,
          side,
          thick: 0.8,
          soft: 0.9,
          strong: 0.34,
          more: i ? '' : tick,
        }) +
        groove(`M29.500 ${y}h${[20, 16.5, 20][i]}`, 2.7, c)
      );
    })
    .join('');
};

/** A pencil that stands on its point. The turn puts its light side to the top left. */
const pencil = (x, y, [light, color, dark]) => {
  const strip = (from, to, top, bottom, fill) =>
    `<path d="M${from} ${top}V${bottom}H${to}V${top}z" fill="${fill}"/>`;
  const three = (top, bottom, [a, b, d]) =>
    strip(-4, -1.5, top, bottom, a) +
    strip(-1.5, 1.7, top, bottom, b) +
    strip(1.7, 4, top, bottom, d);
  const outline = 'M0 0-4-10.500V-37.500a2 2 0 0 1 2-2H2a2 2 0 0 1 2 2V-10.500z';
  return (
    soften(
      `<path d="${outline}" transform="translate(${x + 1} ${y + 1.8}) rotate(43)" fill="#3a2600" fill-opacity=".45"/>`,
      1.1,
    ) +
    `<g transform="translate(${x} ${y}) rotate(43)"><path d="M0 0-4-10.500-1.500-11.700 1.700-11.700 4-10.500z" fill="#f7d3a1"/><path d="M0 0 1.700-11.700 4-10.500z" fill="#d9a566"/><path d="M0 0-4-10.500-1.500-11.700z" fill="#ffe8c8"/><path d="M0 0-1.400-3.700H1.400z" fill="#3b332e"/>` +
    three(-32, -10.5, [light, color, dark]) +
    three(-34.8, -32, ['#f4f6fa', '#c3c9d4', '#8f97a6']) +
    `<path d="M-4-34.800v-2.700a2 2 0 0 1 2-2h.500v4.700z" fill="#ffb3b6"/><path d="M-1.500-39.500H1.700v4.700h-3.200z" fill="#f58b92"/><path d="M1.700-39.500H2a2 2 0 0 1 2 2v2.700H1.700z" fill="#cf626c"/>` +
    `<path d="M-1.500-10.500V-32M1.700-10.500V-32" stroke="#fff" stroke-opacity=".35" stroke-width=".35"/></g>`
  );
};

const notes = (c) =>
  inside(
    solid('M0 0H64V18H0z', {
      face: ['#ffe98a', '#fdbb16'],
      side: '#c98a04',
      thick: 1,
      rim: 0,
      soft: 0.9,
      strong: 0.3,
    }) +
      `<path d="M9 14.200h46" stroke="#a06a00" stroke-opacity=".5" stroke-width="1.300" stroke-dasharray="0 3.300" stroke-linecap="round"/>` +
      groove('M13 29h30M13 37h21M13 45h14', 2.1, c),
  ) + pencil(27.5, 55, ['#ffc870', '#ff9526', '#d96a0c']);

const editor = (c) => {
  const page =
    'M19 9.500h19.500L49.500 20.500V49a4 4 0 0 1-4 4H19a4 4 0 0 1-4-4V13.500a4 4 0 0 1 4-4z';
  const corner = 'M38.500 9.500 49.500 20.500H42a3.500 3.500 0 0 1-3.500-3.500z';
  const caret =
    'M37.200 31.500c1.700 0 3 .4 3.800 1.300.800-.900 2.100-1.300 3.800-1.300h.700v2.900h-.700c-1.600 0-2.300.600-2.300 2v11.200c0 1.400.700 2 2.300 2h.700v2.900h-.700c-1.700 0-3-.4-3.800-1.300-.800.900-2.100 1.300-3.800 1.300h-.700v-2.900h.700c1.600 0 2.300-.600 2.300-2V38.400c0-1.400-.700-2-2.300-2h-.700v-2.900z';
  return (
    solid(page, {
      face: c.paper,
      side: c.side,
      thick: 1.3,
      soft: 1.5,
      strong: 0.36,
      color: c.shade,
    }) +
    solid(corner, {
      face: [mix(c.paper[1], c.shade, 0.08), mix(c.paper[1], c.shade, 0.24)],
      side: c.side,
      thick: 0,
      down: 0.6,
      soft: 0.7,
      strong: 0.3,
      rim: 0.5,
      color: c.shade,
    }) +
    `<path d="M21 18.500h11M21 25.500h21.500M21 32.500h11.500M21 39.500h11.500M21 46.500h11.500" stroke="${mix(c.paper[1], c.shade, 0.3)}" stroke-width="2.200" stroke-linecap="round"/>` +
    solid(caret, {
      face: ['#6f9dff', '#2a55f0'],
      side: '#1a2fa8',
      thick: 0.9,
      soft: 0.9,
      strong: 0.36,
      rim: 0.6,
    })
  );
};

/* ---------- Weather, Music, Player ---------- */

const weather = (c) => {
  const sun = ball('#fff7bd', '#ffd23a', '#ff9f12', { at: '.38 .3', size: 0.8 });
  const cloud =
    'M21 50a10.300 10.300 0 0 1-1.200-20.530 14.200 14.200 0 0 1 27.100-1.300A11 11 0 0 1 45 50z';
  const puff = ball('#ffffff', '#f3f7ff', mix(c.shade, '#ffffff', 0.62), {
    at: '.36 .2',
    size: 0.95,
  });
  return (
    soften('<circle cx="42" cy="22.500" r="13" fill="#fff3b0" fill-opacity=".6"/>', 3) +
    gradient(sun, (fill) =>
      solid(circle(42, 22.5, 10.8), {
        face: fill,
        side: '#e88a0a',
        thick: 0.7,
        soft: 1.2,
        strong: 0.16,
        color: c.shade,
      }),
    ) +
    gradient(puff, (fill) =>
      solid(cloud, {
        face: c.isDark ? c.face : fill,
        side: c.side,
        thick: 1.2,
        soft: 1.5,
        strong: 0.32,
        color: c.shade,
      }),
    )
  );
};

const music = (c) =>
  solid(
    'M23.300 20.300a4 4 0 0 1 3.100-3.900l17.300-3.900a4 4 0 0 1 4.900 3.900v22.900c0 4.200-3.400 6.900-7.300 6.900-3.600 0-6.200-2.300-6.200-5.300 0-3.300 2.700-5.600 6.700-6.300l1.300-.300c.700-.200 1-.500 1-1.200v-9.300c0-.7-.500-1.100-1.200-.900l-13.800 3.100c-.700.200-1.100.6-1.100 1.300v17c0 4.200-3.400 6.900-7.300 6.900-3.600 0-6.200-2.300-6.200-5.300 0-3.300 2.700-5.600 6.700-6.300l1-.200c.700-.200 1.100-.5 1.100-1.200z',
    { face: c.face, side: c.side, thick: 1.5, soft: 1.5, strong: 0.34, color: c.shade },
  );

const player = (c) =>
  solid(`${circle(32, 31.5, 20.5)}${circle(32, 31.5, 15.3)}`, {
    face: c.face,
    side: c.side,
    thick: 1.3,
    rule: 'evenodd',
    soft: 1.3,
    strong: 0.32,
    color: c.shade,
  }) +
  solid(
    'M27 24.300c0-2.100 2.300-3.400 4.100-2.300l10.700 7c1.700 1.100 1.700 3.500 0 4.600l-10.700 7c-1.800 1.200-4.100-.1-4.100-2.200z',
    {
      face: c.face,
      side: c.side,
      thick: 1.3,
      soft: 1.3,
      strong: 0.32,
      color: c.shade,
    },
  );

/* ---------- Store ---------- */

/** A bag with something on it. The handle goes behind it. */
export const bag = (c, mark) => {
  const handle = 'M23.500 27.500v-6.300a8.500 8.500 0 0 1 17 0v6.300';
  const tube = (color, width, opacity = 1) =>
    `<path d="${handle}" fill="none" stroke="${color}" stroke-opacity="${opacity}" stroke-width="${width}" stroke-linecap="round"/>`;
  return (
    `<g transform="translate(0 1.800)">${tube(c.shade, 4.6, 0.16)}</g>` +
    tube(mix(c.face[1], c.shade, 0.34), 3.6) +
    `<g transform="translate(-.500 -.500)">${tube(mix(c.face[0], c.shade, 0.08), 1.7)}</g>` +
    solid(
      'M17.600 24.500h28.800a3.700 3.700 0 0 1 3.700 3.300l1.900 18.300a5.600 5.600 0 0 1-5.600 6.200H17.600a5.600 5.600 0 0 1-5.600-6.200l1.900-18.300a3.700 3.700 0 0 1 3.700-3.300z',
      { face: c.face, side: c.side, thick: 1.5, soft: 1.5, strong: 0.34, color: c.shade },
    ) +
    mark
  );
};

/** A mark that is printed on something white, with the light of a small step. */
const printed = (c, path, width) =>
  `<g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="${width}"><path d="${path}" stroke="#fff" stroke-opacity=".9" transform="translate(0 .8)"/><path d="${path}" stroke="${c.ink}"/></g>`;

const store = (c) =>
  bag(c, printed(c, 'M32 30.500v13.500m-5.900-5.900 5.900 5.900 5.900-5.900', 3.7));

/* ---------- Calculator, Terminal, Activity, Cleaner, Settings ---------- */

const calculator = (c) => {
  const keys = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => {
    const [x, y] = [18.3 + (i % 3) * 13.7, 31.3 + ((i / 3) | 0) * 9.3];
    const last = i % 3 === 2;
    return solid(rounded(x - 5, y - 3.4, 10, 6.8, 3.4), {
      face: last ? ['#ffbe5c', '#ff930f'] : ['#ffffff', '#d3d7df'],
      side: last ? '#b95f00' : '#84899a',
      thick: 1,
      down: 0.5,
      soft: 0.7,
      strong: 0.34,
      rim: 0.7,
      color: '#000',
    });
  });
  const [define, glass] = fade('#16181d', '#32353d');
  return (
    `<defs>${define}</defs><path d="${rounded(13.3, 11, 37.4, 12.5, 4)}" fill="#fff" fill-opacity=".28" transform="translate(0 .8)"/><path d="${rounded(13.3, 11, 37.4, 12.5, 4)}" fill="${glass}"/>` +
    `<g fill="${c.isDark ? '#ffb340' : '#fff'}">${word('128', 40.2, 20.3, 6, { from: digits, space: 0.3 })}</g>` +
    keys.join('')
  );
};

const terminal = () => {
  const [define, glass] = fade('#23262d', '#08090b');
  const prompt = 'm18.500 23 7.800 6.700-7.800 6.700';
  const glow = (width, opacity) =>
    `<path d="${prompt}" fill="none" stroke="#5dffa0" stroke-opacity="${opacity}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  return (
    `<defs>${define}</defs><path d="${rounded(9, 9, 46, 46, 12)}" fill="#fff" fill-opacity=".2" transform="translate(0 .7)"/><path d="${rounded(9, 9, 46, 46, 12)}" fill="${glass}" stroke="#000" stroke-opacity=".5" stroke-width=".6"/>` +
    soften(glow(5.5, 0.55), 2.2) +
    solid(
      'M16.700 25.100a2.300 2.300 0 0 1 3.200-3.300l7.900 6.500a2.300 2.300 0 0 1 0 3.500l-7.900 6.500a2.300 2.300 0 0 1-3.200-3.300l5.900-4.950z',
      {
        face: ['#c8ffdd', '#4fe58c'],
        side: '#0d8a45',
        thick: 1,
        strong: 0,
        rim: 0.8,
      },
    ) +
    solid(rounded(31.5, 34, 14, 4.4, 1.8), {
      face: ['#ffffff', '#c6ccd8'],
      side: '#6b7180',
      thick: 1,
      strong: 0,
      rim: 0.8,
    })
  );
};

const activity = () => {
  const [define, glass] = fade('#1d232d', '#0a0d12');
  const line = 'M12 34.500h7.500l4.200-9.500 6.600 17 6.700-22.500 4.900 15H47';
  const pulse = (width, color, opacity = 1) =>
    `<path d="${line}" fill="none" stroke="${color}" stroke-opacity="${opacity}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  return (
    `<defs>${define}</defs><path d="${rounded(8.5, 12.5, 47, 39, 9)}" fill="#fff" fill-opacity=".22" transform="translate(0 .7)"/><path d="${rounded(8.5, 12.5, 47, 39, 9)}" fill="${glass}" stroke="#000" stroke-opacity=".5" stroke-width=".6"/>` +
    '<path d="M9 22.200h46M9 32h46M9 41.800h46M20.300 13v38M32 13v38M43.700 13v38" stroke="#9fc4ff" stroke-opacity=".13" stroke-width=".7"/>' +
    soften(pulse(4.5, '#3dff8a', 0.6), 2) +
    `<g transform="translate(0 1)">${pulse(3.3, '#067a38')}</g>${pulse(3.3, '#2ee573')}<g transform="translate(-.200 -.700)">${pulse(1, '#dcffe9', 0.85)}</g>` +
    `${soften('<circle cx="48.500" cy="34.500" r="4.500" fill="#3dff8a" fill-opacity=".8"/>', 1.6)}${solid(circle(48.5, 34.5, 3.5), { face: ['#eafff2', '#45ec86'], side: '#067a38', thick: 0.8, strong: 0, rim: 0.8 })}`
  );
};

/** A window with four panes, and the sign for "less" in front of it. */
const oldWindows = (c) => {
  const pane = (x, y) => rounded(x, y, 14.5, 14.5, 3);
  const panes = pane(13, 13) + pane(30, 13) + pane(13, 30) + pane(30, 30);
  return (
    solid(panes, {
      face: c.face,
      side: c.side,
      thick: 1.4,
      soft: 1.4,
      strong: 0.34,
      color: c.shade,
    }) +
    solid(circle(45, 45, 9.5), { face: ['#ff9a8f', '#e5483d'], side: '#a32219', thick: 1.2 }) +
    '<path d="M40.500 45h9" stroke="#fff" stroke-width="2.800" stroke-linecap="round"/>'
  );
};

/** A clock whose arrow runs back. */
const past = (c) => {
  const ring = 'M17.500 24.500A17 17 0 1 1 15.200 36';
  const stroke = (path, width, color, more = '') =>
    `<path d="${path}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${more}/>`;
  const all = (color, more) =>
    stroke(ring, 5.4, color, more) +
    stroke('M14.800 15.500v10h10', 5.4, color, more) +
    stroke('M32 23v9.800l6.800 4.200', 4.4, color, more);
  return `<g transform="translate(0 1.400)">${all(c.side)}</g>${all(c.face[0])}`;
};

/** An open box that something goes into. */
const things = (c) => {
  const arrow = 'M32 11v17.500M24.500 21.500 32 29l7.500-7.500';
  const stroke = (color) =>
    `<path d="${arrow}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`;
  const box = 'M13 31.500h9.500l3 5h13l3-5H51V46a5 5 0 0 1-5 5H18a5 5 0 0 1-5-5z';
  return (
    solid(box, {
      face: c.face,
      side: c.side,
      thick: 1.5,
      soft: 1.5,
      strong: 0.36,
      color: c.shade,
    }) + `<g transform="translate(0 1.300)">${stroke(c.side)}</g>${stroke(c.face[0])}`
  );
};

const cleaner = (c) => {
  const tones = [
    c.face[0],
    mix(c.face[0], c.shade, 0.07),
    mix(c.face[1], c.shade, 0.16),
    mix(c.face[1], c.shade, 0.34),
  ];
  const star = (x, y, size, waist) => {
    const { outline, facets } = gem(x, y, size, waist, tones);
    return solid(outline, {
      face: tones[0],
      side: c.side,
      thick: size / 14,
      soft: Math.max(0.7, size / 15),
      strong: 0.32,
      more: facets,
      rim: 0.9,
      color: c.shade,
    });
  };
  return star(28, 33.5, 20.5, 5.3) + star(47.5, 17, 8.5, 2.3) + star(48.5, 47.5, 6.2, 1.7);
};

const settings = (c) => {
  const outer = `${gear(12, 22.5, 18.3)}${circle(32, 32, 14)}`;
  const spokes = [0, 120, 240]
    .map((turn) => `<path d="M32 32V17.500" stroke-width="4" transform="rotate(${turn} 32 32)"/>`)
    .join('');
  return (
    `<circle cx="32" cy="32.500" r="15" fill="${c.shade}" fill-opacity=".32"/>` +
    `<g stroke="${c.side}" transform="translate(0 1.200)">${spokes}</g><g stroke="${mix(c.face[1], c.shade, 0.06)}">${spokes}</g>` +
    solid(outer, {
      face: c.face,
      side: c.side,
      thick: 1.5,
      rule: 'evenodd',
      soft: 1.5,
      strong: 0.36,
      color: c.shade,
    }) +
    solid(`${circle(32, 32, 6.8)}${circle(32, 32, 2.6)}`, {
      face: c.face,
      side: c.side,
      thick: 1.2,
      rule: 'evenodd',
      soft: 0.8,
      strong: 0.36,
      color: c.shade,
    })
  );
};

/* ---------- Install, Info, About, Apps ---------- */

const setup = (c) =>
  solid(
    'M17.700 27.500h28.600a4.500 4.500 0 0 1 4.200 3l3.800 11.500H9.700l3.800-11.500a4.500 4.500 0 0 1 4.200-3z',
    {
      face: [mix(c.face[1], c.shade, 0.1), c.face[0]],
      side: c.side,
      thick: 0,
      soft: 1.4,
      strong: 0.3,
      color: c.shade,
    },
  ) +
  solid(rounded(9.5, 38.5, 45, 13, 4.5), {
    face: c.face,
    side: c.side,
    thick: 1.5,
    soft: 1.5,
    strong: 0.34,
    color: c.shade,
    more: `<path d="M15.500 45h17" stroke="${c.shade}" stroke-opacity=".28" stroke-width="2.200" stroke-linecap="round"/><circle cx="47.500" cy="45" r="2.300" fill="#2fcf5f"/><circle cx="46.900" cy="44.300" r=".8" fill="#fff" fill-opacity=".8"/>`,
  }) +
  solid(
    'M29 11.700a2.200 2.200 0 0 1 2.200-2.200h1.600a2.200 2.200 0 0 1 2.200 2.200v9.800h3.900c1.900 0 2.900 2.200 1.600 3.600l-6.900 7.500a2.200 2.200 0 0 1-3.200 0l-6.900-7.500c-1.300-1.400-.300-3.600 1.600-3.600H29z',
    {
      face: c.isDark ? ['#ffffff', '#dfe5f0'] : c.face,
      side: c.side,
      thick: 1.3,
      soft: 1.2,
      strong: 0.3,
      color: c.shade,
    },
  );

const info = (c) => {
  const [define, fill] = fade(...(c.isDark ? c.face : ['#ffffff', '#dfe6f2']));
  return (
    solid(circle(32, 31.5, 19.5), {
      face: ['#7cc8ff', '#0a70f0'],
      side: '#0746a5',
      thick: 1.5,
      soft: 1.5,
      strong: 0.34,
      rim: 0.8,
    }) +
    `<defs>${define}</defs>` +
    solid(circle(32, 22.2, 3.2), {
      face: fill,
      side: '#8fb4e6',
      thick: 0.7,
      soft: 0.6,
      strong: 0.34,
      rim: 0.6,
    }) +
    solid(rounded(29.2, 28, 5.6, 15, 2.8), {
      face: fill,
      side: '#8fb4e6',
      thick: 0.8,
      soft: 0.6,
      strong: 0.34,
      rim: 0.6,
    })
  );
};

const about = (c) => {
  const [define, light] = fade('#8fd4ff', '#5a5cf0');
  return (
    solid(rounded(12, 13, 40, 28, 4.2), {
      face: ['#4a4f5b', '#1d2027'],
      side: '#0c0e12',
      thick: 0.8,
      soft: 1.5,
      strong: 0.34,
      color: c.shade,
      more: `<defs>${define}</defs><path d="${rounded(14.2, 15.2, 35.6, 23.6, 2.4)}" fill="${light}"/><path d="M14.200 32V17.600a2.400 2.400 0 0 1 2.400-2.400H38z" fill="#fff" fill-opacity=".2"/>`,
    }) +
    solid(
      'M9.500 42.500h45l1.900 4.100c.600 1.300-.300 2.900-1.900 2.900h-45c-1.600 0-2.500-1.600-1.900-2.900z',
      {
        face: ['#ffffff', '#cfd4de'],
        side: '#8a909e',
        thick: 1.2,
        soft: 1.3,
        strong: 0.36,
        color: c.shade,
        more: '<path d="M27 42.500h10l.700 1.500a.8.8 0 0 1-.7 1.100H27a.8.8 0 0 1-.7-1.100z" fill="#8a909e" fill-opacity=".55"/>',
      },
    )
  );
};

/** A speech bubble with a mark in it. */
const report = (c) => {
  const mark = (path) =>
    solid(path, {
      face: ['#ffb14a', '#ee6412'],
      side: '#a8420a',
      thick: 0.8,
      soft: 0.6,
      strong: 0.34,
      rim: 0.6,
    });
  return (
    solid(
      'M20 14h24a8 8 0 0 1 8 8v13a8 8 0 0 1-8 8H33l-9.500 8c-.900.800-2.300.100-2.300-1.100V43H20a8 8 0 0 1-8-8V22a8 8 0 0 1 8-8z',
      {
        face: c.isDark ? c.face : ['#ffffff', '#ffe9d2'],
        side: '#c9803f',
        thick: 1.5,
        soft: 1.5,
        strong: 0.34,
        color: c.shade,
      },
    ) +
    mark(rounded(29.4, 19, 5.2, 12, 2.6)) +
    mark(circle(32, 36.4, 2.9))
  );
};

const apps = () =>
  [
    ['#ff938a', '#f8382e', '#b0150e'],
    ['#ffd976', '#ff9d0a', '#bd6700'],
    ['#7dee95', '#1fb646', '#0a7a28'],
    ['#7ee9f4', '#10a5c0', '#06708a'],
    ['#7cc5ff', '#0a6cf2', '#0546a6'],
    ['#b9a8ff', '#6a47e6', '#41249f'],
    ['#ffa9c8', '#f53d78', '#a81549'],
    ['#d2d5dc', '#7d8087', '#4d5058'],
    ['#ffc08c', '#fa6e1c', '#b04304'],
  ]
    .map(([top, bottom, side], i) =>
      solid(rounded(12.2 + (i % 3) * 14, 11.7 + ((i / 3) | 0) * 14, 11.6, 11.6, 3.7), {
        face: [top, bottom],
        side,
        thick: 1,
        down: 0.6,
        soft: 0.8,
        strong: 0.3,
        rim: 0.9,
      }),
    )
    .join('');

/* ---------- Phone, Office, Screenshot, Drivers ---------- */

const phone = (c) => {
  const screen =
    'M25.600 12.800h12.800a3.400 3.400 0 0 1 3.400 3.400v31a3.400 3.400 0 0 1-3.400 3.400H25.600a3.400 3.400 0 0 1-3.400-3.400v-31a3.400 3.400 0 0 1 3.400-3.400z';
  const [define, picture] = fade('#ffb86b', '#6b4dff', { along: 'x1=".2" x2=".7" y2="1"' });
  const waves = (path, side, color) =>
    `<path d="${path}" transform="translate(0 ${side})" stroke="${color}"/>`;
  const wave = 'M12.500 25.500a13 13 0 0 0 0 13M51.500 25.500a13 13 0 0 1 0 13';
  return (
    `<g fill="none" stroke-width="3" stroke-linecap="round">${waves(wave, 2.2, mix(c.shade, c.face[1], 0.2) + '40')}${waves(wave, 1.1, c.side)}${waves(wave, 0, c.face[0])}</g>` +
    solid(rounded(19.7, 10.3, 24.6, 42.8, 5.9), {
      face: ['#5a606e', '#15171c'],
      side: '#05060a',
      thick: 1.3,
      soft: 1.5,
      strong: 0.4,
      color: c.shade,
      more: `<defs>${define}</defs><path d="${screen}" fill="${picture}"/><circle cx="36.500" cy="24" r="4.600" fill="#fff3c4" fill-opacity=".9"/><path d="M22.200 41.500c5-7.500 9.500-5.500 12-2s5 3.500 7.600.5v7.200a3.400 3.400 0 0 1-3.400 3.400H25.600a3.400 3.400 0 0 1-3.400-3.400z" fill="#2a1a8a" fill-opacity=".55"/><path d="M22.200 38V16.200a3.400 3.400 0 0 1 3.400-3.400h12z" fill="#fff" fill-opacity=".16"/><rect x="28.700" y="14.700" width="6.600" height="2" rx="1" fill="#0b0c10"/>`,
    })
  );
};

const office = () => {
  const sheet = rounded(-11, -15.5, 22, 31, 4);
  const card = (x, y, turn, face, side, marks) =>
    `<g transform="translate(${x} ${y}) rotate(${turn})">${solid(sheet, { face, side, thick: 1.3, soft: 1.3, strong: 0.34, more: marks })}</g>`;
  const line = (path) =>
    `<path d="${path}" stroke="#fff" stroke-opacity=".95" stroke-width="2.200" stroke-linecap="round" fill="none"/>`;
  return (
    card(
      20.5,
      32.5,
      -15,
      ['#ffb066', '#f0611a'],
      '#a93b06',
      '<circle cx="-2.500" cy="-5" r="4.500" fill="none" stroke="#fff" stroke-opacity=".95" stroke-width="2.200"/>',
    ) +
    card(
      43.5,
      32.5,
      15,
      ['#74e08f', '#17a24a'],
      '#0b6b2e',
      line('M-1-8.500h7M-1-3.500h7M1 1.500h5M3-8.500v12'),
    ) +
    card(
      32,
      31,
      0,
      ['#7db9ff', '#1b63ea'],
      '#0f3fa3',
      line('M-5.500-8h11M-5.500-2.500h11M-5.500 3h11M-5.500 8.500h6'),
    )
  );
};

const screenshot = (c) => {
  const corners =
    'M11 21.500V17a6 6 0 0 1 6-6h4.500M42.500 11H47a6 6 0 0 1 6 6v4.500M53 42.500V47a6 6 0 0 1-6 6h-4.500M21.500 53H17a6 6 0 0 1-6-6v-4.500';
  const frame = (down, color, width = 3.8, opacity = 1) =>
    `<path d="${corners}" transform="translate(0 ${down})" stroke="${color}" stroke-width="${width}" stroke-opacity="${opacity}"/>`;
  const [ringShade, ring] = fade(c.face[0], c.face[1]);
  const [glassShade, glass] = ball('#7b8cff', '#28205f', '#07060f', { at: '.4 .3', size: 0.8 });
  return (
    `<g fill="none" stroke-linecap="round">${frame(2.8, c.shade, 4.8, 0.16)}${frame(1.2, c.side)}${frame(0, c.face[0])}</g>` +
    `<defs>${ringShade}${glassShade}</defs>` +
    solid(circle(32, 32, 13.5), {
      face: ring,
      side: c.side,
      thick: 1.4,
      soft: 1.4,
      strong: 0.4,
      color: c.shade,
    }) +
    `<circle cx="32" cy="32" r="10" fill="${glass}" stroke="#000" stroke-opacity=".35" stroke-width=".7"/><circle cx="32" cy="32" r="6" fill="none" stroke="#a9b6ff" stroke-opacity=".35" stroke-width="1"/>` +
    '<ellipse cx="28.700" cy="27.600" rx="3.600" ry="2.400" fill="#fff" fill-opacity=".85" transform="rotate(-38 28.700 27.600)"/><circle cx="35.800" cy="36.800" r="1.500" fill="#ff9be0" fill-opacity=".8"/>'
  );
};

const drivers = (c) => {
  const pin = (i) => 22 + i * 6.67;
  const pins = [0, 1, 2, 3].map((i) => `M${pin(i)} 10.500v43M10.500 ${pin(i)}h43`).join('');
  const legs = (down, color) =>
    `<path d="${pins}" transform="translate(0 ${down})" stroke="${color}"/>`;
  return (
    `<g fill="none" stroke-width="3" stroke-linecap="round">${legs(2, `${mix(c.shade, '#000000', 0.3)}30`)}${legs(0.9, '#a8690a')}${legs(0, '#ffd36b')}</g>` +
    solid(rounded(15.5, 15, 33, 33, 6.5), {
      face: ['#5b6272', '#1c1f27'],
      side: '#090a0e',
      thick: 1.5,
      soft: 1.5,
      strong: 0.3,
      color: c.shade,
    }) +
    `<path d="${rounded(20, 19.5, 24, 24, 3.6)}" fill="#fff" fill-opacity=".12" transform="translate(0 .6)"/><path d="${rounded(20, 19.5, 24, 24, 3.6)}" fill="#14161c"/><circle cx="19.300" cy="18.800" r="1.100" fill="#aab2c4"/>` +
    solid(
      'M24.300 32.300a2.300 2.300 0 0 1 3.300-3.200l3 3 6.200-7.100a2.300 2.300 0 0 1 3.500 3l-7.900 9a2.300 2.300 0 0 1-3.400.1z',
      {
        face: ['#c9ffdf', '#36dc7c'],
        side: '#0a7d3f',
        thick: 1,
        strong: 0,
        rim: 0.8,
      },
    )
  );
};

/* ---------- The store of each system: the same bag with another mark ---------- */

/** A box whose lid is held by a zip. */
const archives = (c) => {
  const teeth = [0, 1, 2, 3]
    .map(
      (i) =>
        `<rect x="${i % 2 ? 32.3 : 28.5}" y="${15.9 + i * 2.7}" width="3.2" height="1.7" rx=".7" fill="${c.ink}" fill-opacity=".72"/>`,
    )
    .join('');
  const puller =
    'M29.600 32.500h4.800l1.700 7.800a2.600 2.600 0 0 1-2.500 3.200h-3.200a2.600 2.600 0 0 1-2.500-3.200zM32 37a1.600 1.600 0 1 0 0 3.200 1.600 1.600 0 0 0 0-3.200z';
  return (
    solid(rounded(13.5, 25, 37, 27, 5.5), {
      face: [mix(c.face[0], c.shade, 0.03), mix(c.face[1], c.shade, 0.08)],
      side: c.side,
    }) +
    `<path d="M13.500 27.500h37v3.200h-37z" fill="${c.shade}" fill-opacity=".16"/>` +
    solid(rounded(10.5, 13.5, 43, 14, 4.4), { face: c.face, side: c.side, soft: 1 }) +
    teeth +
    solid(puller, {
      face: ['#fff3c4', '#ffc23d'],
      side: '#c77800',
      thick: 0.7,
      rim: 0.6,
      rule: 'evenodd',
    })
  );
};

const marks = {
  uos: 'M25.500 32.500v4.500a6.500 6.500 0 0 0 13 0v-4.500',
  android:
    'M28.700 30.500h6.600a2 2 0 0 1 2 2V44.500a2 2 0 0 1-2 2h-6.600a2 2 0 0 1-2-2V32.500a2 2 0 0 1 2-2ZM31 43.300h2',
  windows: 'M23.500 31.500h17v13h-17zM23.500 36h17',
  apple:
    'M32 29.800l2.600 5.300 5.800.8-4.200 4.100 1 5.800-5.200-2.700-5.200 2.700 1-5.800-4.200-4.100 5.800-.8z',
  linux: 'm24.500 33 5.500 4.800-5.500 4.800M33 43h7',
  web: 'M32 29.500a8.700 8.700 0 1 0 0 17.400 8.700 8.700 0 0 0 0-17.400ZM23.300 38.200h17.400M32 29.500c-5 5.300-5 12.100 0 17.400 5-5.300 5-12.100 0-17.400',
};
const stores = Object.fromEntries(
  Object.entries(marks).map(([id, path]) => [
    `store-${id}`,
    (c) => bag(c, printed(c, path, { uos: 4.2, web: 1.9 }[id] ?? 2.5)),
  ]),
);

/** By the name of the app. */
export const appArt = {
  files,
  browser,
  messages,
  mail,
  photos,
  calendar,
  reminders,
  notes,
  editor,
  weather,
  music,
  player,
  store,
  calculator,
  terminal,
  activity,
  cleaner,
  things,
  past,
  'old-windows': oldWindows,
  settings,
  setup,
  info,
  about,
  report,
  apps,
  phone,
  office,
  screenshot,
  drivers,
  archives,
  ...stores,
  ...everydayArt,
};

/** Tiles that belong to the art. Other apps bring the colors of their tile along. */
export const tiles = {
  files: ['#74ccff', '#0a72f0'],
  messages: ['#86f29a', '#14b63b'],
  mail: ['#62c4ff', '#0a66f2'],
  photos: ['#a6e2ff', '#4c79f0'],
  editor: ['#a7b4ff', '#5a55e0'],
  weather: ['#7cccff', '#1c62d6'],
  music: ['#ff8aa0', '#ee1c42'],
  player: ['#c58bff', '#5a24dc'],
  store: ['#62ccff', '#0a64ee'],
  settings: ['#c6cad2', '#6c717c'],
  info: ['#f5f6f9', '#d5d9e1'],
  about: ['#c6cad2', '#6c717c'],
  report: ['#ffc069', '#ef6a18'],
  phone: ['#a2f5cf', '#0fa578'],
  office: ['#ffffff', '#e6eaf2'],
  screenshot: ['#a3abc0', '#4a5166'],
  drivers: ['#8ea2ff', '#2f3fc4'],
  archives: ['#ffc874', '#f07b12'],
  'store-uos': ['#7f8bff', '#3a2fd8'],
  'store-android': ['#86ecb0', '#12a05c'],
  'store-windows': ['#6fdcf2', '#0b8bc0'],
  'store-apple': ['#a9b0bd', '#4d5463'],
  'store-linux': ['#ffc56b', '#ee7a12'],
  'store-web': ['#d3a0ff', '#8a36dd'],
  ...everydayTiles,
};
