(() => { const set = () => { const el = document.documentElement; if (!el) return false; el.style.setProperty('--wait-show-delay', '100000ms'); return true }
  if (!set()) { const mo = new MutationObserver(() => { if (set()) mo.disconnect() }); mo.observe(document, { childList: true, subtree: true }) } })();
