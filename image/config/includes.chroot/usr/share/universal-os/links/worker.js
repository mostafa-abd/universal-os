/** Passes a link on to the bridge, which Brave starts for it. See system/src/handover.rs. */
chrome.runtime.onMessage.addListener(({ link }, sender, answer) => {
  chrome.runtime
    .sendNativeMessage('org.universal_os.links', { link })
    .then((said) => answer(said?.opened === true))
    .catch(() => answer(false));
  return true;
});
