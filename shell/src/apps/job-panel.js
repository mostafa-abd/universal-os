/**
 * Long work, such as copies and archives: a small panel shows how far it is, lets it rest and ends
 * it. Quick work never shows one. The panel lies above the windows and keeps nobody from working.
 */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { patch } from '../core/patch.js';
import { timeLeft } from '../data/archives.js';

const PATIENCE = 700;

const jobs = new Map();
/** The bridge outlives a page that is loaded again, so the numbers do not begin at one. */
const firstId = Date.now();
let nextId = firstId;
/** Whether a page from before has begun this work. */
export const isFromBefore = (id) => id < firstId;

const barOf = (percent) =>
  percent
    ? `<div class="job-bar" role="progressbar" aria-valuenow="${Math.round(percent)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${percent.toFixed(1)}%"></i></div>`
    : '<div class="job-bar busy" role="progressbar"><i></i></div>';

function rowOf(job) {
  const { id, title, percent, start, stopping, line, note } = job;
  const now = stopping
    ? 'Stopping…'
    : (line ?? timeLeft(percent, (performance.now() - start) / 1000)) || 'Working…';
  const rest = job.pause
    ? `<button ${on('jobs:pause', id)} ${stopping ? 'disabled' : ''}>${job.rests ? 'Continue' : 'Pause'}</button>`
    : '';
  return `<div class="file-job glass thick" data-key="${id}"><b dir="auto" data-ours>${esc(title)}</b>${note ? `<small class="job-note" dir="auto" data-ours>${esc(note)}</small>` : ''}${barOf(percent)}<div><small>${esc(now)}</small>${rest}<button ${on('jobs:stop', id)} ${stopping ? 'disabled' : ''}>Cancel</button></div></div>`;
}

export function drawJobs() {
  const shown = [...jobs.values()].filter((job) => job.shown && !job.asks);
  let panel = $('#file-jobs');
  if (!shown.length) return panel?.remove();
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'file-jobs';
    panel.setAttribute('role', 'status');
    document.body.append(panel);
  }
  patch(panel, shown.map(rowOf).join(''));
}

/**
 * Adds work to the panel. `stop(id)` ends it, and `pause(id, rests)` lets it rest if it can. The
 * caller changes `percent`, `line` and `note`, and says when it is over with `endJob`.
 */
export function startJob({ title, stop, pause = null, id = nextId++ }) {
  const job = { id, title, stop, pause, percent: 0, start: performance.now(), shown: false };
  jobs.set(id, job);
  job.timer = setTimeout(() => ((job.shown = true), drawJobs()), PATIENCE);
  return job;
}

export const findJob = (id) => jobs.get(id);

export function endJob(job) {
  clearTimeout(job.timer);
  jobs.delete(job.id);
  drawJobs();
}

/** News from the bridge about a job. */
export function tellJob(id, news) {
  const job = jobs.get(id);
  if (!job) return;
  Object.assign(job, typeof news === 'function' ? news(job) : news);
  if (job.shown) drawJobs();
}

export const initJobs = () =>
  registerActions({
    'jobs:stop': (id) => {
      const job = jobs.get(Number(id));
      if (!job) return;
      job.stopping = true;
      drawJobs();
      job.stop(job.id);
    },
    'jobs:pause': (id) => {
      const job = jobs.get(Number(id));
      if (!job?.pause) return;
      job.rests = !job.rests;
      job.line = job.rests ? 'Paused' : 'Working…';
      drawJobs();
      job.pause(job.id, job.rests);
    },
  });
