(function bootstrapShvShell() {
  const body = document.body;
  const mount = document.querySelector('[data-shell-sidebar]');
  const treeStatePrefix = 'shv-shell-tree-open:';

  if (!body || !mount) return;

  const pageId = body.dataset.shellPage || '';
  const shellUrl = '/layout/sidebar.html?v=workspace-shell-20260709-site-content';
  const shellSectionsByLane = {
    product: new Set(['operations', 'product', 'customer']),
    growth: new Set(['operations', 'growth', 'customer']),
    customer: new Set(['operations', 'customer']),
    system: new Set(['operations', 'system']),
    workspace: new Set(['operations', 'growth', 'product', 'customer', 'system'])
  };
  const laneByPage = {
    ads: 'growth',
    'admin-purchase': 'product',
    'oms-dashboard': 'workspace',
    'profit-dashboard': 'workspace',
    promotions: 'growth',
    'site-content': 'growth',
    'dashboard-video': 'growth',
    'cctv-packing': 'growth',
    'cctv-ghi-hinh': 'growth',
    'video-packing': 'growth',
    'scan-qr': 'growth',
    'admin-products': 'product',
    'chat-cskh': 'customer',
    'chat-ai-playground': 'customer',
    'customer-database': 'customer',
    sku: 'product',
    'product-knowledge': 'product',
    'admin-storage': 'system',
    'admin-users': 'system',
    settings: 'system'
  };

  function getShellLane() {
    if (body.dataset.shellLane) return body.dataset.shellLane;
    if (body.classList.contains('shv-product-workspace-page')) return 'product';
    if (
      body.classList.contains('shv-ads-workspace-page') ||
      body.classList.contains('shv-promotions-workspace-page')
    ) {
      return 'growth';
    }
    if (body.classList.contains('shv-system-workspace-page')) return 'system';
    return laneByPage[pageId] || 'workspace';
  }

  function filterShellSections(root, lane) {
    const allowedSections = shellSectionsByLane[lane] || shellSectionsByLane.workspace;

    root.querySelectorAll('.shv-shell-nav-group').forEach((group) => {
      const section = group.dataset.shellSection;
      if (!section || !allowedSections.has(section)) {
        group.remove();
      }
    });

    const forbiddenSectionsByLane = {
      product: ['growth', 'system'],
      growth: ['product', 'system'],
      customer: ['growth', 'product', 'system'],
      system: ['growth', 'product', 'customer']
    };

    const leakedSection = (forbiddenSectionsByLane[lane] || [])
      .find((section) => root.querySelector(`.shv-shell-nav-group[data-shell-section="${section}"]`));

    if (leakedSection) {
      throw new Error(`Sidebar lane filter failed: ${lane} still shows ${leakedSection}`);
    }
  }

  function setOpen(open) {
    const isOpen = Boolean(open);
    body.classList.toggle('shv-shell-open', isOpen);
    document.querySelectorAll('[data-shell-toggle]').forEach((button) => {
      button.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
  }

  function treeStateKey(treeName) {
    return `${treeStatePrefix}${treeName}`;
  }

  function readTreeState(treeName) {
    try {
      return window.sessionStorage.getItem(treeStateKey(treeName)) === '1';
    } catch {
      return false;
    }
  }

  function writeTreeState(treeName, open) {
    try {
      window.sessionStorage.setItem(treeStateKey(treeName), open ? '1' : '0');
    } catch {}
  }

  function setTreeOpen(tree, open) {
    const toggle = tree.querySelector(':scope > [data-shell-tree-toggle]') || tree.querySelector('[data-shell-tree-toggle]');
    const subnav = tree.querySelector(':scope > .shv-shell-subnav') || tree.querySelector('.shv-shell-subnav');
    tree.classList.toggle('is-tree-open', Boolean(open));
    if (toggle) {
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    if (subnav) {
      subnav.hidden = !open;
    }
  }

  function bindShellControls() {
    document.querySelectorAll('[data-shell-toggle]').forEach((button) => {
      button.addEventListener('click', function handleToggle() {
        setOpen(!body.classList.contains('shv-shell-open'));
      });
    });

    const overlay = document.querySelector('[data-shell-overlay]');
    if (overlay) {
      overlay.addEventListener('click', function handleOverlayClose() {
        setOpen(false);
      });
    }

    function normalizedHash(value) {
      const hash = String(value || '').trim();
      if (!hash) return '';
      return hash.startsWith('#') ? hash : `#${hash}`;
    }

    const shellLinks = Array.from(document.querySelectorAll('.shv-shell-link'));

    function hashMatches(link, currentHash) {
      const desiredHash = normalizedHash(link.dataset.shellHash || link.hash || '');
      if (!desiredHash) return false;
      return desiredHash === currentHash
        || (link.dataset.shellHashPrefix === 'true' && currentHash.startsWith(`${desiredHash}/`));
    }

    function queryMatches(link, currentQuery) {
      const desiredQuery = String(link.dataset.shellQuery || '').trim();
      if (!desiredQuery) return false;
      const desiredParams = new URLSearchParams(desiredQuery);
      return Array.from(desiredParams.entries()).every(([key, value]) => currentQuery.get(key) === value);
    }

    function refreshActiveLinks() {
      const currentHash = normalizedHash(location.hash);
      const currentQuery = new URLSearchParams(location.search);
      const currentPageLinks = shellLinks.filter((link) => link.dataset.shellPage === pageId);
      const hasSpecificMatch = currentPageLinks.some((link) => hashMatches(link, currentHash) || queryMatches(link, currentQuery));

      shellLinks.forEach((link) => {
        const matchesPage = link.dataset.shellPage === pageId;
        const matchesPath = pageId === '' && link.pathname === location.pathname;
        const desiredHash = normalizedHash(link.dataset.shellHash || link.hash || '');
        const hasHashRule = Boolean(desiredHash);
        const hasQueryRule = Boolean(String(link.dataset.shellQuery || '').trim());
        const isActive = matchesPage
          ? ((hasHashRule || hasQueryRule)
            ? ((!hasHashRule || hashMatches(link, currentHash)) && (!hasQueryRule || queryMatches(link, currentQuery)))
            : !hasSpecificMatch)
          : matchesPath;

        link.classList.toggle('is-active', isActive);
        if (isActive) {
          link.setAttribute('aria-current', 'page');
        } else {
          link.removeAttribute('aria-current');
        }
      });
    }

    function refreshTreeActiveState() {
      document.querySelectorAll('.shv-shell-tree').forEach((tree) => {
        const treeName = tree.dataset.shellTree || '';
        const hasActiveNode = Boolean(tree.querySelector('.shv-shell-link.is-active'));
        const shouldOpen = hasActiveNode || readTreeState(treeName);
        tree.classList.toggle('is-active-tree', hasActiveNode);
        setTreeOpen(tree, shouldOpen);
      });
    }

    refreshActiveLinks();

    shellLinks.forEach((link) => {
      if (link.tagName === 'A' && link.hasAttribute('href')) {
        link.addEventListener('click', function closeOnNavigate() {
          setOpen(false);
        });
      }
    });

    document.querySelectorAll('.shv-shell-tree').forEach((tree) => {
      const treeName = tree.dataset.shellTree || '';
      const toggle = tree.querySelector(':scope > [data-shell-tree-toggle]') || tree.querySelector('[data-shell-tree-toggle]');
      const hasActiveNode = Boolean(tree.querySelector('.shv-shell-link.is-active'));
      const shouldOpen = hasActiveNode || readTreeState(treeName);
      tree.classList.toggle('is-active-tree', hasActiveNode);
      setTreeOpen(tree, shouldOpen);
      toggle?.addEventListener('click', function toggleTree() {
        const nextOpen = !tree.classList.contains('is-tree-open');
        setTreeOpen(tree, nextOpen);
        if (treeName) writeTreeState(treeName, nextOpen);
      });
    });

    window.addEventListener('hashchange', function refreshShellHashState() {
      refreshActiveLinks();
      refreshTreeActiveState();
    });

    document.addEventListener('keydown', function handleEscape(event) {
      if (event.key === 'Escape') setOpen(false);
    });
  }

  fetch(shellUrl, { credentials: 'same-origin' })
    .then(function ensureOk(response) {
      if (!response.ok) {
        throw new Error('Khong tai duoc sidebar chung');
      }
      return response.text();
    })
    .then(function renderShellSidebar(html) {
      const template = document.createElement('template');
      const lane = getShellLane();
      template.innerHTML = html;
      filterShellSections(template.content, lane);
      mount.dataset.shellLane = lane;
      mount.innerHTML = '';
      mount.appendChild(template.content.cloneNode(true));
      bindShellControls();
    })
    .catch(function reportShellError(error) {
      console.warn('[shv-shell-loader]', error);
    });
})();
