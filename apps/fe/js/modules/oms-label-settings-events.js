export function bindLabelModalEvents(modal, ctx) {
  const {
    labelVaultState,
    showToast,
    switchTab,
    loadLabels,
    rowsForStatus,
    currentWarehouseStatus,
    selectRows,
    renderLabelVaultPanel,
    refreshSelectedLabels,
    printLabelsWithOverlay,
    openSelectedLabels,
    cleanOrderIds,
    readTemplateSettingsFromModal,
    normalizeSettings,
    saveTemplateSettings,
    switchTemplatePlatform,
    saveLogoAssetDataUrl,
    updatePreviewFromInputs
  } = ctx;
  if (modal.dataset.bound === '1') return;
  modal.dataset.bound = '1';
  let dragState = null;

  function clampPercent(value) {
    return Math.min(98, Math.max(2, value));
  }

  function fullWidthLayer(layer) {
    return layer === 'content' || layer === 'camera' || layer === 'footer';
  }

  function clampLayerPercent(axis, value, target, frame) {
    const frameSize = axis === 'x' ? frame.width : frame.height;
    const targetSize = axis === 'x' ? target.offsetWidth : target.offsetHeight;
    const half = frameSize ? ((targetSize / frameSize) * 100) / 2 : 2;
    const edge = Math.min(45, Math.max(2, half + 1));
    return Math.min(100 - edge, Math.max(edge, value));
  }

  function dragFieldPrefix(layer) {
    if (layer === 'logo') return 'Logo';
    if (layer === 'content') return 'Content';
    if (layer === 'footer') return 'Footer';
    return 'Camera';
  }

  function setDragInputs(layer, x, y) {
    const prefix = dragFieldPrefix(layer);
    const xInput = modal.querySelector(`#label${prefix}XPercent`);
    const yInput = modal.querySelector(`#label${prefix}YPercent`);
    if (xInput) xInput.value = x.toFixed(2);
    if (yInput) yInput.value = y.toFixed(2);
  }

  function saveDraggedLayer(layer, x, y) {
    const base = readTemplateSettingsFromModal();
    labelVaultState.previewSettings = normalizeSettings({
      ...base,
      [`${layer}XPercent`]: x,
      [`${layer}YPercent`]: y
    });
    setDragInputs(layer, x, y);
  }

  modal.addEventListener('pointerdown', event => {
    const target = event.target.closest('[data-label-drag-layer]');
    if (!target) return;
    const frame = target.closest('.label-real-frame');
    if (!frame) return;
    event.preventDefault();
    const layer = target.dataset.labelDragLayer || 'camera';
    dragState = { layer, target, frame };
    target.classList.add('is-dragging');
    target.setPointerCapture?.(event.pointerId);
  });

  modal.addEventListener('pointermove', event => {
    if (!dragState) return;
    const rect = dragState.frame.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const rawX = clampPercent(((event.clientX - rect.left) / rect.width) * 100);
    const rawY = clampPercent(((event.clientY - rect.top) / rect.height) * 100);
    const x = fullWidthLayer(dragState.layer) ? 50 : clampLayerPercent('x', rawX, dragState.target, rect);
    const y = clampLayerPercent('y', rawY, dragState.target, rect);
    dragState.target.classList.add('is-free');
    if (fullWidthLayer(dragState.layer)) {
      dragState.target.style.left = '6px';
      dragState.target.style.right = '6px';
    } else {
      dragState.target.style.left = `${x.toFixed(2)}%`;
      dragState.target.style.right = 'auto';
    }
    dragState.target.style.top = `${y.toFixed(2)}%`;
    saveDraggedLayer(dragState.layer, x, y);
  });

  function endDrag(event) {
    if (!dragState) return;
    dragState.target.classList.remove('is-dragging');
    dragState.target.releasePointerCapture?.(event.pointerId);
    dragState = null;
  }

  modal.addEventListener('pointerup', endDrag);
  modal.addEventListener('pointercancel', endDrag);

  modal.addEventListener('click', event => {
    const target = event.target.closest('button, a, input, [data-template-section], [data-template-layer], [data-template-row-section], [data-template-toggle-overlay]');
    if (!target) return;

    if (target.matches('[data-label-close]')) {
      modal.classList.remove('open');
      return;
    }
    if (target.matches('[data-label-tab]')) {
      switchTab(target.dataset.labelTab);
      return;
    }
    if (target.matches('[data-label-status-tab]')) {
      const status = target.dataset.labelStatusTab || 'all';
      if (status === 'error') {
        switchTab('errors');
      } else {
        labelVaultState.activeTab = 'warehouse';
        modal.querySelectorAll('.label-vault-tab').forEach(button => {
          button.classList.toggle('active', button.dataset.labelTab === 'warehouse');
        });
        loadLabels(status);
      }
      return;
    }
    if (target.matches('[data-label-reload]')) {
      loadLabels(target.dataset.labelReload || 'all');
      return;
    }
    if (target.matches('[data-label-apply-filter]')) {
      labelVaultState.filters.q = modal.querySelector('#labelVaultSearch')?.value.trim() || '';
      loadLabels(labelVaultState.activeTab === 'errors' ? 'error' : 'all');
      return;
    }
    if (target.matches('[data-label-notice-close]')) {
      target.closest('.label-vault-notice')?.remove();
      return;
    }
    if (target.matches('[data-label-select-page]')) {
      selectRows(rowsForStatus(currentWarehouseStatus()), true);
      return;
    }
    if (target.matches('[data-label-select-errors]')) {
      selectRows(rowsForStatus(currentWarehouseStatus()).filter(row => row.error), true);
      return;
    }
    if (target.matches('[data-label-clear-selected]')) {
      labelVaultState.selected.clear();
      renderLabelVaultPanel();
      return;
    }
    if (target.matches('[data-label-open]')) {
      printLabelsWithOverlay([target.dataset.labelOpen]);
      return;
    }
    if (target.matches('[data-label-refresh]')) {
      target.disabled = true;
      refreshSelectedLabels([target.dataset.labelRefresh])
        .catch(error => showToast(error.message, 5000))
        .finally(() => {
          target.disabled = false;
        });
      return;
    }
    if (target.matches('[data-label-open-selected]')) {
      openSelectedLabels([...labelVaultState.selected]);
      return;
    }
    if (target.matches('[data-label-refresh-selected]')) {
      refreshSelectedLabels([...labelVaultState.selected]);
      return;
    }
    if (target.matches('[data-label-manual-print]')) {
      openSelectedLabels(cleanOrderIds(modal.querySelector('#labelManualOrders')?.value));
      return;
    }
    if (target.matches('[data-label-manual-refresh]')) {
      refreshSelectedLabels(cleanOrderIds(modal.querySelector('#labelManualOrders')?.value));
      return;
    }
    if (target.matches('[data-template-platform]')) {
      switchTemplatePlatform(target.dataset.templatePlatform);
      return;
    }
    if (target.matches('[data-template-toggle-overlay]')) {
      const settings = readTemplateSettingsFromModal();
      settings.overlayEnabled = !(settings.overlayEnabled !== false);
      labelVaultState.previewSettings = normalizeSettings(settings);
      renderLabelVaultPanel();
      showToast(settings.overlayEnabled ? 'Đã bật tuỳ chỉnh tem.' : 'Đã tắt tuỳ chỉnh tem.', 3000);
      return;
    }
    if (target.matches('[data-template-section], [data-template-layer], [data-template-row-section]')) {
      labelVaultState.previewSettings = readTemplateSettingsFromModal();
      labelVaultState.activeTemplateSection = target.dataset.templateSection || target.dataset.templateLayer || target.dataset.templateRowSection || 'watermark';
      renderLabelVaultPanel();
      return;
    }
    if (target.matches('[data-template-variable]')) {
      const variable = target.dataset.templateVariable || '';
      const active = modal.querySelector('textarea:focus, input[type="text"]:focus, input:not([type]):focus');
      if (active) {
        const start = active.selectionStart ?? active.value.length;
        const end = active.selectionEnd ?? active.value.length;
        active.value = `${active.value.slice(0, start)}${variable}${active.value.slice(end)}`;
        active.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        navigator.clipboard?.writeText(variable).catch(() => {});
        showToast(`Đã copy biến ${variable}.`, 3000);
      }
      return;
    }
    if (target.matches('[data-label-clear-logo]')) {
      labelVaultState.previewSettings = { ...readTemplateSettingsFromModal(), logoDataUrl: '' };
      renderLabelVaultPanel();
      return;
    }
    if (target.matches('[data-label-save-template]')) {
      const settings = readTemplateSettingsFromModal();
      labelVaultState.previewSettings = settings;
      saveTemplateSettings(settings);
    }
  });

  modal.addEventListener('input', event => {
    if (event.target.matches('[data-template-input]')) {
      updatePreviewFromInputs();
    }
    if (event.target.matches('#labelVaultSearch')) {
      labelVaultState.filters.q = event.target.value.trim();
    }
  });

  modal.addEventListener('keydown', event => {
    if (event.target.matches('#labelVaultSearch') && event.key === 'Enter') {
      event.preventDefault();
      labelVaultState.filters.q = event.target.value.trim();
      loadLabels(labelVaultState.activeTab === 'errors' ? 'error' : 'all');
    }
    if (event.target.matches('[data-template-row-section]') && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      labelVaultState.previewSettings = readTemplateSettingsFromModal();
      labelVaultState.activeTemplateSection = event.target.dataset.templateRowSection || 'watermark';
      renderLabelVaultPanel();
    }
  });

  modal.addEventListener('change', event => {
    if (event.target.matches('#labelVaultPlatform')) {
      labelVaultState.filters.platform = event.target.value;
      loadLabels(labelVaultState.activeTab === 'errors' ? 'error' : 'all');
    }
    if (event.target.matches('#labelVaultSearch')) {
      labelVaultState.filters.q = event.target.value.trim();
      loadLabels(labelVaultState.activeTab === 'errors' ? 'error' : 'all');
    }
    if (event.target.matches('[data-label-select]')) {
      const id = event.target.dataset.labelSelect;
      if (event.target.checked) labelVaultState.selected.add(id);
      else labelVaultState.selected.delete(id);
      renderLabelVaultPanel();
    }
    if (event.target.matches('[data-label-select-visible]')) {
      selectRows(rowsForStatus(currentWarehouseStatus()), !!event.target.checked);
    }
    if (event.target.matches('#labelLogoFile')) {
      const file = event.target.files?.[0];
      if (!file) return;
      if (file.size > 260 * 1024) {
        showToast('Logo nên dưới 260KB để lưu nhanh trong trình duyệt.', 5000);
        event.target.value = '';
        return;
      }
      const reader = new FileReader();
      reader.onload = async () => {
        const dataUrl = String(reader.result || '');
        const asset = saveLogoAssetDataUrl
          ? await saveLogoAssetDataUrl(dataUrl)
          : { data_url: dataUrl, asset_id: '' };
        labelVaultState.previewSettings = {
          ...readTemplateSettingsFromModal(),
          logoDataUrl: String(asset?.data_url || dataUrl),
          logoAssetId: String(asset?.asset_id || '')
        };
        renderLabelVaultPanel();
      };
      reader.readAsDataURL(file);
    }
  });
}
