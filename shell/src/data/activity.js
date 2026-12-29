/**
 * What runs on this computer, for the app Activity. The computer only counts up, see
 * system/src/processes.rs. What happened between two looks is worked out here.
 */
import { appName } from './apps.js';
import { ANDROID_WINDOW } from './live-apps.js';
import { isOfficeApp } from './office.js';
import { shellId } from './store-ids.js';

/** Groups that are no app. Only the processes in "other" can be ended one by one. */
const NAMES = {
  desktop: 'Universal OS',
  system: 'System',
  other: 'Other Processes',
  wine: 'Windows Support',
  android: 'Android',
};
export const isFixed = (group) => group === 'desktop' || group === 'system';

/** The id of the app in the shell that a group stands for, or null. */
export function appOf(group) {
  const [kind, name] = [group.split(':')[0], group.slice(group.indexOf(':') + 1)];
  if (kind === 'flatpak') return shellId(`linux-${name}`);
  if (kind === 'entry') return `entry-${name}`;
  if (kind === 'wine') return name === 'wine' ? 'wine' : `win-${name}`;
  if (kind === 'android') return ANDROID_WINDOW;
  return ['browser', 'terminal', 'player'].includes(kind) || isOfficeApp(kind) ? kind : null;
}

export function groupName(group) {
  if (NAMES[group]) return NAMES[group];
  const name = appName(appOf(group));
  // An app without an entry of its own, such as a helper that another one brought along.
  return name === 'App' ? group.slice(group.lastIndexOf('.') + 1).replace(/^wine:/, '') : name;
}

const keyOf = ({ id, start }) => `${id}-${start}`;
const share = (part, all) => (all > 0 ? Math.min(100, Math.max(0, (part / all) * 100)) : 0);

/**
 * Bytes per second of each app: { group: { read, written, come, gone } }. The kernel counts for
 * groups of processes, which are the `sources`. Where it does not, the processes count themselves.
 */
function flowsOf(before, now, seconds) {
  const flows = {};
  const add = (group, key, bytes) => {
    const flow = (flows[group] ??= {});
    flow[key] = (flow[key] ?? 0) + Math.max(0, bytes) / seconds;
  };
  const count = (list, old, keyOf) => {
    const known = new Map(old.map((one) => [keyOf(one), one]));
    for (const one of list)
      for (const key of ['read', 'written', 'come', 'gone'])
        // What is new here has moved everything since the last look.
        if (one[key] != null) add(one.group, key, one[key] - (known.get(keyOf(one))?.[key] ?? 0));
  };
  count(now.sources ?? [], before.sources ?? [], ({ key }) => key);
  count(
    now.processes.filter((one) => !one.counted),
    before.processes,
    keyOf,
  );
  return flows;
}

/** How busy each core was, in percent. */
const coresOf = (before, now) =>
  (now.cores ?? []).map(([busy, time], i) => {
    const [busyBefore, timeBefore] = before.cores?.[i] ?? [busy, time];
    return share(busy - busyBefore, time - timeBefore);
  });

/**
 * Puts two looks together. Without an earlier one there is no use of the processor yet, so `cpu`
 * and everything per second is null. 100 percent is the whole computer with all its cores.
 */
export function compare(before, now) {
  const seconds = before ? (now.at - before.at) / 1000 : 0;
  const isNews = seconds > 0;
  const time = isNews ? now.time - before.time : 0;
  const rate = (key) => (isNews ? Math.max(0, now[key] - before[key]) / seconds : null);
  const old = new Map(before?.processes.map((one) => [keyOf(one), one]));
  const processes = now.processes.map((one) => {
    // Everything that a new process has used was used since the last look.
    const { time: earlier = 0, ...then } = old.get(keyOf(one)) ?? {};
    const moved = (key) => one[key] - (then[key] ?? 0);
    return {
      ...one,
      key: keyOf(one),
      cpu: isNews ? share(one.time - earlier, time) : null,
      flow:
        isNews && one.read != null
          ? { read: moved('read') / seconds, written: moved('written') / seconds }
          : {},
    };
  });
  return {
    cpu: isNews ? share(now.busy - before.busy, time) : null,
    memory: now.memory - now.free,
    memoryTotal: now.memory,
    swap: now.swap - now.swapFree,
    swapTotal: now.swap,
    squeezed: now.squeezed,
    read: rate('read'),
    written: rate('written'),
    come: rate('come'),
    gone: rate('gone'),
    cores: isNews ? coresOf(before, now) : [],
    graphics: now.graphics ?? null,
    network: now.network ?? null,
    flows: isNews ? flowsOf(before, now, seconds) : {},
    processes,
  };
}

const sum = (a, b) => (a == null && b == null ? null : (a ?? 0) + (b ?? 0));
/** What a row shows and is sorted by: bytes per second of both ways, or null when nobody knows. */
export const diskOf = ({ flow }) => sum(flow?.read, flow?.written);
export const networkOf = ({ flow }) => sum(flow?.come, flow?.gone);

/**
 * One row for each app: { key, name, cpu, memory, count }. With everything that `compare` found it
 * also has `flow` and `graphics`.
 */
export function groupsOf(processes, { flows = {}, graphics } = {}) {
  const groups = new Map();
  for (const { group, cpu, memory } of processes) {
    const row = groups.get(group) ?? { key: group, group, name: groupName(group), count: 0 };
    row.flow = flows[group] ?? {};
    row.graphics = graphics?.each ? (graphics.apps?.[group] ?? 0) : null;
    row.count++;
    row.memory = (row.memory ?? 0) + memory;
    row.cpu = cpu == null ? null : (row.cpu ?? 0) + cpu;
    groups.set(group, row);
  }
  return [...groups.values()];
}

/** `by` is 'name', 'cpu', 'memory', 'disk', 'network' or 'graphics'. Equal rows are in the order of their names. */
export function arrange(rows, { by, up, wanted }) {
  const words = wanted.trim().toLowerCase();
  const found = words
    ? rows.filter(({ name, about = '' }) => `${name} ${about}`.toLowerCase().includes(words))
    : [...rows];
  const byName = (a, b) => a.name.localeCompare(b.name, 'en') || a.key.localeCompare(b.key, 'en');
  const way = up ? 1 : -1;
  // What is shown as the same number stays in its place, so the list does not jump around.
  const shown = {
    cpu: (row) => Math.round((row.cpu ?? 0) * 10),
    memory: (row) => row.memory,
    disk: (row) => Math.round(diskOf(row) ?? -1),
    network: (row) => Math.round(networkOf(row) ?? -1),
    graphics: (row) => Math.round(row.graphics ?? -1),
  };
  return found.sort((a, b) =>
    by === 'name' ? way * byName(a, b) : way * (shown[by](a) - shown[by](b)) || byName(a, b),
  );
}

/* ---------- Samples ---------- */

/** [group, name, memory in MB, processor time for each second, KB on the disk, KB in the network] */
const running = [
  ['desktop', 'labwc', 48, 1.1],
  ['desktop', 'brave', 212, 2.6],
  ['desktop', 'universal-os-br', 9, 0.1],
  ['desktop', 'pipewire', 11, 0.3],
  ['browser', 'brave', 131, 1.2],
  ['browser', 'brave', 184, 5.4, 22, 288],
  ['terminal', 'terminal', 48, 0],
  ['terminal', 'bash', 4, 0],
  ['flatpak:org.gimp.GIMP', 'gimp-3.0', 236, 0],
  ['flatpak:org.videolan.VLC', 'vlc', 88, 6.8, 54, 12],
  ['other', 'syncthing', 41, 0.4, 24, 26],
  ['system', 'systemd', 12, 0.1],
  ['system', 'NetworkManager', 15, 0.1],
];

/** An invented computer that goes on counting, for the browser and the test app. */
export function sampleLook(at = Date.now()) {
  const second = at / 1000;
  const wave = (speed, i = 0) => 1 + 0.6 * Math.sin(second / speed + i);
  // Totals may only grow, so each one is the sum of a steady part and a small wave.
  const grown = (each, speed, i) => each * (second + 0.6 * speed * Math.sin(second / speed + i));
  const processes = running.map(([group, name, memory, each, disk = 0], i) => ({
    id: 400 + i * 37,
    start: 100 + i,
    name,
    group,
    time: grown(each * 4, 5 + i, i),
    memory: Math.round(memory * 1e6 * (0.97 + 0.03 * wave(9, i))),
    read: grown(disk * 700, 4 + i, i),
    written: grown(disk * 300, 7 + i, i),
  }));
  const sources = running.flatMap(([group, name, , , , moved = 0], i) => ({
    key: `net ${name} ${i}`,
    group,
    come: grown(moved * 930, 6 + i, i),
    gone: grown(moved * 70, 5 + i, i),
  }));
  const used = processes.reduce((sum, one) => sum + one.time, 0);
  return {
    at,
    busy: used,
    time: 400 * second,
    memory: 4e9,
    free: Math.round(2.62e9 + 4e7 * wave(11)),
    swap: 2e9,
    swapFree: 1.84e9,
    squeezed: 5.2e7,
    read: grown(140_000, 4, 0),
    written: grown(60_000, 7, 1),
    come: grown(310_000, 6, 2),
    gone: grown(24_000, 5, 3),
    cores: [1.5, 0.9, 1.2, 0.4].map((part, i) => [
      (used / 4) * part + 20 * Math.sin(second / 7 + i),
      100 * second,
    ]),
    graphics: {
      busy: Math.round(9 * wave(6)),
      each: true,
      apps: { desktop: 3 * wave(6), 'flatpak:org.videolan.VLC': 6 * wave(6) },
    },
    network: { each: true, problem: '' },
    sources,
    processes,
  };
}
