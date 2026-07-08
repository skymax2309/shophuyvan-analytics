(function () {
  async function loadVisualForCurrent(ctx) {
    if (!ctx.opsEnabled()) return
    const sku = ctx.qs('#pkSkuInput').value.trim()
    const model = ctx.qs('#pkModelInput').value.trim()
    if (ctx.qs('#pkVisualSkuInput') && !ctx.qs('#pkVisualSkuInput').value.trim()) ctx.qs('#pkVisualSkuInput').value = sku
    if (ctx.qs('#pkVisualModelInput') && !ctx.qs('#pkVisualModelInput').value.trim()) ctx.qs('#pkVisualModelInput').value = model
    return loadVisualBySkuModel(ctx, sku, model)
  }

  async function loadVisualFromLookup(ctx) {
    if (!ctx.opsEnabled()) return
    return loadVisualBySkuModel(
      ctx,
      ctx.qs('#pkVisualSkuInput').value.trim(),
      ctx.qs('#pkVisualModelInput').value.trim()
    )
  }

  async function loadVisualBySkuModel(ctx, sku, model) {
    const card = ctx.qs('#pkVisualCard')
    const events = ctx.qs('#pkEventList')
    ctx.state.activeVisualId = null
    if (!sku || !model) {
      card.textContent = 'Nhập SKU và mẫu để tải dữ liệu hình ảnh đã đồng bộ.'
      events.textContent = 'Chưa có bản DNA nào được chọn.'
      return
    }
    try {
      const data = await ctx.api(`/api/product-core/products/${encodeURIComponent(sku)}/visual-dna?model=${encodeURIComponent(model)}`)
      const row = data.visual_dna || {}
      const matchText = ctx.lineageHelper?.visualMatchText(ctx.state.activeKnowledge, row) || 'Chưa chọn tri thức'
      ctx.state.activeVisualId = row.id
      card.innerHTML = `
        <b>SKU ${ctx.esc(row.sku)} · Mẫu ${ctx.esc(row.model_key)}</b>
        <div class="pk-visual-grid">
          <div><span>Phiên bản</span><strong>${ctx.esc(row.dna_version)}</strong></div>
          <div><span>Trạng thái tri thức</span><strong>${row.knowledge_review_required ? 'ImageFlow vừa cập nhật, cần xem lại' : 'Đang khớp ImageFlow'}</strong></div>
          <div><span>Khớp với tri thức</span><strong>${ctx.esc(matchText)}</strong></div>
          <div><span>Lần đồng bộ</span><strong>${ctx.esc(row.approved_at || row.updated_at || '')}</strong></div>
          <div><span>Ghi chú</span><strong>${ctx.esc(row.notes || 'Không có')}</strong></div>
        </div>
      `
      await loadVisualEvents(ctx, row.id)
    } catch (err) {
      card.innerHTML = `<div class="pk-empty">${ctx.esc(err.message)}</div>`
      events.textContent = 'Chưa có lịch sử để hiển thị.'
    }
  }

  async function loadVisualEvents(ctx, id) {
    const box = ctx.qs('#pkEventList')
    try {
      const data = await ctx.api(`/api/product-core/visual-dna/${encodeURIComponent(id)}/events`)
      const rows = data.events || []
      box.innerHTML = rows.length ? rows.map(event => `
        <div class="pk-event">
          <b>${ctx.esc(ctx.metaHelper?.eventLabel(event.event_type) || 'Đã cập nhật')}</b>
          <div>${ctx.esc(event.created_at || '')} · ${ctx.esc(event.actor_id || 'hệ thống')}</div>
        </div>
      `).join('') : '<div class="pk-empty">Chưa có lịch sử đồng bộ.</div>'
    } catch (err) {
      box.innerHTML = `<div class="pk-error">${ctx.esc(err.message)}</div>`
    }
  }

  window.SHVProductKnowledgeVisuals = {
    loadVisualForCurrent,
    loadVisualFromLookup
  }
})()
