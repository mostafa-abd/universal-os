/** A picture that shows what a display does well and badly. Original artwork for Universal OS. */
const steps = (count, draw) => Array.from({ length: count }, (_, i) => draw(i)).join('');
const gray = (percent) => `hsl(0 0% ${percent}%)`;

/** Patches that differ only a little from what is around them. */
const patches = (y, base, color, text) =>
  `<rect y="${y}" width="320" height="34" fill="${gray(base)}"/>` +
  steps(
    8,
    (i) =>
      `<rect x="${12 + i * 38}" y="${y + 8}" width="28" height="18" rx="4" fill="${gray(color(i))}"/>`,
  ) +
  `<title>${text}</title>`;

const ramp = (id, from, to) =>
  `<linearGradient id="${id}"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`;

const scene =
  '<svg x="340" y="14" width="286" height="160" viewBox="0 0 286 160"><defs>' +
  '<linearGradient id="tp-sky" x2="0" y2="1"><stop stop-color="#1d4f9e"/><stop offset=".6" stop-color="#86b6e8"/><stop offset="1" stop-color="#fbe3c0"/></linearGradient>' +
  '<radialGradient id="tp-sun"><stop stop-color="#fffdf5"/><stop offset=".3" stop-color="#fff3cf"/><stop offset="1" stop-color="#ffe9b000"/></radialGradient>' +
  '<clipPath id="tp-clip"><rect width="286" height="160" rx="12"/></clipPath></defs><g clip-path="url(#tp-clip)">' +
  '<rect width="286" height="160" fill="url(#tp-sky)"/><circle cx="206" cy="58" r="46" fill="url(#tp-sun)"/>' +
  '<path d="M40 46c6-12 24-12 29-2 12-4 20 5 17 13H34c-6-1-4-11 6-11Z" fill="#fff"/><path d="M40 52c10-4 30-3 44 5H34c-4-1-1-4 6-5Z" fill="#eef2f8"/>' +
  '<path d="M0 104c40-22 78-24 120-8s98 6 166-18v82H0Z" fill="#4c7f56"/><path d="M0 126c60-20 120-16 180-2s80 4 106-6v42H0Z" fill="#2c5638"/>' +
  '<path d="M0 146c70-14 170-6 286-10v24H0Z" fill="#101b13"/><path d="M30 146l9-30 9 30zM52 148l7-22 7 22z" fill="#0b130d"/><path d="M34 146l5-20 5 20zM55 148l4-15 4 15z" fill="#16241a"/>' +
  '<circle cx="118" cy="118" r="8" fill="#e8b08c"/><path d="M106 146c0-14 5-20 12-20s12 6 12 20z" fill="#c23b3b"/><circle cx="142" cy="122" r="7" fill="#8a5a3c"/><path d="M132 146c0-12 4-17 10-17s10 5 10 17z" fill="#2f62b8"/></g></svg>';

/** Only the landscape, for a small preview. Its names of colors are the same in each copy. */
export const testScene = () =>
  scene.replace('x="340" y="14" width="286" height="160"', 'aria-hidden="true"');

const colors = [
  ['#000', '#f00'],
  ['#000', '#0f0'],
  ['#000', '#00f'],
  ['#fff', '#f00'],
  ['#fff', '#0a0'],
  ['#fff', '#00f'],
];

export const testPicture = () =>
  '<svg class="test-picture" viewBox="0 0 640 360" role="img" aria-label="Test picture"><defs>' +
  steps(6, (i) => ramp(`tp-${i}`, ...colors[i])) +
  '</defs><rect width="640" height="360" fill="#808080"/>' +
  `<g transform="translate(10 14)">${patches(0, 0, (i) => 1.5 + i * 1.5, 'Dark')}${patches(40, 100, (i) => 99 - i * 1.5, 'Bright')}` +
  steps(
    16,
    (i) => `<rect x="${i * 20}" y="80" width="20" height="34" fill="${gray((i / 15) * 100)}"/>`,
  ) +
  steps(6, (i) => `<rect y="${120 + i * 7}" width="320" height="6" fill="url(#tp-${i})"/>`) +
  `</g>${scene}` +
  '<g transform="translate(10 190)"><rect width="306" height="156" rx="10" fill="#fff"/><g fill="#1d1d1f">' +
  [9, 11, 13, 16, 20]
    .map(
      (size, i) =>
        `<text x="12" y="${[20, 38, 59, 84, 114][i]}" font-size="${size}">Sharp letters read well. أبجد</text>`,
    )
    .join('') +
  '</g><text x="12" y="142" font-size="13" fill="#767676">Gray text on white</text></g>' +
  '<g transform="translate(326 190)"><rect width="304" height="70" rx="10" fill="#111"/><text x="12" y="26" font-size="13" fill="#fff">White text on black</text><text x="12" y="50" font-size="13" fill="#6b6b6b">Gray text on black</text></g>' +
  `<g transform="translate(326 270)" shape-rendering="crispEdges">${steps(38, (i) => `<path d="M${i * 4} 0v76" stroke="${i % 2 ? '#000' : '#fff'}" stroke-width="4"/>`)}${steps(19, (i) => `<path d="M160 ${i * 4 + 2}h144" stroke="${i % 2 ? '#000' : '#fff'}" stroke-width="4"/>`)}</g></svg>`;
