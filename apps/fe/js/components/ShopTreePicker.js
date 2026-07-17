// Shop multi-select for dashboard filters.
// The applied selection stays compatible with filterPlatform/filterShop until
// the shared Core filter contract is migrated. Changes inside the panel are staged.

let shopTreeData = []
let selectedShops = {}
let stagedShops = {}

const SHOP_PLATFORM_META = {
  shopee: { label: 'Shopee' },
  lazada: { label: 'Lazada' },
  tiktok: { label: 'TikTok' },
  facebook: { label: 'Facebook' },
  facebook_crm: { label: 'Facebook CRM' }
}

function shopSelectionKey(platform, shop) {
  return `${platform}::${shop}`
}

function normalizeShopTreeRow(row) {
  if (!row || typeof row !== 'object') return null
  const platform = String(row.platform || row.marketplace || 'other').trim().toLowerCase() || 'other'
  const shop = String(row.shop || row.shop_name || row.user_name || row.display_name || row.api_shop_id || '').trim()
  return shop ? { platform, shop } : null
}

function shopPickerElements() {
  return {
    input: document.getElementById('shopPickerInput'),
    panel: document.getElementById('shopPickerPanel'),
    placeholder: document.getElementById('shopPickerPlaceholder'),
    platformInput: document.getElementById('filterPlatform'),
    shopInput: document.getElementById('filterShop')
  }
}

function shopPickerPortalHost() {
  return document.body
}

function clearShopPickerPosition(panel) {
  ;['left', 'top', 'bottom', 'width'].forEach(property => panel.style.removeProperty(property))
}

function moveShopPickerToPortal() {
  const { panel } = shopPickerElements()
  const host = shopPickerPortalHost()
  if (!panel || !host) return
  if (panel.parentElement !== host) host.appendChild(panel)
  panel.classList.add('is-portal')
}

function restoreShopPickerFromPortal() {
  const { panel } = shopPickerElements()
  const host = document.getElementById('shopPickerWrap')
  if (!panel || !host) return
  panel.classList.remove('is-portal')
  clearShopPickerPosition(panel)
  if (panel.parentElement !== host) host.appendChild(panel)
}

function positionShopPickerPanel() {
  const { input, panel } = shopPickerElements()
  if (!input || !panel || !panel.classList.contains('open')) return
  if (window.matchMedia('(max-width: 900px)').matches) {
    clearShopPickerPosition(panel)
    return
  }
  const gap = 8
  const margin = 12
  const inputRect = input.getBoundingClientRect()
  const maxWidth = Math.max(280, window.innerWidth - margin * 2)
  const panelWidth = Math.min(Math.max(inputRect.width, 280), Math.min(380, maxWidth))
  panel.style.width = `${Math.round(panelWidth)}px`
  const panelHeight = panel.getBoundingClientRect().height
  const below = window.innerHeight - inputRect.bottom - gap - margin
  const above = inputRect.top - gap - margin
  const shouldOpenAbove = panelHeight > below && above > below
  const top = shouldOpenAbove
    ? Math.max(margin, inputRect.top - gap - panelHeight)
    : Math.min(inputRect.bottom + gap, window.innerHeight - panelHeight - margin)
  const left = Math.min(Math.max(margin, inputRect.left), window.innerWidth - panelWidth - margin)
  panel.style.left = `${Math.round(left)}px`
  panel.style.top = `${Math.round(top)}px`
}

function listShopTreeKeys() {
  return shopTreeData.flatMap(group => group.shops.map(shop => shopSelectionKey(group.platform, shop)))
}

function selectedShopKeys(selection = selectedShops) {
  return Object.keys(selection).filter(key => selection[key])
}

function cloneSelection(selection = {}) {
  return Object.fromEntries(selectedShopKeys(selection).map(key => [key, true]))
}

function allShopsSelected(selection = stagedShops) {
  const keys = listShopTreeKeys()
  return keys.length > 0 && keys.every(key => selection[key])
}

function selectionLabel(selection = selectedShops) {
  const count = selectedShopKeys(selection).length
  const total = listShopTreeKeys().length
  if (!count || count === total) return `Tất cả shop${total ? ` · ${total}` : ''}`
  if (count === 1) return selectedShopKeys(selection)[0].split('::')[1]
  return `Đã chọn ${count} shop`
}

function setShopPickerOpen(open) {
  const { input, panel } = shopPickerElements()
  if (!input || !panel) return
  if (open) {
    moveShopPickerToPortal()
    panel.classList.add('open')
    positionShopPickerPanel()
  } else {
    panel.classList.remove('open')
    restoreShopPickerFromPortal()
  }
  input.classList.toggle('active', open)
  input.setAttribute('aria-expanded', String(open))
}

function buildShopTree(shops) {
  const groups = new Map()
  for (const source of Array.isArray(shops) ? shops : []) {
    const row = normalizeShopTreeRow(source)
    if (!row) continue
    if (!groups.has(row.platform)) groups.set(row.platform, new Set())
    groups.get(row.platform).add(row.shop)
  }

  const order = { shopee: 1, lazada: 2, tiktok: 3, facebook: 4, facebook_crm: 5 }
  shopTreeData = [...groups.entries()]
    .map(([platform, values]) => ({ platform, shops: [...values].sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => (order[a.platform] || 99) - (order[b.platform] || 99) || a.platform.localeCompare(b.platform))

  const validKeys = new Set(listShopTreeKeys())
  selectedShops = Object.fromEntries(selectedShopKeys(selectedShops).filter(key => validKeys.has(key)).map(key => [key, true]))
  stagedShops = cloneSelection(selectedShops)
  renderShopTags()
  renderShopPanel()
}

function closeShopPicker() {
  setShopPickerOpen(false)
}

function closeAllPickers() {
  if (typeof closeDRP === 'function') closeDRP()
  closeShopPicker()
}

function toggleShopPicker() {
  const { panel } = shopPickerElements()
  if (!panel) return
  const willOpen = !panel.classList.contains('open')
  if (!willOpen) {
    closeShopPicker()
    return
  }
  if (typeof closeDRP === 'function') closeDRP()
  stagedShops = cloneSelection(selectedShops)
  renderShopPanel()
  setShopPickerOpen(true)
  window.setTimeout(() => document.querySelector('#shopPickerPanel .shop-picker-search')?.focus(), 0)
}

function makeShopCheckbox(checked, label, onChange) {
  const labelEl = document.createElement('label')
  labelEl.className = 'shop-picker-option'
  const checkbox = document.createElement('input')
  checkbox.type = 'checkbox'
  checkbox.checked = checked
  checkbox.addEventListener('change', onChange)
  const text = document.createElement('span')
  text.textContent = label
  labelEl.append(checkbox, text)
  return labelEl
}

function renderShopGroup(group, query) {
  const visibleShops = group.shops.filter(shop => shop.toLocaleLowerCase().includes(query))
  if (!visibleShops.length) return null
  const groupEl = document.createElement('section')
  groupEl.className = 'shop-picker-group'
  const heading = document.createElement('div')
  heading.className = 'shop-picker-group-heading'
  const groupCheckbox = document.createElement('input')
  const groupKeys = visibleShops.map(shop => shopSelectionKey(group.platform, shop))
  const selectedCount = groupKeys.filter(key => stagedShops[key]).length
  groupCheckbox.type = 'checkbox'
  groupCheckbox.checked = selectedCount === groupKeys.length
  groupCheckbox.indeterminate = selectedCount > 0 && selectedCount < groupKeys.length
  groupCheckbox.setAttribute('aria-label', `Chọn tất cả shop ${SHOP_PLATFORM_META[group.platform]?.label || group.platform}`)
  groupCheckbox.addEventListener('change', () => {
    groupKeys.forEach(key => {
      if (groupCheckbox.checked) stagedShops[key] = true
      else delete stagedShops[key]
    })
    renderShopPanel(query)
  })
  const title = document.createElement('strong')
  title.textContent = `${SHOP_PLATFORM_META[group.platform]?.label || group.platform} (${visibleShops.length})`
  heading.append(groupCheckbox, title)
  groupEl.appendChild(heading)

  const options = document.createElement('div')
  options.className = 'shop-picker-options'
  visibleShops.forEach(shop => {
    const key = shopSelectionKey(group.platform, shop)
    options.appendChild(makeShopCheckbox(Boolean(stagedShops[key]), shop, () => {
      if (stagedShops[key]) delete stagedShops[key]
      else stagedShops[key] = true
      renderShopPanel(query)
    }))
  })
  groupEl.appendChild(options)
  return groupEl
}

function renderShopPanel(searchValue = '') {
  const { panel } = shopPickerElements()
  if (!panel) return
  const query = String(searchValue || '').trim().toLocaleLowerCase()
  panel.replaceChildren()

  const header = document.createElement('div')
  header.className = 'shop-picker-header'
  const title = document.createElement('strong')
  title.textContent = 'Chọn shop'
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'shop-picker-close'
  close.textContent = '×'
  close.setAttribute('aria-label', 'Đóng chọn shop')
  close.addEventListener('click', closeShopPicker)
  header.append(title, close)

  const search = document.createElement('input')
  search.type = 'search'
  search.className = 'shop-picker-search'
  search.placeholder = 'Tìm shop'
  search.value = searchValue
  search.setAttribute('aria-label', 'Tìm shop')
  search.addEventListener('input', event => renderShopPanel(event.target.value))

  const allToggle = makeShopCheckbox(allShopsSelected(), `Chọn tất cả (${listShopTreeKeys().length})`, event => {
    stagedShops = event.target.checked
      ? Object.fromEntries(listShopTreeKeys().map(key => [key, true]))
      : {}
    renderShopPanel(searchValue)
  })
  allToggle.classList.add('shop-picker-all-toggle')

  const list = document.createElement('div')
  list.className = 'shop-picker-list'
  let groupCount = 0
  shopTreeData.forEach(group => {
    const groupEl = renderShopGroup(group, query)
    if (!groupEl) return
    groupCount += 1
    list.appendChild(groupEl)
  })
  if (!groupCount) {
    const empty = document.createElement('p')
    empty.className = 'shop-picker-empty'
    empty.textContent = 'Không tìm thấy shop phù hợp.'
    list.appendChild(empty)
  }

  const footer = document.createElement('div')
  footer.className = 'shop-picker-footer'
  const summary = document.createElement('span')
  summary.textContent = selectionLabel(stagedShops)
  const reset = document.createElement('button')
  reset.type = 'button'
  reset.className = 'shop-picker-secondary'
  reset.textContent = 'Tất cả shop'
  reset.addEventListener('click', () => {
    stagedShops = {}
    renderShopPanel(searchValue)
  })
  const apply = document.createElement('button')
  apply.type = 'button'
  apply.className = 'shop-picker-apply'
  apply.textContent = 'Áp dụng'
  apply.addEventListener('click', () => commitShopSelection())
  footer.append(summary, reset, apply)

  panel.append(header, search, allToggle, list, footer)
  if (panel.classList.contains('open')) window.requestAnimationFrame(positionShopPickerPanel)
}

function writeShopFilterInputs() {
  const { platformInput, shopInput } = shopPickerElements()
  if (!platformInput || !shopInput) return
  const keys = selectedShopKeys()
  if (!keys.length || allShopsSelected(selectedShops)) {
    platformInput.value = ''
    shopInput.value = ''
    return
  }
  const platforms = [...new Set(keys.map(key => key.split('::')[0]))]
  platformInput.value = platforms.length === 1 ? platforms[0] : ''
  shopInput.value = keys.map(key => key.split('::')[1]).join(',')
}

function commitShopSelection({ reload = true } = {}) {
  selectedShops = cloneSelection(stagedShops)
  writeShopFilterInputs()
  renderShopTags()
  closeShopPicker()
  return reload && typeof applyFilter === 'function' ? applyFilter() : Promise.resolve()
}

function syncShopFilter() {
  stagedShops = cloneSelection(selectedShops)
  return commitShopSelection()
}

function renderShopTags() {
  const { input, placeholder } = shopPickerElements()
  if (!input || !placeholder) return
  placeholder.textContent = selectionLabel()
  input.title = placeholder.textContent
}

function resetShopPicker() {
  selectedShops = {}
  stagedShops = {}
  writeShopFilterInputs()
  renderShopTags()
  closeShopPicker()
}

function bindShopPicker() {
  const { input, panel } = shopPickerElements()
  if (!input || !panel || input.dataset.shopPickerBound) return
  input.dataset.shopPickerBound = '1'
  input.addEventListener('click', toggleShopPicker)
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeShopPicker()
      input.focus()
    }
  })
  window.addEventListener('resize', positionShopPickerPanel)
  window.addEventListener('scroll', positionShopPickerPanel, true)
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bindShopPicker)
} else {
  bindShopPicker()
}
