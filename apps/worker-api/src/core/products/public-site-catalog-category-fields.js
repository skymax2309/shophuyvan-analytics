function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

export function publicCategoryFields(input = {}) {
  const categoryId = cleanText(input.category_id || input.category_slug)
  const categoryName = cleanText(input.category_name || input.category)
  return {
    category: categoryName,
    category_id: categoryId,
    category_slug: categoryId
  }
}
