(() => {
  // Loader ADS UI operator. Split files stay ordered because they share window.ShvAdsUI.
  const current = document.currentScript?.getAttribute('src') || '../js/dashboard/ads.js';
  const base = current.replace(/ads\.js(?:\?.*)?$/, 'ads/');
  const version = 'ads-redesign-20260703b';
  const files = [
    'ads-state-core.js',
    'ads-help-content.js',
    'ads-campaign-adjust.js',
    'ads-overview-products.js',
    'ads-settings-rules.js',
    'ads-runtime-actions.js',
    'ads-end-user-ui.js'
  ];
  for (const file of files) {
    document.write('<script src="' + base + file + '?v=' + version + '"><\/script>');
  }
})();
