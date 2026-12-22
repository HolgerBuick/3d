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
    ? 'Auf dem iPhone: diese Seite in Safari öffnen, auf das Teilen-Symbol tippen, dann „Zum Home-Bildschirm“.'
    : 'Öffne das Browser-Menü (⋮) und tippe auf „App installieren“ oder „Zum Startbildschirm hinzufügen“.';
};

$('shareApp').onclick = async () => {
  const url = new URL('./', location.href).href;
  if (navigator.share) {
    try {
      await navigator.share({ title: 'Foto zu 3D', text: 'Mach aus Fotos ein 3D-Modell, direkt auf dem Handy:', url });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    $('appHint').textContent = 'Link kopiert. Füge ihn in eine Nachricht ein.';
  } catch {
    $('appHint').textContent = `Schicke diesen Link: ${url}`;
  }
};
