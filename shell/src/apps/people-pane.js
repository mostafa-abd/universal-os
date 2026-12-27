/** The accounts of this computer in System Settings › Users & Password, and signing out. */
import { joined, t } from '../core/language.js';
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, saveAll } from '../core/prefs.js';
import { call, installed } from '../core/system.js';
import { problemWithPassword, suggestUser, systemNameOf } from '../data/setup.js';
import { avatar } from '../art/icons.js';
import { hueOfPerson, initialsOf, knownAccount, loadAccount } from '../shell/account.js';
import { ownFace, signs, usePhoto, useSign } from '../shell/face.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { lossPart } from '../shell/power.js';
import { renderWindow, windows } from '../shell/windows.js';
import { chooseFile } from './file-dialog.js';
import { openForm, refuse, secret, send } from './password-dialog.js';
import { button, group, heading, row, switchRow, value } from './settings-rows.js';

/** What the keeper knows: { people, guest, automatic, full }. */
let house = null;

export async function loadPeople() {
  if (!installed) return;
  house = await call('people.list').catch(() => house);
  if (windows.has('settings')) renderWindow('settings');
}

/** What belongs to the user. */
export function ownRows(account) {
  return group(
    `<div class="setting person"><button class="face-button" ${on('people:face')} title="Change the picture" aria-label="Change the picture">${ownFace()}</button><span><b dir="auto">${esc(account.name)}</b><small>${esc(account.user)} · ${account.admin === false ? 'Standard account' : 'Manages this computer'}</small></span><span class="setting-buttons">${button('people:face', '', 'Picture…')}${button('people:rename', account.user, 'Name…')}</span></div>`,
  );
}

const about = ({ admin, on: isOn, disk }, encrypted) =>
  [
    admin ? 'Manages this computer' : 'Standard account',
    encrypted && !disk && 'cannot start it',
    isOn && 'signed in',
  ]
    .filter(Boolean)
    .join(' · ');

const personRow = (person, { encrypted, admin }) =>
  `<div class="setting person">${avatar(esc(initialsOf(person.name)), hueOfPerson(person.uid))}<span><b dir="auto">${esc(person.name)}</b><small>${about(person, encrypted)}</small></span>${
    admin && !person.first
      ? `<span class="setting-buttons">${button('people:edit', person.user, 'Change…')}</span>`
      : ''
  }</div>`;

export function othersPart(account) {
  if (!house) return '';
  const others = house.people.filter(({ user }) => user !== account.user);
  const first = house.people.find((person) => person.first);
  const canChange = account.admin !== false;
  return (
    heading('Other people') +
    group(
      ...others.map((person) => personRow(person, account)),
      canChange
        ? row(
            others.length ? 'Add another person' : 'Share this computer',
            button('people:add', '', 'Add Account…', house.full),
            'All users have their own files, apps, settings and password',
          )
        : row('Another account', '<span class="value">Ask someone who manages it</span>'),
      canChange
        ? switchRow(
            'Guest',
            house.guest,
            on('people:guest'),
            'Someone can use the computer without a password. Their files are kept in memory and are deleted when they sign out.',
          )
        : '',
    ) +
    (others.length || house.guest
      ? group(
          row(
            'Another person',
            button('people:switch', '', 'Switch User…'),
            'Your apps stay open behind your password. A second open desktop needs about 400 MB of memory, so on a computer with 2 GB it is recommended to sign out.',
          ),
        )
      : '') +
    (canChange && first ? heading('When the computer starts') + startRows(account, first) : '')
  );
}

function startRows(account, first) {
  const others = house.people.filter(({ disk, first: isFirst }) => disk && !isFirst);
  const name = esc(first.name);
  const detail = others.length
    ? 'Not possible: others open the disk with a password of their own, so the computer must ask who is using it.'
    : account.encrypted
      ? `The password of the disk is always requested, and then the desktop of ${name} opens.`
      : `The desktop of ${name} opens without a password. Anyone who turns on the computer can read those files.`;
  return group(
    account.encrypted
      ? value(
          'Open the disk',
          esc(
            joined([
              ...house.people.filter(({ disk }) => disk).map((person) => person.name),
              t('the recovery key'),
            ]),
          ),
        )
      : '',
    switchRow(
      `Sign in as ${name} automatically`,
      house.automatic,
      others.length ? 'disabled' : on('people:automatic'),
      detail,
    ),
  );
}

/* ---------- The picture ---------- */

function askFace() {
  const choice = (text) =>
    `<button ${on('people:sign', text)} aria-label="${text}" aria-pressed="${prefs.userFace === `sign:${text}`}">${text}</button>`;
  openLayer(
    `<div class="dialog face-dialog glass thick" role="dialog" aria-label="Your picture"><h2>Your picture</h2>${ownFace()}<div class="face-signs">${signs.map(choice).join('')}</div><div><button ${on('people:sign', '')}>Letters</button><button ${on('people:photo')}>Photo…</button><button class="primary" ${on('layer:close')}>Done</button></div></div>`,
    { dim: true },
  );
}

const afterFace = (work) =>
  work
    .catch(({ message }) => notify('settings', 'The picture was not changed', message))
    .then(() => windows.has('settings') && renderWindow('settings'));

async function choosePhoto() {
  closeLayer();
  const path = await chooseFile(
    'Pictures',
    'Choose a Picture',
    /\.(jpe?g|png|webp|gif|avif|bmp)$/i,
    'Choose',
  );
  if (path) await afterFace(usePhoto(path));
}

/* ---------- Dialogs ---------- */

const text = (id, label, more = '') =>
  `<input id="${id}" class="plain" type="text" placeholder="${label}" aria-label="${label}" autocomplete="off" autocapitalize="off" spellcheck="false" required ${more}>`;
const check = (id, label, isOn = false) =>
  `<label><input type="checkbox" id="${id}" ${isOn ? 'checked' : ''}> ${label}</label>`;
const OWN = 'Your own password';
const person = (user) => house?.people.find((one) => one.user === user);

function askAdd() {
  openForm('add-person', {
    title: 'Add an account',
    text: 'The person should type the password. They can change it later.',
    fields:
      text('person-name', 'Name', 'maxlength="64" dir="auto"') +
      text('person-user', 'Account name, such as lina', 'maxlength="31"') +
      secret('person-password', 'Their password') +
      secret('person-again', 'Repeat the password') +
      check('person-admin', 'May manage this computer: accounts, drivers, older versions') +
      (knownAccount()?.encrypted
        ? check('person-disk', 'Can start the computer: their password also opens the disk', true)
        : '') +
      secret('own-password', OWN),
    go: 'Add',
  });
}

async function submitAdd(form) {
  const field = (id) => $(`#${id}`, form);
  const [name, user] = [
    field('person-name').value.trim(),
    systemNameOf(field('person-user').value),
  ];
  const next = field('person-password').value;
  if (!/^[a-z]([a-z0-9-]{0,29}[a-z0-9])?$/.test(user))
    return refuse(
      form,
      'The account name must use small English letters and numbers, and begin with a letter.',
    );
  const problem = problemWithPassword(next, field('person-again').value);
  if (problem) return refuse(form, problem);
  let answer;
  const done = await send(form, 'Please wait…', async () => {
    answer = await call(
      'people.add',
      user,
      name,
      next,
      field('person-admin').checked,
      Boolean(field('person-disk')?.checked),
      field('own-password').value,
    );
  });
  if (done)
    notify(
      'settings',
      `${name} has an account`,
      answer?.problem ?? 'Choose Switch User to sign in.',
    );
  loadPeople();
}

function askEdit(user) {
  const { name, admin } = person(user) ?? {};
  if (!name) return;
  openLayer(
    `<div class="dialog people-dialog glass thick" role="dialog" aria-label="${esc(name)}"><h2 dir="auto">${esc(name)}</h2><p>${admin ? 'Manages this computer.' : 'A standard account changes only what belongs to it.'}</p><button ${on('people:rename', user)}>Change the Name…</button><button ${on('people:reset', user)}>Set a New Password…</button><button ${on('people:manage', user)}>${admin ? 'Make It a Standard Account…' : 'Allow Managing This Computer…'}</button><button class="danger" ${on('people:remove', user)}>Remove the Account…</button><button class="primary" ${on('layer:close')}>Cancel</button></div>`,
    { dim: true },
  );
}

const forms = {
  'rename-person': {
    open(user) {
      const isOwn = user === knownAccount()?.user;
      const name = isOwn ? knownAccount().name : person(user)?.name;
      openForm('rename-person', {
        title: 'Change the name',
        text: 'The home folder keeps the account name.',
        fields:
          text('person-name', 'Name', `maxlength="64" dir="auto" value="${esc(name ?? '')}"`) +
          (isOwn ? '' : secret('own-password', OWN)),
        go: 'Change',
        data: `data-user="${esc(user)}"`,
      });
    },
    send: (form, user, own) =>
      call('people.rename', user, $('#person-name', form).value.trim(), own),
  },
  'reset-person': {
    open: (user) =>
      openForm('reset-person', {
        title: `A new password for ${esc(person(user)?.name ?? user)}`,
        text: 'Use this if the person has forgotten it. Their files stay.',
        fields:
          secret('person-password', 'New password for this person') +
          secret('person-again', 'Repeat the new password') +
          secret('own-password', OWN),
        go: 'Set',
        data: `data-user="${esc(user)}"`,
      }),
    check: (form) =>
      problemWithPassword($('#person-password', form).value, $('#person-again', form).value),
    send: (form, user, own) => call('people.reset', user, $('#person-password', form).value, own),
  },
  'manage-person': {
    open(user) {
      const { name, admin } = person(user) ?? {};
      openForm('manage-person', {
        title: admin ? 'Make it a standard account?' : 'Allow managing this computer?',
        text: admin
          ? `${esc(name)} can then no longer change accounts, drivers and the clock.`
          : `${esc(name)} can then add and remove accounts, install drivers, and set limits for others.`,
        fields: secret('own-password', OWN),
        go: 'Change',
        data: `data-user="${esc(user)}"`,
      });
    },
    send: (form, user, own) => call('people.manage', user, !person(user)?.admin, own),
  },
  'remove-person': {
    open: (user) =>
      openForm('remove-person', {
        title: `Remove ${esc(person(user)?.name ?? user)}?`,
        text: 'Open apps of this account will be closed, and no one can sign in with it any longer.',
        fields:
          check('person-keep', 'Keep the files, in your folder “Deleted Accounts”', true) +
          secret('own-password', OWN),
        go: 'Remove',
        data: `data-user="${esc(user)}"`,
      }),
    send: (form, user, own) => call('people.remove', user, $('#person-keep', form).checked, own),
    done: ({ kept }) =>
      notify(
        'settings',
        'The account was removed',
        kept
          ? 'The files are in “Deleted Accounts” in your home folder.'
          : 'The files have been deleted.',
      ),
  },
  guest: {
    open: () =>
      openForm('guest', {
        title: house?.guest ? 'Do not allow guests any longer?' : 'Allow guests?',
        text: house?.guest
          ? 'If a guest is signed in, their apps will now be closed.'
          : 'A guest sees none of your files and cannot change the computer. If the disk is encrypted, someone with a password must start it.',
        fields: secret('own-password', OWN),
        go: house?.guest ? 'Turn Off' : 'Turn On',
      }),
    send: (form, user, own) => call('people.guest', !house?.guest, own),
  },
  automatic: {
    open: () =>
      openForm('automatic', {
        title: house?.automatic ? 'Ask who is using the computer?' : 'Sign in automatically?',
        text: 'It applies from the next start of the computer.',
        fields: secret('own-password', OWN),
        go: 'Change',
      }),
    send: (form, user, own) => call('people.automatic', !house?.automatic, own),
  },
};

async function submit(form) {
  const { check: look, send: ask, done } = forms[form.dataset.form];
  const problem = look?.(form);
  if (problem) return refuse(form, problem);
  let answer;
  const isDone = await send(form, 'Please wait…', async () => {
    answer = await ask(form, form.dataset.user, $('#own-password', form)?.value ?? '');
  });
  if (isDone) done?.(answer);
  loadAccount();
  loadPeople();
}

/* ---------- Leaving ---------- */

function askLeave() {
  const isGuest = knownAccount()?.guest;
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Sign out?"><h2>Sign out?</h2><p>${isGuest ? 'All apps will close, and all files of this session will be deleted.' : 'All apps will close. Save your work first.'}</p>${lossPart()}<div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('people:leave')}>Sign Out</button></div></div>`,
    { dim: true },
  );
}

export function initPeople() {
  if (!installed) return;
  registerActions({
    'people:add': askAdd,
    'people:edit': askEdit,
    'people:rename': (user) => forms['rename-person'].open(user),
    'people:reset': (user) => forms['reset-person'].open(user),
    'people:manage': (user) => forms['manage-person'].open(user),
    'people:remove': (user) => forms['remove-person'].open(user),
    'people:guest': () => forms.guest.open(),
    'people:automatic': () => forms.automatic.open(),
    // The locked screen shows everybody who can sign in.
    'people:switch': () => runAction('lock'),
    'people:face': askFace,
    'people:sign': (sign) => afterFace(useSign(sign)).then(askFace),
    'people:photo': choosePhoto,
    'people:ask-leave': askLeave,
    'people:leave': async () => {
      closeLayer();
      await saveAll();
      call('people.leave').catch(({ message }) =>
        notify('settings', 'You are still signed in', message),
      );
    },
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'add-person') submitAdd(target);
    else if (forms[target.dataset.form]) submit(target);
  });
  document.addEventListener('input', ({ target }) => {
    if (target.id !== 'person-name') return;
    const user = $('.password-dialog #person-user');
    if (!user || user.dataset.own) return;
    user.value = suggestUser(target.value);
  });
  document.addEventListener('change', ({ target }) => {
    if (target.id === 'person-user') target.dataset.own = 'yes';
  });
}
