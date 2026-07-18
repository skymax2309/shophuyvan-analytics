import { loadOrders, loadShopList, switchStatus, switchType, switchPlatform,
           showPickList, resetFilter, debounceLoad, toggleAllCheck, 
           closeModal, copyText, onCheck, openLabelSettings,
           openBotSettings, openManualBotRun, openAdvancedApiFeatures, onPlatformFilterChange, onShopFilterChange,
           refreshOrdersView,
       setPageSize } from '../../oms-dashboard/oms-main.js?v=oms-time-column-20260707b';
import { initOmsCustomerChatActions } from '../../modules/oms-chat-actions.js?v=order-confirm-20260527c';
import { initOmsOrderDetailDrawer } from '../../modules/oms-order-detail-drawer.js?v=oms-order-list-20260718a';
import { initOmsMobileFilterPanel, initOmsToolsSheet } from '../../modules/oms-tools-sheet.js?v=oms-layout-redesign-20260707a';

  // HTML cũ vẫn dùng onclick global, nên giữ alias rõ để nút production không bị gãy.
  Object.assign(window, {
    loadOrders, loadShopList, switchStatus, switchType, switchPlatform,
    showPickList, resetFilter, debounceLoad, toggleAllCheck, 
    closeModal, copyText, onCheck, openLabelSettings, openBotSettings, openManualBotRun,
    openBotSettingsModal: openBotSettings,
    openManualBotRunModal: openManualBotRun,
    openAdvancedApiFeatures, onPlatformFilterChange, onShopFilterChange,
    refreshOrdersView,
    setPageSize
  });

  initOmsCustomerChatActions();
  initOmsOrderDetailDrawer();
  initOmsToolsSheet();
  initOmsMobileFilterPanel();

  const omsSearchInput = document.getElementById('f_search');
  if (omsSearchInput) omsSearchInput.value = '';
  loadShopList();
  loadOrders(1);
