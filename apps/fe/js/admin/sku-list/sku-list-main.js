(() => {
  const render = state => {
    window.SkuListRender.render(state)
    window.SkuListToolbar.sync(state)
  }

  document.addEventListener('DOMContentLoaded', () => {
    window.SkuListToolbar.bind()
    window.SkuListCreateMenu.bind()
    window.SkuListActions.bind()
    window.SkuListState.subscribe(render)
    window.SkuListState.load()
  })
})()
