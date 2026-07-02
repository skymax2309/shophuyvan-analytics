export function getCapabilities() {
  return { channel: 'zalo', send_message: false, mode: 'local_helper_sidecar' }
}

export async function listConversations() {
  return { ok: false, error_code: 'zalo_local_helper_required', error_message: 'Zalo đang đi qua local helper/ZCA sidecar; Chat Worker không tự kéo hội thoại bằng adapter chính thức.' }
}

export async function listMessages() {
  return { ok: false, error_code: 'zalo_local_helper_required', error_message: 'Zalo đang đi qua local helper/ZCA sidecar; Chat Worker không tự kéo tin nhắn bằng adapter chính thức.' }
}

export async function sendMessage() {
  return { ok: false, error_code: 'zalo_local_helper_required', error_message: 'Zalo đang đi qua local helper/ZCA sidecar; Chat Worker không tự gửi bằng adapter chính thức.' }
}

export function normalizeMessage(raw = {}) {
  return { ...raw, channel: 'zalo', source: raw.source || 'zalo_adapter' }
}

export async function fetchAttachments() {
  return { ok: false, error_code: 'zalo_local_helper_required', error_message: 'Attachment Zalo đang đi qua local helper/ZCA sidecar; Chat Worker không tự gọi adapter chính thức.' }
}
