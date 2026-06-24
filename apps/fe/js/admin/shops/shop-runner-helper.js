(function attachShopRunnerHelpers() {
    const SHOP_RUNNER_HELPER_URL = 'http://127.0.0.1:8765';

    window.canCallShopRunnerHelper = function canCallShopRunnerHelper() {
        const host = window.location.hostname || '';
        return host === 'localhost'
            || host === '127.0.0.1'
            || host.endsWith('.workers.dev')
            || host.includes('shophuyvan-analytics');
    };

    window.loadShopRunnerHealth = async function loadShopRunnerHealth() {
        if (!window.canCallShopRunnerHelper()) {
            return { ok: false, error: 'browser_blocks_loopback' };
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        try {
            const response = await fetch(`${SHOP_RUNNER_HELPER_URL}/health?t=${Date.now()}`, {
                cache: 'no-store',
                signal: controller.signal
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                return { ok: false, error: data.error || `local_helper_${response.status}` };
            }
            return data && typeof data === 'object' ? data : { ok: false, error: 'invalid_local_helper_health' };
        } catch (error) {
            return { ok: false, error: error?.name === 'AbortError' ? 'local_helper_timeout' : (error?.message || 'local_helper_unreachable') };
        } finally {
            clearTimeout(timer);
        }
    };

    window.mergeShopRunnerHealth = function mergeShopRunnerHealth(shop, health) {
        const next = { ...shop };
        if (next.order_runner_running_source !== 'local_helper_health') return next;

        next.local_helper_ok = health?.ok ? 1 : 0;
        next.radar_running = health?.radar_running ? 1 : 0;
        next.radar_pid = health?.radar_pid || '';
        next.radar_started_at = health?.radar_started_at || '';
        next.report_worker_running = health?.report_worker_running ? 1 : 0;
        next.report_worker_pid = health?.report_worker_pid || '';
        next.report_worker_started_at = health?.report_worker_started_at || '';
        next.report_worker_log_file = health?.report_worker_log_file || '';
        next.report_worker_error_file = health?.report_worker_error_file || '';
        next.report_worker_autostarted = health?.report_worker_autostarted ? 1 : 0;
        next.report_worker_autostart_error = health?.report_worker_autostart_error || '';
        const tiktokRunner = health?.tiktok_runner || {};
        next.tiktok_runner_state = tiktokRunner.runner_state || tiktokRunner.state || '';
        next.tiktok_runner_paused = tiktokRunner.paused ? 1 : 0;
        next.tiktok_runner_pause_reason = tiktokRunner.pause_reason || '';
        next.tiktok_runner_type = tiktokRunner.runner_type || '';
        next.tiktok_runner_profile_dir = tiktokRunner.chrome_profile || tiktokRunner.profile_dir || '';
        next.tiktok_runner_pid = tiktokRunner.pid || '';
        next.tiktok_runner_browser_pids = Array.isArray(tiktokRunner.browser_pids) ? tiktokRunner.browser_pids.join(', ') : '';
        next.tiktok_runner_started_at = tiktokRunner.started_at || '';
        next.tiktok_runner_last_heartbeat_at = tiktokRunner.heartbeat || tiktokRunner.last_heartbeat_at || '';
        next.tiktok_runner_last_run_at = tiktokRunner.last_run_at || '';
        next.tiktok_runner_current_order_no = tiktokRunner.current_order_no || '';
        next.tiktok_runner_queue_pending = Number(tiktokRunner.queue_pending || 0) || 0;
        next.tiktok_runner_queue_processing = Number(tiktokRunner.queue_processing || 0) || 0;
        next.tiktok_runner_queue_failed = Number(tiktokRunner.queue_failed || 0) || 0;
        next.tiktok_runner_last_error = tiktokRunner.last_error || '';
        next.tiktok_runner_next_retry_at = tiktokRunner.next_retry_at || '';
        next.tiktok_runner_touched_24h = Number(tiktokRunner.touched_24h || 0) || 0;
        next.tiktok_runner_profile_login_required = tiktokRunner.profile_login_required ? 1 : 0;

        if (!health?.ok) {
            next.order_runner_running = '';
            next.order_runner_status = 'helper_unavailable';
            next.order_runner_status_label = 'Khong doc duoc helper local';
            next.order_runner_last_error = `${health?.error || 'Khong doc duoc local helper'}; chua xac minh runner tu dong`;
            return next;
        }

        const type = String(next.order_runner_type || '');
        const platform = String(next.platform || next.Platform || '').toLowerCase();
        if (platform === 'tiktok') {
            const running = Boolean(tiktokRunner.running);
            next.order_runner_running = running ? 1 : 0;
            next.order_runner_pid = tiktokRunner.pid || '';
            next.order_runner_started_at = tiktokRunner.started_at || '';
            next.order_runner_last_error = tiktokRunner.last_error || next.report_worker_autostart_error || '';
            next.order_runner_status = tiktokRunner.paused ? 'paused' : (running ? 'running' : (tiktokRunner.state || 'not_running'));
            next.order_runner_status_label = tiktokRunner.paused
                ? 'Dang tam dung tu dong TikTok'
                : (running ? 'TikTok runner dang chay' : (tiktokRunner.profile_login_required ? 'Can dang nhap TikTok Seller Center cho profile automation' : 'TikTok runner khong chay'));
            return next;
        }
        const useRadar = type.includes('radar');
        const running = useRadar ? Boolean(health.radar_running) : Boolean(health.report_worker_running);
        next.order_runner_running = running ? 1 : 0;
        next.order_runner_pid = useRadar ? (health.radar_pid || '') : (health.report_worker_pid || '');
        next.order_runner_started_at = useRadar ? (health.radar_started_at || '') : (health.report_worker_started_at || '');
        next.order_runner_last_error = next.report_worker_autostart_error || '';
        next.order_runner_status = running ? 'running' : 'not_running';
        next.order_runner_status_label = running
            ? (useRadar ? 'Radar dang chay' : (health.report_worker_autostarted ? 'report_worker vua bat' : 'report_worker dang chay'))
            : 'Chua co runner tu dong';
        return next;
    };

    window.controlTikTokRunner = async function controlTikTokRunner(action) {
        const endpoint = {
            pause: '/tiktok-runner/pause',
            resume: '/tiktok-runner/resume',
            stop: '/tiktok-runner/stop'
        }[action];
        if (!endpoint) return;
        try {
            const payload = { reason: `admin_${action}` };
            if (action === 'resume') {
                payload.allow_run = false;
            }
            const response = await fetch(`${SHOP_RUNNER_HELPER_URL}${endpoint}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                cache: 'no-store'
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || data?.ok === false) throw new Error(data?.error || `local_helper_${response.status}`);
            notifyShopApi(action === 'resume'
                ? 'Da kiem API resume TikTok runner; runner van tam dung cho toi khi duoc cho phep chay that.'
                : 'Da cap nhat TikTok runner.');
            await window.loadShopWarehouses?.();
        } catch (error) {
            notifyShopApi('Khong dieu khien duoc TikTok runner: ' + (error?.message || error), true);
        }
    };

    window.renderShopPlatformTabs = function renderShopPlatformTabs() {
        const wrap = document.getElementById('shop-api-platform-tabs');
        if (!wrap) return;
        const rows = window.__shopApiRows || [];
        const counts = rows.reduce((acc, shop) => {
            const platform = getPlatform(shop);
            acc[platform] = (acc[platform] || 0) + 1;
            acc.all += 1;
            return acc;
        }, { all: 0 });
        const items = [
            { value: '', label: 'Tat ca', count: counts.all || 0 },
            { value: 'shopee', label: 'Shopee', count: counts.shopee || 0 },
            { value: 'lazada', label: 'Lazada', count: counts.lazada || 0 },
            { value: 'tiktok', label: 'TikTok', count: counts.tiktok || 0 }
        ];
        wrap.innerHTML = items.map(item => `
        <button type="button" class="${(window.shopApiPlatform || '') === item.value ? 'active' : ''}" onclick="setShopApiPlatform('${item.value}')">
            ${escapeHtml(item.label)} <span style="color:${item.count ? '#16a34a' : '#94a3b8'}">${item.count}</span>
        </button>
    `).join('');
    };

    window.setShopApiPlatform = function setShopApiPlatform(platform) {
        window.shopApiPlatform = platform || '';
        renderShopWarehouses();
    };
})();
