function cleanPromoText(value) {
  return String(value ?? '').trim()
}

function priceNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

async function readPromoPriceRows(env, platform, shop, filters = {}) {
  const rows = []

  if (filters.platformSkus?.length) {
    for (let index = 0; index < filters.platformSkus.length; index += 20) {
      const group = filters.platformSkus.slice(index, index + 20)
      const placeholders = group.map(() => '?').join(',')
      const { results } = await env.DB.prepare(`
        SELECT platform_sku, discount_price, updated_at
        FROM product_variations
        WHERE platform = ? AND shop = ? AND platform_sku IN (${placeholders})
      `).bind(platform, shop, ...group).all()
      rows.push(...(results || []))
    }
  }

  if (filters.modelIds?.length) {
    for (let index = 0; index < filters.modelIds.length; index += 20) {
      const group = filters.modelIds.slice(index, index + 20)
      const placeholders = group.map(() => '?').join(',')
      const { results } = await env.DB.prepare(`
        SELECT platform_sku, model_id, discount_price, updated_at
        FROM product_variations
        WHERE platform = ? AND shop = ? AND model_id IN (${placeholders})
      `).bind(platform, shop, ...group).all()
      rows.push(...(results || []))
    }
  }

  if (filters.itemIds?.length) {
    for (let index = 0; index < filters.itemIds.length; index += 20) {
      const group = filters.itemIds.slice(index, index + 20)
      const placeholders = group.map(() => '?').join(',')
      const { results } = await env.DB.prepare(`
        SELECT platform_sku, platform_item_id, discount_price, updated_at
        FROM product_variations
        WHERE platform = ? AND shop = ? AND platform_item_id IN (${placeholders})
      `).bind(platform, shop, ...group).all()
      rows.push(...(results || []))
    }
  }

  return rows
}

export async function handlePromoPriceRoutes(request, env, cors) {
  const url = new URL(request.url)

  if (request.method === 'GET' && url.pathname.endsWith('/promo-prices')) {
    try {
      const platform = cleanPromoText(url.searchParams.get('platform') || 'shopee')
      const shop = cleanPromoText(url.searchParams.get('user_name') || url.searchParams.get('shop'))
      if (!shop) {
        return Response.json({ success: false, error: 'Missing shop/user_name parameter' }, { status: 400, headers: cors })
      }
      const { results } = await env.DB.prepare(`
        SELECT platform_sku, discount_price
        FROM product_variations
        WHERE platform = ? AND shop = ? AND discount_price > 0
      `).bind(platform, shop).all()
      return Response.json({ success: true, data: results || [] }, { headers: cors })
    } catch (error) {
      return Response.json({ success: false, error: error.message }, { status: 500, headers: cors })
    }
  }

  if (request.method === 'POST' && url.pathname.endsWith('/update-promo-prices')) {
    try {
      const body = await request.json().catch(() => ({}))
      const platform = cleanPromoText(body.platform)
      const shop = cleanPromoText(body.user_name || body.shop)
      const items = Array.isArray(body.items) ? body.items : []
      if (!platform || !shop || !items.length) {
        return Response.json({ success: false, error: 'Dữ liệu không hợp lệ' }, { status: 400, headers: cors })
      }

      const statements = []
      const platformSkus = []
      const modelIds = []
      const itemIds = []
      for (const item of items) {
        const sku = cleanPromoText(item.sku || item.platform_sku)
        const modelId = cleanPromoText(item.model_id || item.sku_id)
        const itemId = cleanPromoText(item.platform_item_id || item.product_id || item.item_id)
        const price = priceNumber(item.price ?? item.discount_price ?? item.promotion_price)
        if (price <= 0 || (!sku && !modelId && !itemId)) continue
        if (sku) {
          statements.push(
            env.DB.prepare(`
              UPDATE product_variations
              SET discount_price = ?, updated_at = datetime('now')
              WHERE platform = ? AND shop = ? AND platform_sku = ?
            `).bind(price, platform, shop, sku)
          )
          platformSkus.push(sku)
          continue
        }
        if (modelId) {
          statements.push(
            env.DB.prepare(`
              UPDATE product_variations
              SET discount_price = ?, updated_at = datetime('now')
              WHERE platform = ? AND shop = ? AND model_id = ?
            `).bind(price, platform, shop, modelId)
          )
          modelIds.push(modelId)
          continue
        }
        statements.push(
          env.DB.prepare(`
            UPDATE product_variations
            SET discount_price = ?, updated_at = datetime('now')
            WHERE platform = ? AND shop = ? AND platform_item_id = ?
          `).bind(price, platform, shop, itemId)
        )
        itemIds.push(itemId)
      }

      let changedRows = 0
      for (let index = 0; index < statements.length; index += 20) {
        const batchResults = await env.DB.batch(statements.slice(index, index + 20))
        changedRows += (batchResults || []).reduce((sum, result) => sum + Number(result?.meta?.changes || 0), 0)
      }

      const readback = await readPromoPriceRows(env, platform, shop, {
        platformSkus: [...new Set(platformSkus)].slice(0, 200),
        modelIds: [...new Set(modelIds)].slice(0, 200),
        itemIds: [...new Set(itemIds)].slice(0, 200)
      })

      return Response.json({
        success: true,
        accepted: statements.length,
        updated: changedRows,
        core: 'Product/Warehouse Core',
        readback_count: readback.length,
        readback
      }, { headers: cors })
    } catch (error) {
      return Response.json({ success: false, error: error.message }, { status: 500, headers: cors })
    }
  }

  return null
}
