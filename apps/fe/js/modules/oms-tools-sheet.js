const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

function focusableElements(root) {
  return [...root.querySelectorAll(FOCUSABLE_SELECTOR)]
    .filter(node => node.offsetParent !== null || node === document.activeElement);
}

export function initOmsToolsSheet() {
  const trigger = document.getElementById('omsToolsToggle');
  const sheet = document.getElementById('omsToolsSheet');
  const backdrop = document.getElementById('omsToolsBackdrop');
  const closeButton = document.getElementById('omsToolsClose');
  if (!trigger || !sheet || !backdrop) return;

  let returnFocusTo = null;

  function isOpen() {
    return !sheet.hidden;
  }

  function openSheet() {
    returnFocusTo = document.activeElement instanceof HTMLElement ? document.activeElement : trigger;
    sheet.hidden = false;
    backdrop.hidden = false;
    document.body.classList.add('oms-tools-sheet-open');
    trigger.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => {
      const first = focusableElements(sheet)[0] || sheet;
      first.focus({ preventScroll: true });
    });
  }

  function closeSheet() {
    sheet.hidden = true;
    backdrop.hidden = true;
    document.body.classList.remove('oms-tools-sheet-open');
    trigger.setAttribute('aria-expanded', 'false');
    if (returnFocusTo && document.contains(returnFocusTo)) {
      returnFocusTo.focus({ preventScroll: true });
    }
    returnFocusTo = null;
  }

  trigger.addEventListener('click', event => {
    event.preventDefault();
    if (isOpen()) closeSheet();
    else openSheet();
  });

  closeButton?.addEventListener('click', event => {
    event.preventDefault();
    closeSheet();
  });

  backdrop.addEventListener('click', closeSheet);

  document.addEventListener('keydown', event => {
    if (!isOpen()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeSheet();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = focusableElements(sheet);
    if (!focusable.length) {
      event.preventDefault();
      sheet.focus({ preventScroll: true });
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  });
}

export function initOmsMobileFilterPanel() {
  const toggle = document.getElementById('omsFilterToggle');
  const filterbar = document.getElementById('omsFilterbar');
  if (!toggle || !filterbar) return;

  function setOpen(open) {
    filterbar.classList.toggle('is-open', open);
    toggle.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  toggle.addEventListener('click', event => {
    event.preventDefault();
    setOpen(!filterbar.classList.contains('is-open'));
  });

  filterbar.addEventListener('change', () => {
    if (window.matchMedia('(max-width: 900px)').matches) setOpen(false);
  });

  filterbar.addEventListener('keydown', event => {
    if (event.key === 'Escape' && window.matchMedia('(max-width: 900px)').matches) {
      event.preventDefault();
      setOpen(false);
      toggle.focus({ preventScroll: true });
    }
  });
}
