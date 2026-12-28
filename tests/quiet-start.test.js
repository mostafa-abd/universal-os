/** No line of text before the start-up screen, and no start is given up for that. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const python = ['python3', 'python'].find((name) => spawnSync(name, ['-c', '']).status === 0);
const script = 'image/config/includes.chroot/usr/libexec/universal-os/quiet-start';

const files = {
  'boot.img': '\x01\x02GRUB \0Geom\0Hard Disk\0Read\0 Error\r\n\0',
  'boot_hybrid.img': '\x03GRUB \0Geom\0Read\0 Error\r\n\0',
  'diskboot.img': '\x04loading\0.\0\r\n\0Geom\0Read\0 Error\0',
  'kernel.img': 'not yet\0Welcome to GRUB!\n\n\0fw_path\0',
};
const quiet = {
  'boot.img': '\x01\x02\0RUB \0Geom\0Hard Disk\0Read\0 Error\r\n\0',
  'boot_hybrid.img': '\x03\0RUB \0Geom\0Read\0 Error\r\n\0',
  'diskboot.img': '\x04\0oading\0\0\0\0\n\0Geom\0Read\0 Error\0',
  'kernel.img': 'not yet\0\0elcome to GRUB!\n\n\0fw_path\0',
};

const run = async (content, times = 1) => {
  const folder = await mkdtemp(join(tmpdir(), 'quiet-'));
  try {
    for (const [name, text] of Object.entries(content))
      await writeFile(join(folder, name), text, 'latin1');
    for (let time = 0; time < times; time += 1)
      assert.equal(spawnSync(python, ['-B', script, folder]).status, 0);
    const after = {};
    for (const name of Object.keys(content))
      after[name] = await readFile(join(folder, name), 'latin1');
    return after;
  } finally {
    await rm(folder, { recursive: true });
  }
};

test(
  'the greetings end before their first letter, errors keep their words',
  { skip: !python },
  async () => {
    assert.deepEqual(await run(files), quiet);
    assert.deepEqual(await run(files, 2), quiet);
  },
);

test('a start program that looks different stays as it is', { skip: !python }, async () => {
  const other = { ...files, 'kernel.img': 'Welcome to GRUB!\n\n\0Welcome to GRUB!\n\n\0' };
  assert.equal((await run(other))['kernel.img'], other['kernel.img']);
});
