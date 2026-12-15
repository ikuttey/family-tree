(() => {
  'use strict';

  const status = document.getElementById('networkStatus');
  const sidebar = document.querySelector('main>aside:first-child');
  const menu = document.getElementById('mobileMenu');

  function updateNetworkStatus() {
    if (!status) return;
    const online = navigator.onLine;
    status.textContent = online ? 'Online' : 'Offline';
    status.classList.toggle('offline', !online);
    status.setAttribute('aria-label', online ? 'Network online' : 'Network offline');
  }

  function closeMenu() {
    sidebar?.classList.remove('mobile-open');
    menu?.setAttribute('aria-expanded', 'false');
  }

  menu?.addEventListener('click', () => {
    const open = sidebar?.classList.toggle('mobile-open') || false;
    menu.setAttribute('aria-expanded', String(open));
  });
  sidebar?.querySelectorAll('button').forEach(button => button.addEventListener('click', closeMenu));
  document.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenu(); });
  window.addEventListener('online', updateNetworkStatus);
  window.addEventListener('offline', updateNetworkStatus);
  updateNetworkStatus();

  // Older versions of this project registered a service worker. Remove only
  // that known worker and its shell cache; this site is intentionally a normal
  // responsive website and does not register a replacement worker.
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.getRegistrations().then(registrations => Promise.all(
      registrations
        .filter(registration => {
          const scriptUrl = registration.active?.scriptURL || registration.waiting?.scriptURL || registration.installing?.scriptURL || '';
          return scriptUrl === new URL('./service-worker.js', location.href).href;
        })
        .map(registration => registration.unregister())
    )).then(() => {
      if (!('caches' in window)) return;
      return caches.keys().then(keys => Promise.all(
        keys.filter(key => key === 'family-tree-shell-v1').map(key => caches.delete(key))
      ));
    }).catch(error => console.warn('Legacy offline shell cleanup could not complete.', error));
  }
})();
