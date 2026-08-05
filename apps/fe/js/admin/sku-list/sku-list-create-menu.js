(() => {
  function close() {
    document.getElementById('skuListCreateMenu')?.classList.remove('is-open')
  }

  function bind() {
    const trigger = document.getElementById('skuListCreateButton')
    const menu = document.getElementById('skuListCreateMenu')
    if (!trigger || !menu) return
    trigger.addEventListener('click', () => menu.classList.toggle('is-open'))
    document.addEventListener('click', event => {
      if (!menu.contains(event.target) && !trigger.contains(event.target)) close()
    })
    menu.addEventListener('click', event => {
      const option = event.target.closest('[data-create-option]')
      if (!option) return
      const type = option.dataset.createOption
      if (type === 'manual') location.href = 'product-create.html'
      if (type === 'combo') location.href = 'product-create.html?mode=combo'
      if (type === 'marketplace') location.href = 'admin-products.html#shop-update-products'
    })
  }

  window.SkuListCreateMenu = { bind, close }
})()
