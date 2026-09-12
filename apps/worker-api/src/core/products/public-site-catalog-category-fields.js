function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

const ELECTRICAL_CATEGORY_ID = 'dien-gia-dung'
const ELECTRICAL_CATEGORY_NAME = 'Điện gia dụng'
// Match only a real powered item/component. Generic mentions such as "dây
// điện", "điều hòa" or "thiết bị điện" are deliberately excluded because
// they also occur in wall clips, door seals and protective covers.
const ELECTRICAL_PRODUCT_TERMS = /\b(?:den led|den ngu|den cam bien|den pin|den hoc|den trang tri|den chieu sang|dui den|o cam|phich cam|cong tac|pin sac|mach dieu khien|bo mach|dau noi day dien|nhong dao dien|may hut chan khong|remote|modem|router)\b|(?:dieu khien).{0,24}\bquat\b|\bquat\b.{0,24}(?:dieu khien|dien)\b/i
const NON_ELECTRICAL_PRODUCT_TERMS = /\b(?:ke de do|ke dan|ke treo|ke nha tam|ke nha bep|kep|nep|moc|boc|tam phu|tam loc|ron|gioang|bang keo|bang dan|mieng dan|dung cu co dinh|gia do|chai xit|loi loc|thuoc|vien tha|ngan chia|tui|keo chong tham)\b/i

function normalizeForMatch(value) {
  return cleanText(value)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLocaleLowerCase('vi')
}

function isElectricalProduct(input, categoryId, categoryName) {
  const sourceText = [
    input.id,
    input.sku,
    input.name,
    input.title,
    input.product_name,
    input.catalog_product_name,
    input.variation_product_name,
    input.product_sku,
    input.platform_sku,
    categoryName
  ].map(normalizeForMatch).filter(Boolean).join(' ')
  if (NON_ELECTRICAL_PRODUCT_TERMS.test(sourceText)) return false
  return ELECTRICAL_PRODUCT_TERMS.test(sourceText)
}

export function publicCategoryFields(input = {}) {
  const categoryId = cleanText(input.category_id || input.category_slug)
  const categoryName = cleanText(input.category_name || input.category)
  if (isElectricalProduct(input, categoryId, categoryName)) {
    return {
      category: ELECTRICAL_CATEGORY_NAME,
      category_id: ELECTRICAL_CATEGORY_ID,
      category_slug: ELECTRICAL_CATEGORY_ID
    }
  }
  return {
    category: categoryName,
    category_id: categoryId,
    category_slug: categoryId
  }
}
