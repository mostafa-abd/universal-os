/**
 * A web app is a window of Brave with a profile of its own. A link in it that wants a new tab would
 * open a second window of Brave with that profile, whatever browser the person has chosen. So it is
 * handed to the desktop. What stays in the web app: pages of the same address, a page that wants to
 * answer the app (a sign-in), and downloads. Windows with tabs are left alone.
 */
const isWebApp = () => matchMedia('(display-mode: standalone), (display-mode: minimal-ui)').matches;

/** The address behind a press, if it leaves the web app in a new tab. */
function leaving(event) {
  const link = event.composedPath().find((node) => node.tagName === 'A' && node.href);
  if (!link || !/^https?:$/.test(link.protocol) || link.host === location.host) return null;
  const wantsTab =
    event.button === 1 ||
    event.ctrlKey ||
    event.shiftKey ||
    !['', '_self', '_parent', '_top'].includes(link.target.toLowerCase());
  const staysTied = link.relList.contains('opener') || link.hasAttribute('download');
  return wantsTab && !staysTied ? link.href : null;
}

/** After the page itself, which may do something else with the press. */
async function pass(event) {
  if (event.defaultPrevented || event.button > 1 || !isWebApp()) return;
  // WhatsApp presses a hidden link by itself after a real press. Without one, nothing is passed on.
  if (!navigator.userActivation.isActive) return;
  const link = leaving(event);
  if (!link) return;
  event.preventDefault();
  const isOpen = await chrome.runtime.sendMessage({ link }).catch(() => false);
  // As before, when the desktop does not answer.
  if (!isOpen) window.open(link, '_blank', 'noopener');
}

addEventListener('click', pass);
addEventListener('auxclick', pass);
