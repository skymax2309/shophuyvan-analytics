(() => {
  function escapeHtml(text = "") {
    return String(text || "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[char]);
  }

  function normalizeText(value = "") {
    return String(value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }

  function sourceTags(entry = {}) {
    return Array.isArray(entry.source_tags) ? entry.source_tags : [];
  }

  function statusText(status = "") {
    return status === "disabled" ? "Đang tắt" : "Đang dùng";
  }

  function actionText(action = "") {
    return ({
      approved_learning_saved: "Lưu từ câu đã gửi",
      approved_learning_deduplicated: "Bỏ qua bản trùng",
      knowledge_created: "Thêm thủ công",
      knowledge_updated: "Sửa nội dung",
      knowledge_disabled: "Tạm tắt",
      knowledge_enabled: "Bật lại",
      knowledge_deleted: "Xóa",
      learning_candidate_applied: "Đưa vào bộ nhớ trả lời",
      learning_candidate_applied_product_core: "Đưa sang Product Core",
      learning_candidate_rejected: "Bỏ qua hàng chờ",
      learning_candidate_marked_duplicate: "Đánh dấu trùng",
      learning_candidate_requeued: "Đưa lại vào hàng chờ"
    })[action] || action || "Cập nhật";
  }

  function candidateTypeText(type = "") {
    return ({
      product_fact: "Fact sản phẩm",
      chat_learning: "Mẫu trả lời",
      policy_rule: "Luật an toàn"
    })[type] || "Hàng chờ AI học";
  }

  function candidateTypeClass(type = "") {
    if (type === "product_fact") return "ok";
    if (type === "policy_rule") return "warn";
    return "";
  }

  function candidateStatusText(status = "") {
    return ({
      pending_review: "Chờ duyệt",
      duplicate: "Bản trùng",
      rejected: "Đã bỏ qua",
      applied_chat_learning: "Đã đưa vào bộ nhớ",
      applied_product_core: "Đã đưa sang sản phẩm"
    })[status] || "Chờ duyệt";
  }

  function candidateHelpText(entry = {}) {
    if (entry.candidate_type === "chat_learning") {
      return "Có thể duyệt ngay vào bộ nhớ trả lời của Chat.";
    }
    if (entry.candidate_type === "product_fact") {
      return "Fact sản phẩm sẽ tạo một bản nháp trong Product Core để chuẩn hóa kiến thức combo và phụ kiện đi kèm.";
    }
    if (entry.candidate_type === "policy_rule") {
      return "Luật an toàn cần rà tiếp theo lane policy, chưa áp thẳng từ màn này.";
    }
    return "";
  }

  function ensureCandidateSection(runtime) {
    const auditRows = runtime.$("kbAuditRows");
    if (!auditRows) return false;
    if (runtime.$("kbCandidateSection")) return true;
    const section = document.createElement("section");
    section.id = "kbCandidateSection";
    section.innerHTML = `
      <h3 class="settings-subtitle">Hàng chờ duyệt để AI học</h3>
      <p class="settings-note">Danh sách này là nơi duyệt lại tri thức học từ câu đã gửi thật. Chỉ lane Chat Learning mới được đưa thẳng vào bộ nhớ trả lời ở pass này.</p>
      <div id="kbCandidateSummary" class="chips settings-spaced"></div>
      <div id="kbCandidateRows" class="settings-kb-list"></div>
    `;
    const auditTitle = auditRows.previousElementSibling;
    auditRows.parentNode.insertBefore(section, auditTitle || auditRows);
    return true;
  }

  function bindCandidateEvents(runtime) {
    const rows = runtime.$("kbCandidateRows");
    if (!rows || rows.dataset.bound === "1") return;
    rows.onclick = (event) => handleKnowledgeClick(runtime, event);
    rows.onpointerup = (event) => handleKnowledgeClick(runtime, event);
    rows.dataset.bound = "1";
  }

  function renderCandidateQueue(runtime) {
    if (!ensureCandidateSection(runtime)) return;
    const { setHtml, state, fmtTime } = runtime;
    const entries = Array.isArray(state.learningCandidates) ? state.learningCandidates : [];
    const productFacts = entries.filter((entry) => entry.candidate_type === "product_fact").length;
    const chatLearning = entries.filter((entry) => entry.candidate_type === "chat_learning").length;
    const policyRules = entries.filter((entry) => entry.candidate_type === "policy_rule").length;
    setHtml(
      "kbCandidateSummary",
      [
        `<span class="badge warn">Chờ duyệt ${entries.length}</span>`,
        `<span class="badge ok">Fact sản phẩm ${productFacts}</span>`,
        `<span class="badge">Mẫu trả lời ${chatLearning}</span>`,
        `<span class="badge">Luật an toàn ${policyRules}</span>`
      ].join("")
    );
    setHtml(
      "kbCandidateRows",
      entries.length
        ? entries.map((entry) => `
          <article class="settings-kb-item">
            <div class="settings-kb-main">
              <div class="settings-kb-line">
                <span class="badge warn">${candidateStatusText(entry.status)}</span>
                <span class="badge ${candidateTypeClass(entry.candidate_type)}">${candidateTypeText(entry.candidate_type)}</span>
                ${entry.channel ? `<span class="badge">${escapeHtml(entry.channel)}</span>` : ""}
              </div>
              <h3>${escapeHtml(entry.question || "Chưa có câu hỏi")}</h3>
              <p>${escapeHtml(entry.answer || "Chưa có nội dung trả lời")}</p>
              <div class="settings-kb-meta">
                ${entry.shop_id ? `<span>Shop ${escapeHtml(entry.shop_id)}</span>` : ""}
                ${entry.sku ? `<span>SKU ${escapeHtml(entry.sku)}</span>` : ""}
                ${entry.product_key && !entry.sku ? `<span>Mã sản phẩm ${escapeHtml(entry.product_key)}</span>` : ""}
                <span>Vào hàng chờ lúc ${fmtTime(entry.created_at)}</span>
              </div>
              ${candidateHelpText(entry) ? `<div class="settings-kb-meta"><span>${escapeHtml(candidateHelpText(entry))}</span></div>` : ""}
            </div>
            <div class="settings-kb-actions">
              ${entry.candidate_type === "chat_learning"
                ? `<button class="btn primary" data-candidate-id="${escapeHtml(entry.id)}" data-candidate-action="apply_chat_learning">Duyệt học</button>`
                : entry.candidate_type === "product_fact"
                  ? `<button class="btn primary" data-candidate-id="${escapeHtml(entry.id)}" data-candidate-action="apply_product_core">Đưa sang Product</button>`
                  : ""}
              <button class="btn" data-candidate-id="${escapeHtml(entry.id)}" data-candidate-action="mark_duplicate">Đánh dấu trùng</button>
              <button class="btn danger" data-candidate-id="${escapeHtml(entry.id)}" data-candidate-action="reject">Bỏ qua</button>
            </div>
          </article>
        `).join("")
        : `<div class="settings-empty">Chưa có mục nào đang chờ duyệt để AI học.</div>`
    );
    bindCandidateEvents(runtime);
  }

  function entryMatches(entry, search, status) {
    if (status && (entry.status || "active") !== status) return false;
    if (!search) return true;
    const haystack = normalizeText([
      entry.question,
      entry.answer,
      entry.intent,
      entry.channel,
      entry.shop_id,
      sourceTags(entry).join(" ")
    ].join(" "));
    return haystack.includes(search);
  }

  function filteredEntries(runtime) {
    const { $, state } = runtime;
    const search = normalizeText($("kbSearch")?.value || "");
    const status = $("kbStatusFilter")?.value || "";
    return (state.knowledge || []).filter((entry) => entryMatches(entry, search, status));
  }

  function renderSummary(runtime, entries) {
    const { setHtml, state } = runtime;
    const all = state.knowledge || [];
    const active = all.filter((entry) => (entry.status || "active") !== "disabled").length;
    const disabled = all.filter((entry) => entry.status === "disabled").length;
    const pending = Array.isArray(state.learningCandidates) ? state.learningCandidates.length : 0;
    setHtml(
      "kbSummary",
      [
        `<span class="badge ok">Đang dùng ${active}</span>`,
        `<span class="badge warn">Đang tắt ${disabled}</span>`,
        `<span class="badge warn">Chờ duyệt ${pending}</span>`,
        `<span class="badge">Đang xem ${entries.length}</span>`
      ].join("")
    );
  }

  function renderKnowledge(runtime) {
    const { setHtml, state } = runtime;
    const entries = filteredEntries(runtime);
    renderSummary(runtime, entries);
    setHtml(
      "kbRows",
      entries.length
        ? entries.map((entry) => {
          const status = entry.status || "active";
          const pendingDelete = state.pendingDeleteKb === entry.id;
          return `
            <article class="settings-kb-item ${status === "disabled" ? "is-disabled" : ""}">
              <div class="settings-kb-main">
                <div class="settings-kb-line">
                  <span class="badge ${status === "disabled" ? "warn" : "ok"}">${statusText(status)}</span>
                  ${entry.intent ? `<span class="badge">${escapeHtml(entry.intent)}</span>` : ""}
                  ${entry.channel ? `<span class="badge">${escapeHtml(entry.channel)}</span>` : `<span class="badge">Dùng chung</span>`}
                </div>
                <h3>${escapeHtml(entry.question || "Chưa có câu hỏi")}</h3>
                <p>${escapeHtml(entry.answer || "Chưa có câu trả lời")}</p>
                <div class="settings-kb-meta">
                  <span>Dùng ${Number(entry.use_count || 0) || 0} lần</span>
                  ${entry.shop_id ? `<span>Shop ${escapeHtml(entry.shop_id)}</span>` : ""}
                  ${sourceTags(entry).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}
                  ${entry.pii_redacted_count ? `<span>Đã ẩn ${Number(entry.pii_redacted_count)} dữ liệu riêng</span>` : ""}
                </div>
              </div>
              <div class="settings-kb-actions">
                <button class="btn" data-kb-edit="${escapeHtml(entry.id)}">Sửa</button>
                <button class="btn" data-kb-toggle="${escapeHtml(entry.id)}" data-kb-status="${status === "disabled" ? "active" : "disabled"}">${status === "disabled" ? "Bật lại" : "Tạm tắt"}</button>
                ${
                  pendingDelete
                    ? `<button class="btn danger" data-kb-confirm-delete="${escapeHtml(entry.id)}">Xóa thật</button>`
                    : `<button class="btn danger" data-kb-delete="${escapeHtml(entry.id)}">Xóa</button>`
                }
              </div>
            </article>
          `;
        }).join("")
        : `<div class="settings-empty">Chưa có câu trả lời phù hợp bộ lọc.</div>`
    );
    renderCandidateQueue(runtime);
    renderAudit(runtime);
  }

  function renderAudit(runtime) {
    const { setHtml, state, fmtTime } = runtime;
    const rows = (state.learningAudit || []).slice(0, 12);
    setHtml(
      "kbAuditRows",
      rows.length
        ? rows.map((row) => `
          <div class="settings-audit-item">
            <div><b>${escapeHtml(actionText(row.action))}</b><span>${escapeHtml(row.actor || "operator")} · ${escapeHtml(row.channel || "chung")} · ${fmtTime(row.created_at)}</span></div>
            <p>${escapeHtml(row.question_preview || "")}</p>
          </div>
        `).join("")
        : `<div class="settings-empty">Chưa có lịch sử học AI.</div>`
    );
  }

  function resetForm(runtime) {
    const { $ } = runtime;
    $("kbEditingId").value = "";
    $("kbQuestion").value = "";
    $("kbAnswer").value = "";
    $("kbChannel").value = "";
    $("kbShopId").value = "";
    $("kbFormTitle").textContent = "Thêm câu trả lời tốt";
    $("kbCancelEditBtn").hidden = true;
  }

  async function addKnowledge(runtime) {
    const { $, api, toast, withPending, loadAll } = runtime;
    const button = $("addKbBtn");
    return withPending(button, async () => {
      const editingId = $("kbEditingId").value;
      const payload = {
        question: $("kbQuestion").value,
        answer: $("kbAnswer").value,
        channel: $("kbChannel").value,
        shop_id: $("kbShopId").value,
        source: "manual",
        approved_by: "operator"
      };
      if (editingId) {
        await api(`/api/chat/ai/knowledge/${encodeURIComponent(editingId)}`, {
          method: "PATCH",
          body: JSON.stringify(payload)
        });
      } else {
        await api("/api/chat/ai/knowledge", {
          method: "POST",
          body: JSON.stringify(payload)
        });
      }
      resetForm(runtime);
      toast(editingId ? "Đã lưu thay đổi bộ nhớ AI" : "Đã thêm vào bộ nhớ AI");
      await loadAll();
    });
  }

  async function handleCandidateAction(runtime, event, candidateId, action) {
    const { api, toast, withPending, loadAll } = runtime;
    await withPending(event.target, async () => {
      await api(`/api/chat/ai/learning-candidates/${encodeURIComponent(candidateId)}/review`, {
        method: "POST",
        body: JSON.stringify({
          action,
          reviewed_by: "operator"
        })
      });
      const message = action === "apply_chat_learning"
        ? "Đã đưa câu này vào bộ nhớ trả lời"
        : action === "apply_product_core"
          ? "Đã tạo fact nháp bên Product Core"
        : action === "mark_duplicate"
          ? "Đã đánh dấu bản trùng"
          : action === "requeue"
            ? "Đã đưa lại vào hàng chờ"
            : "Đã bỏ qua mục này";
      toast(message);
      await loadAll();
    });
    return true;
  }

  async function handleKnowledgeClick(runtime, event) {
    const { $, state, api, toast, withPending, loadAll } = runtime;
    const editId = event.target.dataset.kbEdit;
    const toggleId = event.target.dataset.kbToggle;
    const deleteId = event.target.dataset.kbDelete;
    const confirmDeleteId = event.target.dataset.kbConfirmDelete;
    const candidateId = event.target.dataset.candidateId;
    const candidateAction = event.target.dataset.candidateAction;
    if (editId || toggleId || deleteId || confirmDeleteId || (candidateId && candidateAction)) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (candidateId && candidateAction) {
      return handleCandidateAction(runtime, event, candidateId, candidateAction);
    }
    if (editId) {
      const entry = (state.knowledge || []).find((item) => item.id === editId);
      if (!entry) return true;
      $("kbEditingId").value = entry.id;
      $("kbQuestion").value = entry.question || "";
      $("kbAnswer").value = entry.answer || "";
      $("kbChannel").value = entry.channel || "";
      $("kbShopId").value = entry.shop_id || "";
      $("kbFormTitle").textContent = "Sửa câu trả lời đã duyệt";
      $("kbCancelEditBtn").hidden = false;
      $("kbQuestion").focus();
      return true;
    }

    if (toggleId) {
      const status = event.target.dataset.kbStatus || "active";
      await withPending(event.target, async () => {
        await api(`/api/chat/ai/knowledge/${encodeURIComponent(toggleId)}`, {
          method: "PATCH",
          body: JSON.stringify({ status, approved_by: "operator" })
        });
        toast(status === "disabled" ? "Đã tắt mục học này" : "Đã bật lại mục học này");
        await loadAll();
      });
      return true;
    }

    if (deleteId) {
      state.pendingDeleteKb = deleteId;
      renderKnowledge(runtime);
      return true;
    }

    if (confirmDeleteId) {
      await withPending(event.target, async () => {
        await api(`/api/chat/ai/knowledge/${encodeURIComponent(confirmDeleteId)}`, { method: "DELETE" });
        state.pendingDeleteKb = "";
        toast("Đã xóa mục học AI");
        await loadAll();
      });
      return true;
    }
    return false;
  }

  window.ShopHuyVanChatKnowledgeSettings = {
    addKnowledge,
    handleKnowledgeClick,
    renderKnowledge,
    resetForm
  };
})();
