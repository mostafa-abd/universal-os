/**
 * The camera and the microphone, for Camera and Voice Recorder. The page may use them only while
 * one of the two needs them. What is recorded goes to the computer bit by bit, see takes.rs.
 * Without a computer behind the page, everything stays in the memory of the page.
 */
import { call, system } from '../core/system.js';
import { fileUrl, findHome } from './home-files.js';
import { placeOfKind } from './places.js';

/** After the page was loaded again, the computer knows that nobody goes on with its recordings. */
const PAGE = crypto.randomUUID();

/** App → what it uses: { camera, microphone }. */
const users = new Map();

/** While one app lets go, the other one must not lose anything, so both are counted together. */
function allow() {
  if (!system) return Promise.resolve();
  const all = [...users.values()];
  const [camera, microphone] = [
    all.some((user) => user.camera),
    all.some((user) => user.microphone),
  ];
  return camera || microphone ? call('takes.allow', camera, microphone) : call('takes.close');
}

/** Why there is no picture or no sound, in words for the user. */
export function whyNot(name, camera) {
  const what = camera ? 'camera' : 'microphone';
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return {
      missing: true,
      title: `No ${what} found`,
      text: `Connect a ${what}. It is used as soon as it is connected.`,
    };
  if (name === 'NotReadableError' || name === 'AbortError')
    return {
      title: `The ${what} does not respond`,
      text: `Another app may be using it. Close that app, then try again.`,
    };
  return {
    title: `The ${what} cannot be used`,
    text: system ? 'Try again in a moment.' : `Allow this page to use the ${what}.`,
  };
}

const wait = (time) => new Promise((done) => setTimeout(done, time));

/**
 * Turns the camera or the microphone on. An error has `why`, see `whyNot`. A `plain` sound is not
 * made louder or cleaner by the browser.
 */
export async function openStream(
  app,
  { camera = false, microphone = false, device = '', plain = false },
) {
  users.set(app, { camera, microphone });
  const wish = {
    video: camera && {
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      ...(device && { deviceId: { ideal: device } }),
    },
    audio: microphone && {
      echoCancellation: false,
      ...(plain && { autoGainControl: false, noiseSuppression: false }),
    },
  };
  const ask = () => navigator.mediaDevices.getUserMedia(wish);
  try {
    await allow();
    // Brave can still be busy with the permission when the first question comes.
    return await ask().catch(async (error) => {
      if (!system || error.name !== 'NotAllowedError') throw error;
      await wait(300);
      return ask();
    });
  } catch (error) {
    users.delete(app);
    allow().catch(() => {});
    throw Object.assign(error, { why: whyNot(error.name, camera) });
  }
}

/** Turns it off again, and the little light of the camera with it. */
export function closeStream(app, stream) {
  stream?.getTracks().forEach((track) => track.stop());
  users.delete(app);
  return allow().catch(() => {});
}

/* ---------- Recording ---------- */

/** H.264 comes first, because then the film needs no work to become an MP4. */
const forms = {
  films: ['video/webm;codecs=h264,opus', 'video/webm;codecs=vp9,opus', 'video/webm'],
  voice: ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'],
};

/** A blob as text, which is how the page and the computer pass pictures and sound on. */
export const asText = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    // The type in front can have a comma of its own, such as "codecs=h264,opus".
    reader.onload = () => resolve(reader.result.split(';base64,').at(1) ?? '');
    reader.onerror = () => reject(new Error('This could not be read'));
    reader.readAsDataURL(blob);
  });

/**
 * Starts to record. `stopped` is done when it stops by itself: the camera was unplugged, or the
 * disk is full. Then `end` still saves what is there.
 */
export async function record(kind, stream) {
  const type = forms[kind].find((form) => MediaRecorder.isTypeSupported(form));
  const recorder = new MediaRecorder(stream, {
    ...(type && { mimeType: type }),
    ...(kind === 'films' && { videoBitsPerSecond: 8_000_000 }),
    audioBitsPerSecond: 128_000,
  });
  const form = recorder.mimeType.includes('mp4') ? 'mp4' : 'webm';
  const id = system ? await call('takes.start', kind, form, PAGE) : null;
  const parts = [];
  let sent = Promise.resolve();
  let problem = null;
  const stopped = new Promise((done) => (recorder.onstop = done));
  const stop = () => recorder.state !== 'inactive' && recorder.stop();
  recorder.ondataavailable = ({ data }) => {
    if (!data.size) return;
    if (!system) return parts.push(data);
    // One after the other, or the parts would be written in the wrong order.
    sent = sent.then(async () => {
      if (problem) return;
      await call('takes.part', id, await asText(data)).catch((error) => {
        problem = error;
        stop();
      });
    });
  };
  recorder.start(1000);
  // The time of day can be set anew meanwhile, and this one only goes on.
  let since = performance.now();
  let before = 0;
  const seconds = () =>
    before + (recorder.state === 'recording' ? (performance.now() - since) / 1000 : 0);
  return {
    stopped,
    seconds,
    isPaused: () => recorder.state === 'paused',
    pause() {
      before = seconds();
      recorder.pause();
    },
    resume() {
      since = performance.now();
      recorder.resume();
    },
    /** Returns where it is now. `problem` says why it ended early. */
    async end() {
      const length = seconds();
      stop();
      await stopped;
      await sent;
      const path = system
        ? await call('takes.end', id)
        : keepHere(kind, new Blob(parts, { type: recorder.mimeType }), length);
      return { path, problem };
    },
  };
}

export async function savePhoto(blob) {
  return system ? call('takes.picture', await asText(blob)) : keepHere('photos', blob);
}

/* ---------- What was taken ---------- */

/** Kind → what was taken without a computer behind the page. */
const here = { photos: [], films: [], voice: [] };
const names = { photos: ['Photo', 'jpg'], films: ['Film', 'mp4'], voice: ['Recording', 'm4a'] };

function keepHere(kind, blob, seconds) {
  const [name, end] = names[kind];
  const path = `${placeOfKind(kind)}/${name} ${here[kind].length + 1}.${end}`;
  here[kind].unshift({
    ...{ path, name: path.slice(path.lastIndexOf('/') + 1), bytes: blob.size, seconds },
    ...{ modified: Date.now(), created: Date.now(), url: URL.createObjectURL(blob), blob },
  });
  return path;
}

const everything = () => Object.values(here).flat();
export const sampleAt = (path) => everything().find((take) => take.path === path);
export const urlOf = (path) => sampleAt(path)?.url ?? fileUrl(path);

const endings = {
  photos: /\.(jpe?g|png|webp)$/i,
  films: /\.(mp4|webm|mov|mkv)$/i,
  voice: /\.(m4a|webm|ogg|opus|mp3|wav|flac)$/i,
};

const notThere = ({ message }) => {
  if (message === 'This item no longer exists') return [];
  throw new Error(message);
};

/** What is in the folder of a kind, the newest first. A folder that is not there yet is empty. */
export async function takesOf(kind) {
  if (!system) return here[kind];
  const [list] = await Promise.all([
    call('files.list', placeOfKind(kind)).catch(notThere),
    findHome(),
  ]);
  const place = placeOfKind(kind);
  return list
    .filter(({ name }) => endings[kind].test(name))
    .map((item) => ({ ...item, path: item.path ?? `${place}/${item.name}` }))
    .sort((a, b) => b.created - a.created || b.modified - a.modified);
}

/** What a power cut left over. It is finished now, and the list says where it is. */
export const rescue = async () => (system ? call('takes.rescue', PAGE).catch(() => []) : []);

/** Seconds as 0:07, 12:30 or 1:02:03. */
export function clockOf(seconds) {
  const all = Math.max(0, Math.floor(seconds || 0));
  const two = (number) => String(number).padStart(2, '0');
  const [hours, minutes] = [Math.floor(all / 3600), Math.floor(all / 60) % 60];
  return hours ? `${hours}:${two(minutes)}:${two(all % 60)}` : `${minutes}:${two(all % 60)}`;
}
