# ShopHuyVan Changelog

## 2026-06-12 - WhatsApp local autostart and manual launcher

- Fixed the encoded-space launcher path that prevented the WhatsApp sidecar from starting with Windows.
- Added the per-user `shophuyvan-whatsapp://start` Windows protocol and a manual start button in Chat settings.
- Added a compact profile frame showing the WhatsApp profile root and seven phone-number folders.
- Deployed static Worker version `5a900049-fbde-4d7e-8075-7dd95fadb050` and verified desktop, tablet, and mobile layouts.

## 2026-06-12 - WhatsApp profile folders normalized by phone number

- Replaced the `LocalAuth` folder convention `session-<account>` with direct phone-number profile folders.
- Added startup migration with collision protection and rollback-friendly legacy quarantine.
- Prevented the obsolete `shophuyvan-whatsapp` default profile from being recreated.

## 2026-06-12 - Consolidated project documentation by feature

- Added `docs/README.md` as the single documentation entry point.
- Consolidated Core/Warehouse, Marketplace API, Chat/CSKH, UI/UX, Automation, Facebook CRM, and repository operations into one document per feature.
- Consolidated completed cleanup and handoff history into archive files.
- Moved machine-readable contracts and generated reports into dedicated folders.

## 2026-06-11 - WhatsApp phone-first identity and send action

- The local WhatsApp sidecar now exposes `phone_number` and `display_name` from the real logged-in WhatsApp account, so Chat settings shows the phone number as the primary account label.
- Added `POST /api/send-message` on the local sidecar with validation and a strict success rule: the request is only marked successful when WhatsApp Web returns a real `platform_message_id`.
- Added a direct send form to Chat settings so operators can send a WhatsApp message from the same settings screen after the local account is ready.
- Deployed static Worker version `a0d5776d-0a0a-43aa-b572-08db3fcc80fe` and verified the production settings page on desktop, tablet, and mobile.
- Added non-destructive stop behavior for WhatsApp local sessions: `stop` keeps `LocalAuth` session, `logout` wipes it, and sidecar startup now auto-loads all stored `session-*` profiles.
- Updated production settings UI so operators now see separate actions `Tắt tạm giữ phiên` and `Đăng xuất xoá phiên`.

## 2026-06-11 - WhatsApp settings production deploy

- Cleaned the worktree by stashing unrelated dirty changes before deploy, then restored only WhatsApp/settings scope.
- Deployed Chat Worker version `516b3eda-a067-4f9e-80f7-afcb4b184786` and static Worker version `8f36d6a0-7c3b-4e19-853d-6fb762f12030`.
- Connected the local WhatsApp sidecar with the existing browser-helper secret in local `.env.local`; production settings can read the sidecar after browser Local Network Access permission is granted.

## 2026-06-11 - WhatsApp settings in Chat settings page

- Added a WhatsApp connection card to `settings.html` under `Kênh chat` so operators can see local status, add another account, open QR login, refresh state, and open the local manager from Chat settings.
- Added `apps/fe/js/dashboard/chat-settings-whatsapp.js` as a separate module to keep the existing settings controller under the 30KB file limit.
- Added CORS/private-network headers to `E:\tool whatsapp\server.js` so the settings page can call the local WhatsApp sidecar at `127.0.0.1:8796`.

## 2026-06-11 - WhatsApp browser-helper bridge scaffold

- Added Chat Core support for channel `whatsapp` as `shop_chat_mode=browser_helper`, `send_capability=none`, `sync_capability=browser_helper`.
- Added browser-helper send queue polling so local sidecars can send queued messages and push readback with `platform_message_id`.
- Added local sidecar scaffold at `E:\tool whatsapp` using `whatsapp-web.js`; it runs headful, stores session under the automation profile root, and does not use WhatsApp Cloud API.
- Updated `AGENTS.md` to require reading `C:\Users\Admin\Downloads\CODEX_AGENT_RULES.md` before each processing session.
