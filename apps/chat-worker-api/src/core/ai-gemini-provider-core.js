import { cleanText } from './message-normalize.js'
import { getChatSettings, saveChatSettings } from './conversation-core.js'
import { DEFAULT_AI_LEARNING_NOTES, normalizeAiSettings, normalizeGeminiKeys } from './ai-settings-defaults.js'
import { incrementKnowledgeUseCount, listKnowledgeEntries } from './ai-knowledge-core.js'
import { formatAiReplyContext } from './ai-context-core.js'
import { buildAgentInstructionBlock, normalizeChatAiAgentConfig } from './ai-agent-evidence-core.js'
import { formatProductContextForPrompt } from './product-context-core.js'

const GEMINI_TIMEOUT_MS = 10000

function envGeminiKeys(env = {}) {
  return normalizeGeminiKeys([
    env.GEMINI_API_KEYS,
    env.GEMINI_API_KEY,
    env.GOOGLE_GEMINI_API_KEY,
    env.GOOGLE_AI_API_KEY
  ].filter(Boolean).join('\n'))
}

export function geminiKeys(env = {}, settings = {}) {
  return normalizeGeminiKeys([
    ...normalizeGeminiKeys(settings.gemini_api_keys),
    ...envGeminiKeys(env)
  ])
}

function keyOrder(keys = [], cursor = 0) {
  if (!keys.length) return []
  const start = Math.max(Number(cursor) || 0, 0) % keys.length
  return keys.map((_, offset) => {
    const index = (start + offset) % keys.length
    return { key: keys[index], index }
  })
}

export function statusFromGeminiResult(gemini = {}) {
  if (gemini.provider === 'gemini') return 'active'
  if (['chatgpt', 'claude', 'pool_scheduler'].includes(cleanText(gemini.provider))) return 'active'
  if (gemini.error_code === 'gemini_key_missing') return 'unconfigured'
  if (cleanText(gemini.error_code).includes('failed') || cleanText(gemini.error_code).includes('error')) return 'error'
  return 'fallback'
}

export async function buildChatAiProviderPrompt(env, messages = [], settings = {}, conversation = {}, aiContext = {}) {
  const transcript = messages.slice(-12).map(item => {
    const speaker = item.sender_type === 'customer' ? 'Khách' : item.sender_type === 'shop' ? 'Shop' : 'Hệ thống'
    return `${speaker}: ${cleanText(item.text)}`
  }).filter(line => !line.endsWith(':')).join('\n')
  const knowledge = cleanText(settings.ai_learning_notes || settings.knowledge_notes || DEFAULT_AI_LEARNING_NOTES)
  const agentConfig = normalizeChatAiAgentConfig(settings)
  const examples = agentConfig.sources.approved_replies === false
    ? []
    : await listKnowledgeEntries(env, {
      channel: conversation?.channel,
      shop_id: conversation?.shop_id,
      limit: 5
    }).catch(() => [])
  for (const entry of examples) {
    await incrementKnowledgeUseCount(env, entry.id).catch(() => null)
  }
  const exampleText = examples.map(item => [
    `Khách: ${cleanText(item.question)}`,
    `Shop: ${cleanText(item.answer)}`,
    '---'
  ].join('\n')).join('\n')
  return [
    'Bạn là trợ lý CSKH cho Shop Huy Vân. Viết câu trả lời tiếng Việt có dấu, ngắn gọn, lịch sự, không dùng emoji nếu không được yêu cầu.',
    'Luôn tuân thủ chính sách Shopee, Lazada, TikTok Shop: không kéo khách ra ngoài sàn, không xin/gửi số điện thoại, Zalo, Facebook, web, QR, tài khoản ngân hàng, không chửi thề, không spam, không hứa chính sách ngoài sàn.',
    knowledge ? `Kiến thức và luật AI phải học:\n${knowledge}` : '',
    exampleText ? `Ví dụ câu trả lời tốt trước đây:\n${exampleText}` : '',
    'Khi khách hỏi về sản phẩm, chỉ dùng dữ liệu đã lấy từ Product Core, Order Core và Chat Core trong phần ngữ cảnh. Không tự bịa chất liệu, kích thước, công suất, bảo hành, tồn kho, giá, link, video, hình ảnh hoặc ưu đãi nếu ngữ cảnh không có.',
    'Nếu ngữ cảnh chưa đủ dữ liệu sản phẩm thì hỏi rõ sản phẩm/mã đơn hoặc nói shop sẽ kiểm tra lại; không đoán và không nói quá công dụng.',
    buildAgentInstructionBlock(settings, conversation),
    'Không ghi các dòng Nguồn, Căn cứ, Rủi ro hoặc giải thích nội bộ trong nội dung trả lời khách; hệ thống sẽ hiển thị phần đó riêng cho nhân viên.',
    formatAiReplyContext(aiContext),
    formatProductContextForPrompt(aiContext.product_context),
    `Hội thoại gần nhất:\n${transcript || 'Chưa có tin khách.'}`,
    'Chỉ trả về nội dung tin nhắn đề xuất. Nếu thiếu dữ liệu đơn/sản phẩm thì xin mã đơn hoặc nói shop sẽ kiểm tra, không tự bịa.'
  ].filter(Boolean).join('\n\n')
}

async function callGemini(key, model, prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort('gemini_timeout'), GEMINI_TIMEOUT_MS)
  let res
  try {
    res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.35, maxOutputTokens: 1024 }
      })
    })
  } finally {
    clearTimeout(timeout)
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const message = cleanText(data?.error?.message || data?.message || `Gemini HTTP ${res.status}`)
    const error = new Error(message)
    error.status = res.status
    error.code = cleanText(data?.error?.status || data?.error?.code || 'gemini_request_failed')
    throw error
  }
  return cleanText(data.candidates?.[0]?.content?.parts?.map(part => part.text).join('\n'))
}

export async function suggestWithGemini(env, messages = [], settings = {}, conversation = {}, aiContext = {}) {
  if (settings.ai_provider !== 'gemini') return { text: '', provider: 'fallback', key_count: geminiKeys(env, settings).length }
  const keys = geminiKeys(env, settings)
  if (!keys.length) return { text: '', provider: 'fallback', key_count: 0, error_code: 'gemini_key_missing' }
  const model = cleanText(settings.ai_model || env.GEMINI_MODEL || 'gemini-2.5-flash')
  const prompt = await buildChatAiProviderPrompt(env, messages, settings, conversation, aiContext)
  let lastError = null
  for (const candidate of keyOrder(keys, settings.gemini_key_cursor)) {
    try {
      const text = await callGemini(candidate.key, model, prompt)
      await saveChatSettings(env, { gemini_key_cursor: candidate.index + 1 }).catch(() => null)
      return { text, provider: 'gemini', key_count: keys.length, key_index: candidate.index }
    } catch (error) {
      lastError = error
    }
  }
  return {
    text: '',
    provider: 'fallback',
    key_count: keys.length,
    error_code: lastError?.code || 'gemini_all_keys_failed',
    error_message: lastError?.message || 'Tất cả API Gemini đều lỗi.'
  }
}

export async function testGeminiConnection(env, settingsInput = {}) {
  const current = await getChatSettings(env)
  const settings = normalizeAiSettings(current, settingsInput)
  const keys = geminiKeys(env, settings)
  if (!keys.length) {
    await saveChatSettings(env, { ai_status: 'unconfigured' }).catch(() => null)
    return {
      ok: false,
      provider: 'gemini',
      key_count: 0,
      error_code: 'gemini_key_missing',
      error_message: 'Chưa lưu API key Gemini. Nhập 1-5 key, mỗi dòng một key.'
    }
  }
  const model = cleanText(settings.ai_model || env.GEMINI_MODEL || 'gemini-2.5-flash')
  let lastError = null
  for (const candidate of keyOrder(keys, settings.gemini_key_cursor)) {
    try {
      await callGemini(candidate.key, model, 'Trả lời đúng một chữ: OK')
      await saveChatSettings(env, {
        gemini_key_cursor: candidate.index + 1,
        ai_provider: 'gemini',
        ai_status: 'active'
      }).catch(() => null)
      return {
        ok: true,
        provider: 'gemini',
        model,
        key_count: keys.length,
        active_key_position: candidate.index + 1
      }
    } catch (error) {
      lastError = error
    }
  }
  await saveChatSettings(env, { ai_status: 'error' }).catch(() => null)
  return {
    ok: false,
    provider: 'gemini',
    model,
    key_count: keys.length,
    error_code: lastError?.code || 'gemini_all_keys_failed',
    error_message: lastError?.message || 'Tất cả API Gemini đều lỗi.'
  }
}
