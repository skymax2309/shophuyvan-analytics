(function websitePublicationDrawerModule() {
  const ids = {
    root: 'websitePublicationDrawer',
    panel: 'websitePublicationPanel',
    body: 'websitePublicationBody',
    title: 'websitePublicationTitle',
    state: 'websitePublicationState',
    notice: 'websitePublicationNotice',
    save: 'websitePublicationSave'
  }

  function cleanText(value) {
    return String(value ?? '').replace(/\u00a0/g, ' ').trim()
  }

  function escapeHtml(value) {
    return cleanText(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function safeImageUrl(value) {
    const url = cleanText(value)
    if (!/^https?:\/\//i.test(url)) return ''
    return escapeHtml(url)
  }

  function field(id) {
    return document.getElementById(id)
  }

  function ensure() {
    let root = field(ids.root)
    if (root) return root
    root = document.createElement('div')
    root.id = ids.root
    root.className = 'website-publication-drawer'
    root.setAttribute('aria-hidden', 'true')
    root.innerHTML = `
      <button type="button" class="website-publication-overlay" data-action="website-close" aria-label="Đóng cấu hình website"></button>
      <aside id="${ids.panel}" class="website-publication-panel" role="dialog" aria-modal="true" aria-labelledby="${ids.title}">
        <header class="website-publication-head">
          <div>
            <span class="website-publication-kicker">WEBSITE BÁN HÀNG</span>
            <h2 id="${ids.title}">Cấu hình sản phẩm website</h2>
            <div id="${ids.state}" class="website-publication-head-state"></div>
          </div>
          <button type="button" class="website-publication-close" data-action="website-close" aria-label="Đóng">&times;</button>
        </header>
        <div id="${ids.notice}" class="website-publication-notice" hidden></div>
        <div id="${ids.body}" class="website-publication-body">
          <div class="website-publication-loading">Đang tải cấu hình website...</div>
        </div>
        <footer class="website-publication-foot">
          <button type="button" class="website-publication-secondary" data-action="website-close">Đóng</button>
          <button type="button" id="${ids.save}" class="website-publication-primary" data-action="website-save">Lưu cho website</button>
        </footer>
      </aside>
    `
    document.body.appendChild(root)
    return root
  }

  function open() {
    const root = ensure()
    root.classList.add('is-open')
    root.setAttribute('aria-hidden', 'false')
    document.body.classList.add('website-publication-open')
  }

  function close() {
    const root = ensure()
    root.classList.remove('is-open')
    root.setAttribute('aria-hidden', 'true')
    document.body.classList.remove('website-publication-open')
  }

  function setLoading(message = 'Đang tải cấu hình website...') {
    ensure()
    field(ids.body).innerHTML = `<div class="website-publication-loading">${escapeHtml(message)}</div>`
    field(ids.save).disabled = true
  }

  function setNotice(message, tone = 'info') {
    const notice = field(ids.notice)
    if (!notice) return
    notice.hidden = !message
    notice.dataset.tone = tone
    notice.textContent = cleanText(message)
  }

  function setBusy(busy) {
    const button = field(ids.save)
    if (!button) return
    button.disabled = Boolean(busy)
    button.textContent = busy ? 'Đang lưu...' : 'Lưu cho website'
  }

  function sourceBlock(product) {
    const source = product.source
    if (!source) {
      return `
        <div class="website-source-empty">
          <strong>Chưa có bài nguồn cho website</strong>
          <span>Tìm bài từ tài khoản nguồn đã cấu hình theo tên, SKU hoặc mã bài rồi chọn liên kết.</span>
        </div>
      `
    }
    const thumb = safeImageUrl(source.images?.[0])
    return `
      <div class="website-source-current">
        <div class="website-source-thumb">${thumb ? `<img src="${thumb}" alt="">` : '<span>Ảnh</span>'}</div>
        <div class="website-source-main">
          <div class="website-source-meta"><b>${escapeHtml(source.platform || 'Kênh bán')}</b><span>${escapeHtml(source.shop)}</span><span>${escapeHtml(source.listing_status)}</span></div>
          <strong>${escapeHtml(source.title || 'Bài nguồn chưa có tên')}</strong>
          <small>Mã bài: ${escapeHtml(source.platform_item_id)} · SKU: ${escapeHtml(source.item_sku || '-')}</small>
          <small>Cập nhật gần nhất: ${escapeHtml(source.last_seen_at || '-')}</small>
        </div>
      </div>
    `
  }

  function renderSourceSetup({ options = [], unresolved_source_groups = 0 } = {}) {
    ensure()
    field(ids.title).textContent = 'Chọn tài khoản làm nguồn website'
    field(ids.state).textContent = 'Thiết lập tài khoản nguồn từ dữ liệu'
    const choices = Array.isArray(options) ? options : []
    const rows = choices.map((item, index) => `
      <option value="${index}" ${item.can_configure === false ? "disabled" : ""}>${escapeHtml(item.account_label || item.account_id)} · ${escapeHtml(item.provider_id)} · ${Number(item.linked_products || 0)} sản phẩm đã liên kết${item.can_configure === false ? " · Cần chuyển nguồn dữ liệu trước" : ""}</option>
    `).join('')
    field(ids.body).innerHTML = `
      <section class="website-publication-section">
        <div class="website-section-heading"><span>1</span><div><h3>Xác nhận tài khoản bán hàng nguồn</h3>
          <p>Chọn từ những tài khoản đã liên kết với sản phẩm website. Tên shop và nhà cung cấp lấy từ dữ liệu.</p></div></div>
        ${choices.length ? `<div class="website-field"><label for="websiteSourceAccountSelect">Tài khoản nguồn</label>
          <select id="websiteSourceAccountSelect"><option value="">Chọn tài khoản</option>${rows}</select></div>
          <button type="button" class="website-publication-primary" data-action="website-source-config-confirm">Lưu tài khoản nguồn</button>`
          : '<div class="website-source-result-empty">Không tìm được tài khoản nguồn đã xác minh. Chưa thay đổi dữ liệu.</div>'}
        ${Number(unresolved_source_groups || 0) ? '<p>Đang có nguồn chưa xác minh được tài khoản; cần kiểm tra trước khi sử dụng.</p>' : ''}
      </section>
    `
    field(ids.save).disabled = true
    setNotice('Chỉ lưu cấu hình nguồn website; không sửa sản phẩm.', 'info')
  }

  function imagePreview(product) {
    const images = Array.isArray(product.effective_images) ? product.effective_images.slice(0, 12) : []
    if (!images.length) return '<div class="website-media-empty">Chưa có ảnh hợp lệ.</div>'
    return `<div class="website-media-preview">${images.map((url, index) => {
      const safe = safeImageUrl(url)
      return safe ? `<img src="${safe}" alt="Ảnh sản phẩm ${index + 1}" loading="lazy">` : ''
    }).join('')}</div>`
  }

  function mergeSuggestionBlock(product) {
    const suggestion = Array.isArray(product.merge_suggestions) ? product.merge_suggestions[0] : null
    if (!suggestion) return ''
    const thumb = safeImageUrl(suggestion.images?.[0])
    return `
      <div class="website-merge-suggestion">
        <div class="website-source-result-thumb">${thumb ? `<img src="${thumb}" alt="">` : '<span>Ảnh</span>'}</div>
        <div><b>Có bài nguồn phù hợp</b><strong>${escapeHtml(suggestion.title || 'Bài có nhiều phân loại')}</strong><small>${Number(suggestion.matched_skus?.length || 0)} SKU đang nằm ở ${Number(suggestion.candidate_root_ids?.length || 0)} nhóm kho</small></div>
        <button type="button" data-action="website-root-merge-preview" data-source-link-id="${escapeHtml(suggestion.source_link_id)}">Xem trước khi gộp</button>
      </div>
    `
  }

  function categoryOptions(categories = [], selected = '') {
    return categories.map(category => `
      <option value="${escapeHtml(category.category_id)}" ${cleanText(category.category_id) === cleanText(selected) ? 'selected' : ''}>
        ${escapeHtml(category.path_name || category.display_category_name)}
      </option>
    `).join('')
  }

  function render(product, categories = []) {
    ensure()
    const source = product.source || {}
    const overrides = product.overrides || {}
    const titleInherited = overrides.title_override === null
    const descriptionInherited = overrides.description_override === null
    const videoInherited = overrides.video_url_override === null
    const mediaMode = overrides.image_urls_override === null
      ? 'inherit'
      : (Array.isArray(overrides.image_urls_override) && overrides.image_urls_override.length ? 'manual' : 'empty')
    field(ids.title).textContent = product.effective_title || product.member_skus?.[0] || 'Cấu hình sản phẩm website'
    field(ids.state).innerHTML = `
      <span class="website-state-badge" data-state="${escapeHtml(product.website_state)}">${escapeHtml(product.website_state_label)}</span>
      <span>Tồn khả dụng: <b>${Number(product.available_stock || 0).toLocaleString('vi-VN')}</b></span>
    `
    const warnings = (product.warnings || []).map(message => `<li>${escapeHtml(message)}</li>`).join('')
    field(ids.body).innerHTML = `
      <section class="website-publication-section" data-step="1">
        <div class="website-section-heading">
          <span>1</span>
          <div><h3>Bài nguồn cho website</h3><p>Nội dung sản phẩm được lấy từ tài khoản nguồn đã cấu hình của website.</p></div>
        </div>
        ${sourceBlock(product)}
        ${mergeSuggestionBlock(product)}
        <div class="website-source-search">
          <label for="websiteSourceSearch">Đổi hoặc liên kết bài nguồn</label>
          <div><input id="websiteSourceSearch" type="search" placeholder="Nhập tên, SKU hoặc mã bài nguồn"><button type="button" data-action="website-source-search">Tìm</button></div>
          <div id="websiteSourceResults" class="website-source-results"></div>
        </div>
      </section>

      <section class="website-publication-section" data-step="2">
        <div class="website-section-heading">
          <span>2</span>
          <div><h3>Nội dung trên website</h3><p>Bỏ chọn “Dùng từ nguồn” khi muốn viết riêng cho website.</p></div>
        </div>
        <div class="website-field">
          <div class="website-field-head"><label for="websiteTitleOverride">Tên sản phẩm</label><label class="website-switch"><input id="websiteTitleInherit" type="checkbox" ${titleInherited ? 'checked' : ''}><span>Dùng từ nguồn</span></label></div>
          <input id="websiteTitleOverride" type="text" maxlength="500" value="${escapeHtml(titleInherited ? source.title || product.effective_title : overrides.title_override || '')}">
        </div>
        <div class="website-field">
          <div class="website-field-head"><label for="websiteDescriptionOverride">Mô tả sản phẩm</label><label class="website-switch"><input id="websiteDescriptionInherit" type="checkbox" ${descriptionInherited ? 'checked' : ''}><span>Dùng từ nguồn</span></label></div>
          <textarea id="websiteDescriptionOverride" rows="8" maxlength="60000"></textarea>
        </div>
        <div class="website-field">
          <label for="websiteMediaMode">Bộ sưu tập ảnh</label>
          <select id="websiteMediaMode">
            <option value="inherit" ${mediaMode === 'inherit' ? 'selected' : ''}>Dùng toàn bộ ảnh nguồn</option>
            <option value="manual" ${mediaMode === 'manual' ? 'selected' : ''}>Dùng danh sách ảnh riêng</option>
            <option value="empty" ${mediaMode === 'empty' ? 'selected' : ''}>Ẩn toàn bộ ảnh nguồn</option>
          </select>
          <textarea id="websiteImagesOverride" rows="5" placeholder="Mỗi dòng một đường dẫn ảnh"></textarea>
          ${imagePreview(product)}
        </div>
        <div class="website-field">
          <div class="website-field-head"><label for="websiteVideoOverride">Video sản phẩm</label><label class="website-switch"><input id="websiteVideoInherit" type="checkbox" ${videoInherited ? 'checked' : ''}><span>Dùng từ nguồn</span></label></div>
          <input id="websiteVideoOverride" type="url" maxlength="1200" value="${escapeHtml(videoInherited ? source.video_url || product.effective_video_url : overrides.video_url_override || '')}">
        </div>
        <div class="website-field">
          <label for="websiteCategoryOverride">Danh mục website</label>
          <select id="websiteCategoryOverride">
            <option value="">Dùng danh mục nguồn${source.category_id ? ` (${escapeHtml(source.category_id)})` : ''}</option>
            ${categoryOptions(categories, overrides.category_id_override)}
          </select>
        </div>
      </section>

      <section class="website-publication-section" data-step="3">
        <div class="website-section-heading">
          <span>3</span>
          <div><h3>Đăng lên website</h3><p>Sản phẩm chỉ hiện khi đã đăng và Nhà Kho còn tồn khả dụng.</p></div>
        </div>
        <div class="website-publish-grid">
          <div class="website-field"><label for="websitePublicationStatus">Trạng thái</label><select id="websitePublicationStatus"><option value="published">Đang đăng</option><option value="draft">Bản nháp</option><option value="archived">Lưu trữ</option></select></div>
          <div class="website-field"><label for="websiteSlug">Đường dẫn</label><input id="websiteSlug" type="text" maxlength="120" value="${escapeHtml(product.slug)}"></div>
        </div>
        <dl class="website-core-facts">
          <div><dt>Sản phẩm gốc</dt><dd>${escapeHtml(product.root_id)}</dd></div>
          <div><dt>SKU thuộc sản phẩm</dt><dd>${escapeHtml((product.member_skus || []).join(', '))}</dd></div>
          <div><dt>Tồn dùng để hiển thị</dt><dd>${Number(product.available_stock || 0).toLocaleString('vi-VN')}</dd></div>
        </dl>
        ${warnings ? `<ul class="website-warning-list">${warnings}</ul>` : ''}
      </section>
      <input id="websiteProfileVersion" type="hidden" value="${Number(product.version || 1)}">
    `
    field('websiteDescriptionOverride').value = descriptionInherited
      ? source.description || product.effective_description || ''
      : overrides.description_override || ''
    field('websiteImagesOverride').value = Array.isArray(overrides.image_urls_override)
      ? overrides.image_urls_override.join('\n')
      : ''
    field('websitePublicationStatus').value = product.publication_status || 'draft'
    applyModes()
    field(ids.save).disabled = false
    setNotice('', 'info')
  }

  function applyModes() {
    const titleInherited = Boolean(field('websiteTitleInherit')?.checked)
    const descriptionInherited = Boolean(field('websiteDescriptionInherit')?.checked)
    const videoInherited = Boolean(field('websiteVideoInherit')?.checked)
    const mediaMode = field('websiteMediaMode')?.value || 'inherit'
    if (field('websiteTitleOverride')) field('websiteTitleOverride').disabled = titleInherited
    if (field('websiteDescriptionOverride')) field('websiteDescriptionOverride').disabled = descriptionInherited
    if (field('websiteVideoOverride')) field('websiteVideoOverride').disabled = videoInherited
    if (field('websiteImagesOverride')) field('websiteImagesOverride').disabled = mediaMode !== 'manual'
  }

  function splitLines(value) {
    return cleanText(value).split(/\r?\n/).map(cleanText).filter(Boolean)
  }

  function readForm() {
    const mediaMode = field('websiteMediaMode')?.value || 'inherit'
    return {
      expected_version: Number(field('websiteProfileVersion')?.value || 0),
      title_override: field('websiteTitleInherit')?.checked ? null : cleanText(field('websiteTitleOverride')?.value),
      description_override: field('websiteDescriptionInherit')?.checked ? null : String(field('websiteDescriptionOverride')?.value || '').trim(),
      image_urls_override: mediaMode === 'inherit' ? null : (mediaMode === 'empty' ? [] : splitLines(field('websiteImagesOverride')?.value)),
      video_url_override: field('websiteVideoInherit')?.checked ? null : cleanText(field('websiteVideoOverride')?.value),
      category_id_override: cleanText(field('websiteCategoryOverride')?.value) || null,
      slug: cleanText(field('websiteSlug')?.value),
      publication_status: cleanText(field('websitePublicationStatus')?.value || 'draft')
    }
  }

  function renderSources(sources = [], currentRootId = '') {
    const root = field('websiteSourceResults')
    if (!root) return
    root.classList.remove('is-merge-preview')
    if (field(ids.save)) {
      field(ids.save).disabled = false
      field(ids.save).textContent = 'Lưu cho website'
    }
    if (!sources.length) {
      root.innerHTML = '<div class="website-source-result-empty">Không tìm thấy bài nguồn phù hợp.</div>'
      return
    }
    root.innerHTML = sources.map(source => {
      const thumb = safeImageUrl(source.images?.[0])
      const linkedElsewhere = source.root_id && source.root_id !== currentRootId && source.relationship_status === 'linked'
      const candidates = Array.isArray(source.candidate_root_ids) ? source.candidate_root_ids : []
      const mergeNeeded = source.relationship_status === 'ambiguous' && candidates.length > 1 && candidates.includes(currentRootId)
      const button = mergeNeeded
        ? `<button type="button" data-action="website-root-merge-preview" data-source-link-id="${escapeHtml(source.source_link_id)}">Xem trước khi gộp</button>`
        : `<button type="button" data-action="website-source-link" data-item-id="${escapeHtml(source.platform_item_id)}" ${linkedElsewhere ? 'disabled' : ''}>${linkedElsewhere ? 'Đã dùng' : 'Chọn'}</button>`
      return `
        <article class="website-source-result" data-relationship="${escapeHtml(source.relationship_status)}">
          <div class="website-source-result-thumb">${thumb ? `<img src="${thumb}" alt="">` : '<span>Ảnh</span>'}</div>
          <div><strong>${escapeHtml(source.product_name || 'Bài nguồn')}</strong><small>${escapeHtml(source.item_sku || '-')} · ${escapeHtml(source.platform_item_id)}</small><small>${mergeNeeded ? `${candidates.length} nhóm SKU cần gộp` : escapeHtml(source.item_status || 'UNKNOWN')}</small></div>
          ${button}
        </article>
      `
    }).join('')
  }

  function renderMergePreview(preview = {}) {
    const root = field('websiteSourceResults')
    if (!root) return
    root.classList.add('is-merge-preview')
    if (field(ids.save)) {
      field(ids.save).disabled = true
      field(ids.save).textContent = 'Xác nhận trong phần gộp'
    }
    const statusLabel = status => ({ published: 'Đang đăng', draft: 'Bản nháp', archived: 'Lưu trữ' }[cleanText(status)] || 'Bản nháp')
    const rootRows = (preview.roots || []).map(item => {
      const isSurvivor = item.root_id === preview.survivor_root_id
      return `
      <article class="website-root-merge-row ${isSurvivor ? 'is-survivor' : ''}">
        <div><strong>${isSurvivor ? 'Sẽ giữ lại' : 'Sẽ gộp vào'} · ${Number(item.member_count || 0)} phân loại</strong><span>${escapeHtml(statusLabel(item.publication_status))} · Tồn ${Number(item.available_stock || 0).toLocaleString('vi-VN')}</span></div>
        <p>${(item.members || []).map(member => escapeHtml(member.product_name || member.sku)).join(' · ')}</p>
      </article>
    `}).join('')
    const publishedAbsorbed = (preview.roots || []).some(item => item.root_id !== preview.survivor_root_id && item.publication_status === 'published')
    const conflict = !preview.can_merge
      ? `<div class="website-root-merge-warning">${preview.block_reason === 'WEBSITE_ROOT_MERGE_PROFILE_CONFLICT'
        ? 'Có nhiều nhóm đã được sửa nội dung website riêng. Cần xử lý nội dung trước khi gộp.'
        : 'Bài này hiện không cần gộp thêm.'}</div>`
      : ''
    root.innerHTML = `
      <section class="website-root-merge-preview">
        <header><strong>Gộp thành một bài sản phẩm trên website?</strong><span>Bài nguồn này chứa ${Number(preview.member_count || 0)} phân loại đang nằm ở ${Number(preview.root_count || 0)} nhóm kho.</span></header>
        <div class="website-root-merge-list">${rootRows}</div>
        <div class="website-root-merge-safe"><b>Không thay đổi dữ liệu vận hành và không tự đăng bài</b><span>SKU, tồn kho, giá vốn và liên kết các sàn vẫn giữ riêng. Trạng thái đăng của nhóm được giữ lại không đổi.</span></div>
        ${publishedAbsorbed ? '<div class="website-root-merge-warning">Có nhóm đang đăng sẽ được gộp vào bài giữ lại. Đường dẫn cũ được lưu để chuyển tiếp, trạng thái đăng của bài giữ lại không đổi.</div>' : ''}
        ${conflict}
        <div class="website-root-merge-actions">
          <button type="button" data-action="website-root-merge-cancel">Quay lại</button>
          <button type="button" class="is-confirm" data-action="website-root-merge-confirm" ${preview.can_merge ? '' : 'disabled'}>Xác nhận gộp ${Number(preview.member_count || 0)} phân loại</button>
        </div>
      </section>
    `
  }

  function renderConflicts(conflicts = [], requestedSku = '') {
    ensure()
    field(ids.title).textContent = 'Cần đối chiếu Sản phẩm gốc'
    field(ids.state).innerHTML = '<span class="website-state-badge" data-state="duplicate_suspected">Dừng tự động</span>'
    const rows = conflicts.map((conflict, conflictIndex) => `
      <article class="website-root-merge-row">
        <div><strong>Nhóm cần kiểm tra ${conflictIndex + 1}</strong><span>${Number(conflict.root_ids?.length || 0)} Sản phẩm gốc đang trùng nhóm nhận diện</span></div>
        <p>SKU chưa liên kết: ${(conflict.unmapped_skus || []).map(escapeHtml).join(' · ') || '-'}</p>
        <div class="website-root-merge-actions">
          ${(conflict.root_ids || []).map((rootId, rootIndex) => `<button type="button" data-action="website-conflict-root" data-root-id="${escapeHtml(rootId)}">Mở nhóm ${rootIndex + 1}</button>`).join('')}
        </div>
      </article>
    `).join('')
    field(ids.body).innerHTML = `
      <section class="website-publication-section">
        <div class="website-section-heading">
          <span>!</span>
          <div><h3>Hệ thống không tự gộp</h3><p>SKU ${escapeHtml(requestedSku)} đang nằm trong nhóm có nhiều liên kết. Mở từng nhóm để đối chiếu bài nguồn và nội dung website trước khi xác nhận.</p></div>
        </div>
        <div class="website-root-merge-list">${rows || '<div class="website-source-result-empty">Không còn xung đột cần xử lý.</div>'}</div>
        <div class="website-root-merge-safe"><b>Dữ liệu vận hành được giữ nguyên</b><span>Không SKU, tồn kho, giá vốn hay bài sàn nào bị thay đổi trong bước đối chiếu này.</span></div>
      </section>
    `
    field(ids.save).disabled = true
    setNotice('Có xung đột Sản phẩm gốc cần người vận hành kiểm tra. Hệ thống đã dừng backfill cho nhóm này.', 'warning')
  }

  window.WebsitePublicationDrawer = {
    ensure,
    open,
    close,
    setLoading,
    setNotice,
    setBusy,
    render,
    renderSources,
    renderMergePreview,
    renderSourceSetup,
    renderConflicts,
    readForm,
    applyModes
  }
})()