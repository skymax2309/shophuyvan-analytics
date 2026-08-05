(() => {
  const management = window.ShopManagement = window.ShopManagement || {};
  const { api, format, notify } = management;
  const MAX_IMAGES = 9;
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
  let state = null;

  function esc(value) { return format.escapeHtml(format.text(value, '')); }
  function root() {
    let element = document.getElementById('sm-product-content-editor');
    if (!element) {
      element = document.createElement('div');
      element.id = 'sm-product-content-editor';
      document.body.append(element);
    }
    return element;
  }
  function normalizeImages(images = []) {
    return (Array.isArray(images) ? images : [])
      .map((url) => ({ kind: 'url', url: String(url || '') }))
      .filter((image) => image.url);
  }
  function cloneDraft(content = {}) {
    return {
      title: String(content.title || ''),
      description: String(content.description || ''),
      images: normalizeImages(content.images)
    };
  }
  function serialise(draft) {
    return JSON.stringify({
      title: String(draft?.title || ''),
      description: String(draft?.description || ''),
      images: (draft?.images || []).map((image) => image.kind === 'file'
        ? `file:${image.file?.name || ''}:${image.file?.size || 0}`
        : `url:${image.url || ''}`)
    });
  }
  function isDirty() { return Boolean(state) && serialise(state.draft) !== serialise(state.original); }
  function revokeImage(image) {
    if (image?.kind === 'file' && image.preview) URL.revokeObjectURL(image.preview);
  }
  function revokeDraftImages(images = []) { images.forEach(revokeImage); }
  function closeImmediately() {
    if (!state) return;
    revokeDraftImages(state.draft?.images || []);
    state = null;
    root().replaceChildren();
  }
  function statusText() {
    if (state.saving) return '<span class="pce-status pce-status--saving">\u0110ang l\u01b0u nh\u00e1p\u2026</span>';
    if (state.savedAt) return `<span class="pce-status pce-status--saved">\u0110\u00e3 l\u01b0u nh\u00e1p l\u00fac ${esc(state.savedAt)}</span>`;
    return isDirty()
      ? '<span class="pce-status pce-status--dirty">\u25cf C\u00f3 thay \u0111\u1ed5i ch\u01b0a l\u01b0u</span>'
      : '<span class="pce-status">Ch\u01b0a c\u00f3 thay \u0111\u1ed5i</span>';
  }
  function imageTile(image, index) {
    const src = image.kind === 'file' ? image.preview : image.url;
    const selected = state.selectedImage === index ? ' is-selected' : '';
    const fresh = image.kind === 'file' ? '<span class="pce-thumb__new">M\u1edbi</span>' : '';
    return `<div class="pce-thumb${selected}" data-sm-content-action="select-image" data-index="${index}">
      <img src="${esc(src)}" alt="\u1ea2nh s\u1ea3n ph\u1ea9m ${index + 1}" data-sm-content-image>
      <button type="button" class="pce-thumb__replace" data-sm-content-action="replace-image" data-index="${index}" aria-label="Thay \u1ea3nh ${index + 1}" ${state.saving ? 'disabled' : ''}>\u270e</button>
      <button type="button" class="pce-thumb__remove" data-sm-content-action="remove-image" data-index="${index}" aria-label="X\u00f3a \u1ea3nh ${index + 1}" ${state.saving ? 'disabled' : ''}>\u00d7</button>${fresh}
    </div>`;
  }
  function imageSection() {
    const images = state.draft.images || [];
    const add = images.length < MAX_IMAGES
      ? `<button type="button" class="pce-thumb pce-thumb--add" data-sm-content-action="add-images" ${state.saving ? 'disabled' : ''}><b>+</b><span>Th\u00eam \u1ea3nh</span></button>`
      : '';
    const selected = Number.isInteger(state.selectedImage) ? images[state.selectedImage] : null;
    const controls = selected
      ? `<div class="pce-image-actions"><button type="button" class="pce-text-action" data-sm-content-action="move-image-left" ${state.selectedImage === 0 || state.saving ? 'disabled' : ''}>\u2190 \u0110\u01b0a sang tr\u00e1i</button><button type="button" class="pce-text-action" data-sm-content-action="move-image-right" ${state.selectedImage === images.length - 1 || state.saving ? 'disabled' : ''}>\u0110\u01b0a sang ph\u1ea3i \u2192</button></div>`
      : '';
    return `<section class="pce-section pce-section--images">
      <div class="pce-section__head"><strong>\u1ea2nh s\u1ea3n ph\u1ea9m</strong><span>${images.length}/${MAX_IMAGES}</span></div>
      <div class="pce-thumbstrip">${images.map(imageTile).join('') || '<div class="pce-empty-images">Ch\u01b0a c\u00f3 \u1ea3nh s\u1ea3n ph\u1ea9m.</div>'}${add}</div>
      <p class="pce-hint">JPEG, PNG ho\u1eb7c WEBP \u00b7 t\u1ed1i \u0111a 5 MB m\u1ed7i \u1ea3nh.</p>${controls}
      <input class="pce-file-input" type="file" accept="image/jpeg,image/png,image/webp" multiple data-sm-content-file hidden>
    </section>`;
  }
  function editorBody() {
    if (state.loading) return '<div class="pce-loading" role="status"><i></i><i></i><i></i><span>\u0110ang t\u1ea3i n\u1ed9i dung s\u1ea3n ph\u1ea9m\u2026</span></div>';
    if (state.error) return `<div class="pce-error" role="alert"><strong>Kh\u00f4ng t\u1ea3i \u0111\u01b0\u1ee3c n\u1ed9i dung s\u1ea3n ph\u1ea9m.</strong><span>${esc(state.error)}</span><button type="button" class="pce-text-action" data-sm-content-action="retry">Th\u1eed l\u1ea1i</button></div>`;
    const titleCount = String(state.draft.title || '').length;
    const descriptionCount = String(state.draft.description || '').length;
    return `${imageSection()}
      <section class="pce-section">
        <label class="pce-label" for="pce-title">* T\u00ean s\u1ea3n ph\u1ea9m <span>${titleCount}/255</span></label>
        <input id="pce-title" class="pce-input" maxlength="255" data-sm-content-field="title" value="${esc(state.draft.title)}" ${state.saving ? 'disabled' : ''}>
        <p class="pce-field-error">${state.titleError ? esc(state.titleError) : ''}</p>
      </section>
      <section class="pce-section pce-section--description">
        <div class="pce-section__head"><label class="pce-label" for="pce-description">M\u00f4 t\u1ea3</label><span>${descriptionCount}/30000</span></div>
        <div class="pce-toolbar" aria-label="C\u00f4ng c\u1ee5 m\u00f4 t\u1ea3"><button type="button" data-sm-content-action="insert-bullet" ${state.saving ? 'disabled' : ''}>\u2022 Danh s\u00e1ch</button><button type="button" data-sm-content-action="insert-line" ${state.saving ? 'disabled' : ''}>\u21b5 Xu\u1ed1ng d\u00f2ng</button></div>
        <textarea id="pce-description" class="pce-editor" data-sm-content-field="description" maxlength="30000" placeholder="Nh\u1eadp n\u1ed9i dung m\u00f4 t\u1ea3 s\u1ea3n ph\u1ea9m\u2026" ${state.saving ? 'disabled' : ''}>${esc(state.draft.description)}</textarea>
        <p class="pce-hint">N\u1ed9i dung n\u00e0y l\u00e0 nh\u00e1p n\u1ed9i b\u1ed9, ch\u01b0a g\u1eedi l\u00ean s\u00e0n.</p>
      </section>`;
  }
  function closeConfirm() {
    if (!state.closeConfirm) return '';
    return '<div class="pce-close-confirm" role="alert"><strong>B\u1ea1n c\u00f3 thay \u0111\u1ed5i ch\u01b0a l\u01b0u nh\u00e1p.</strong><span>\u0110\u00f3ng b\u00e2y gi\u1edd s\u1ebd b\u1ecf c\u00e1c ch\u1ec9nh s\u1eeda \u0111ang l\u00e0m.</span><div><button type="button" class="pce-text-action" data-sm-content-action="discard-close">\u0110\u00f3ng kh\u00f4ng l\u01b0u</button><button type="button" class="pce-button pce-button--primary" data-sm-content-action="continue-edit">Quay l\u1ea1i ch\u1ec9nh s\u1eeda</button></div></div>';
  }
  function listingContext() {
    const count = Number(state?.context?.variantCount || 0);
    return count > 1
      ? `<span class="pce-listing-context">Áp dụng cho ${esc(format.count(count))} biến thể</span>`
      : '';
  }
  function contentSourceLabel(source = {}) {
    return source?.is_draft ? 'Bản nháp nội bộ' : 'Nội dung sản phẩm';
  }
  function render() {
    if (!state) return root().replaceChildren();
    const disabled = state.loading || state.saving || state.error || !isDirty() || !String(state.draft.title || '').trim();
    root().innerHTML = `<div class="pce-backdrop" data-sm-content-action="request-close"></div>
      <aside class="pce-drawer" aria-modal="true" role="dialog" aria-label="Ch\u1ec9nh s\u1eeda n\u1ed9i dung s\u1ea3n ph\u1ea9m">
        <header class="pce-head"><div><span>${esc(state.sourceLabel || 'N\u1ed9i dung s\u1ea3n ph\u1ea9m')}</span><h2>${esc(state.draft.title || state.context.productName || 'S\u1ea3n ph\u1ea9m')}</h2>${listingContext()}</div><button type="button" class="pce-close" data-sm-content-action="request-close" aria-label="\u0110\u00f3ng" ${state.saving ? 'disabled' : ''}>\u00d7</button></header>
        <div class="pce-body">${editorBody()}</div>
        <footer class="pce-foot">${statusText()}<button type="button" class="pce-button pce-button--primary" data-sm-content-action="save" ${disabled ? 'disabled' : ''}>${state.saving ? '\u0110ang l\u01b0u\u2026' : 'L\u01b0u nh\u00e1p n\u1ed9i b\u1ed9'}</button></footer>
        ${closeConfirm()}
      </aside>`;
  }
  async function load() {
    state.loading = true;
    state.error = '';
    render();
    try {
      const payload = await api.getMarketplaceContent(state.context);
      const content = payload?.content || {};
      state.sourceLabel = contentSourceLabel(content?.source);
      state.original = cloneDraft(content.content || {});
      state.draft = cloneDraft(content.content || {});
      state.selectedImage = state.draft.images.length ? 0 : null;
      state.savedAt = content.draft_updated_at
        ? new Date(content.draft_updated_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
        : '';
    } catch {
      state.error = 'H\u00e3y ki\u1ec3m tra \u0111\u1ed3ng b\u1ed9 s\u1ea3n ph\u1ea9m r\u1ed3i th\u1eed l\u1ea1i.';
    } finally {
      state.loading = false;
      render();
    }
  }
  function requestClose() {
    if (!state || state.saving) return;
    if (isDirty()) {
      state.closeConfirm = true;
      render();
      return;
    }
    closeImmediately();
  }
  function changeImageOrder(direction) {
    const from = state.selectedImage;
    const to = from + direction;
    if (!Number.isInteger(from) || to < 0 || to >= state.draft.images.length) return;
    const images = [...state.draft.images];
    [images[from], images[to]] = [images[to], images[from]];
    state.draft.images = images;
    state.selectedImage = to;
    state.savedAt = '';
    render();
  }
  function chooseFiles(mode, index = null) {
    const input = root().querySelector('[data-sm-content-file]');
    if (!input) return;
    input.dataset.mode = mode;
    input.dataset.index = index === null ? '' : String(index);
    input.click();
  }
  function validateFiles(files) {
    if (files.some((file) => !IMAGE_TYPES.has(file.type))) return 'Ch\u1ec9 nh\u1eadn \u1ea3nh JPEG, PNG ho\u1eb7c WEBP.';
    if (files.some((file) => Number(file.size || 0) > MAX_IMAGE_BYTES)) return 'M\u1ed7i \u1ea3nh t\u1ed1i \u0111a 5 MB.';
    return '';
  }
  function addFiles(input) {
    const files = Array.from(input.files || []);
    const error = validateFiles(files);
    if (error) {
      notify(error, true);
      input.value = '';
      return;
    }
    const mode = input.dataset.mode || 'add';
    const index = Number(input.dataset.index);
    if (mode === 'replace' && Number.isInteger(index) && files[0]) {
      revokeImage(state.draft.images[index]);
      state.draft.images[index] = { kind: 'file', file: files[0], preview: URL.createObjectURL(files[0]) };
      state.selectedImage = index;
    } else {
      const room = MAX_IMAGES - state.draft.images.length;
      if (room <= 0) {
        notify(`T\u1ed1i \u0111a ${MAX_IMAGES} \u1ea3nh cho m\u1ed9t s\u1ea3n ph\u1ea9m.`, true);
        input.value = '';
        return;
      }
      if (files.length > room) notify(`Ch\u1ec9 th\u00eam ${room} \u1ea3nh \u0111\u1ec3 gi\u1eef t\u1ed1i \u0111a ${MAX_IMAGES} \u1ea3nh.`, true);
      state.draft.images.push(...files.slice(0, room).map((file) => ({ kind: 'file', file, preview: URL.createObjectURL(file) })));
      state.selectedImage = state.draft.images.length - 1;
    }
    state.savedAt = '';
    input.value = '';
    render();
  }
  function insertDescription(value) {
    const input = root().querySelector('[data-sm-content-field="description"]');
    if (!input) return;
    const start = input.selectionStart || 0;
    const end = input.selectionEnd || start;
    const before = state.draft.description.slice(0, start);
    const after = state.draft.description.slice(end);
    state.draft.description = `${before}${value}${after}`;
    state.savedAt = '';
    render();
    const next = root().querySelector('[data-sm-content-field="description"]');
    next?.focus();
    next?.setSelectionRange(start + value.length, start + value.length);
  }
  async function save() {
    if (state.saving || !isDirty()) return;
    const title = String(state.draft.title || '').trim();
    if (!title) {
      state.titleError = 'Nh\u1eadp t\u00ean s\u1ea3n ph\u1ea9m tr\u01b0\u1edbc khi l\u01b0u.';
      render();
      return;
    }
    state.saving = true;
    state.titleError = '';
    render();
    try {
      const payload = await api.saveMarketplaceContentDraft({
        ...state.context,
        title,
        description: state.draft.description,
        images: state.draft.images
      });
      const content = payload?.content?.content || {};
      revokeDraftImages(state.draft.images);
      state.original = cloneDraft(content);
      state.draft = cloneDraft(content);
      state.selectedImage = state.draft.images.length ? 0 : null;
      state.savedAt = new Date(payload?.content?.draft_updated_at || Date.now())
        .toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
      notify('\u0110\u00e3 l\u01b0u nh\u00e1p n\u1ed9i b\u1ed9. Thay \u0111\u1ed5i ch\u01b0a \u0111\u01b0\u1ee3c g\u1eedi l\u00ean s\u00e0n.');
      if (typeof state.context.onSaved === 'function') state.context.onSaved(payload.content);
    } catch {
      notify('Kh\u00f4ng th\u1ec3 l\u01b0u nh\u00e1p n\u1ed9i b\u1ed9. Vui l\u00f2ng th\u1eed l\u1ea1i.', true);
    } finally {
      state.saving = false;
      render();
    }
  }
  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-sm-content-action]');
    if (!target || !state) return;
    const action = target.dataset.smContentAction;
    if (action === 'request-close') requestClose();
    if (action === 'discard-close') closeImmediately();
    if (action === 'continue-edit') {
      state.closeConfirm = false;
      render();
    }
    if (action === 'retry') load();
    if (action === 'select-image') {
      state.selectedImage = Number(target.dataset.index);
      render();
    }
    if (action === 'add-images') chooseFiles('add');
    if (action === 'replace-image') chooseFiles('replace', Number(target.dataset.index));
    if (action === 'remove-image' && !state.saving) {
      const index = Number(target.dataset.index);
      revokeImage(state.draft.images[index]);
      state.draft.images.splice(index, 1);
      state.selectedImage = state.draft.images.length
        ? Math.max(0, Math.min(index, state.draft.images.length - 1))
        : null;
      state.savedAt = '';
      render();
    }
    if (action === 'move-image-left') changeImageOrder(-1);
    if (action === 'move-image-right') changeImageOrder(1);
    if (action === 'insert-bullet') insertDescription('\u2022 ');
    if (action === 'insert-line') insertDescription('\n');
    if (action === 'save') save();
  });
  document.addEventListener('input', (event) => {
    if (!state || state.saving) return;
    const field = event.target.dataset?.smContentField;
    if (!field) return;
    state.draft[field] = event.target.value;
    state.savedAt = '';
    if (field === 'title') state.titleError = '';
    render();
    const input = root().querySelector(`[data-sm-content-field="${field}"]`);
    input?.focus();
    if (field === 'description') input?.setSelectionRange(input.value.length, input.value.length);
  });
  document.addEventListener('change', (event) => {
    if (state && event.target.matches('[data-sm-content-file]')) addFiles(event.target);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state) {
      event.preventDefault();
      requestClose();
    }
  });
  window.addEventListener('beforeunload', (event) => {
    if (isDirty()) event.preventDefault();
  });
  management.ContentEditor = {
    open(context = {}) {
      if (state) closeImmediately();
      state = {
        context,
        loading: true,
        saving: false,
        error: '',
        titleError: '',
        sourceLabel: '',
        original: cloneDraft(),
        draft: cloneDraft(),
        selectedImage: null,
        savedAt: '',
        closeConfirm: false
      };
      load();
    }
  };
})();
