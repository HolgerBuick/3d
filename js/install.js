// Installing the app on the home screen, and passing it on to others.
const $ = (id) => document.getElementById(id);

navigator.serviceWorker?.register('sw.js').catch((error) => console.warn('Offline use is unavailable:', error));

let prompt = null;
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
$('install').hidden = installed;

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  prompt = event;
});
window.addEventListener('appinstalled', () => ($('install').hidden = true));

$('install').onclick = async () => {
  if (prompt) {
    const event = prompt;
    prompt = null; // each prompt can be used once
    await event.prompt();
    return;
  }
  // iPhones, and browsers without an install prompt.
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  $('appHint').textContent = apple
    ? 'On iPhone: open this page in Safari, tap the Share symbol, then “Add to Home Screen”.'
    : 'Open the browser menu (⋮) and tap “Install app” or “Add to Home screen”.';
};

$('shareApp').onclick = async () => {
  const url = new URL('./', location.href).href;
  if (navigator.share) {
    try {
      await navigator.share({ title: 'Photo to 3D', text: 'Turn photos into a 3D model on your phone:', url });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    $('appHint').textContent = 'Link copied. Paste it into a message.';
  } catch {
    $('appHint').textContent = `Send this link: ${url}`;
  }
};
