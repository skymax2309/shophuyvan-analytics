function cleanText(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').trim()
}

export function publicFamilySearchIdFromSyntheticId(id) {
  const cleanId = cleanText(id)
  if (!/^SP-/i.test(cleanId)) return ''
  return cleanId.slice(3).replace(/-[a-z0-9]{5,10}$/i, '').replace(/-/g, ' ').trim()
}

export function publicSkuSearchIdFromSyntheticId(id) {
  const cleanId = cleanText(id)
  if (!/^SKU-/i.test(cleanId)) return ''
  return cleanId.slice(4).replace(/-/g, '_').trim().toUpperCase()
}
