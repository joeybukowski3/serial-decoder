(() => {
  const hasLookupTool = document.getElementById('decodeBtn') || document.getElementById('smart-lookup-input');
  if (hasLookupTool && !document.querySelector('script[src$="lookup-completion-analytics.js"]')) {
    const analyticsScript = document.createElement('script');
    analyticsScript.src = '/lookup-completion-analytics.js';
    analyticsScript.defer = true;
    analyticsScript.id = 'lookup-completion-analytics-script';
    document.head.appendChild(analyticsScript);
  }

  const toggle = document.getElementById('hamburgerBtn');
  const menu = document.querySelector('nav > ul');
  if (!toggle || !menu) return;

  const syncExpandedState = () => {
    toggle.setAttribute('aria-expanded', String(menu.classList.contains('open')));
  };

  new MutationObserver(syncExpandedState).observe(menu, { attributes: true, attributeFilter: ['class'] });
  syncExpandedState();

  if (!document.querySelector('script[src$="shared.js"]')) {
    // shared.js and smart-lookup-bundle.js (which bundles shared.js) already handle the menu button;
    // other pages had no handler for it.
    const hasMenuHandler = document.querySelector('script[src$="smart-lookup-bundle.js"]');
    const setMenu = (open) => {
      menu.classList.toggle('open', open);
      toggle.classList.toggle('active', open);
      document.body.classList.toggle('nav-menu-open', open);
      toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    };
    if (!hasMenuHandler) {
      toggle.addEventListener('click', () => setMenu(!menu.classList.contains('open')));
      menu.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => setMenu(false)));
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && menu.classList.contains('open')) setMenu(false);
      });
    }

    const closeResources = () => {
      document.querySelectorAll('.nav-dropdown-toggle').forEach((button) => button.setAttribute('aria-expanded', 'false'));
      document.querySelectorAll('.nav-dropdown-panel').forEach((panel) => panel.classList.remove('open'));
    };

    document.querySelectorAll('.nav-dropdown-toggle').forEach((button) => {
      const panel = button.nextElementSibling;
      if (!panel?.classList.contains('nav-dropdown-panel')) return;
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const wasOpen = panel.classList.contains('open');
        closeResources();
        if (!wasOpen) {
          panel.classList.add('open');
          button.setAttribute('aria-expanded', 'true');
        }
      });
    });

    document.addEventListener('click', (event) => {
      if (!event.target.closest('.nav-dropdown-item')) closeResources();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeResources();
    });
  }
})();
