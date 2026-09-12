import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { writeLine } from './test-output.mjs'

const DEFAULT_BASE = 'https://shophuyvan-analytics.nghiemchihuy.workers.dev'
const DEFAULT_OUT = 'E:\\ShopHuyVan\\runtime\\ui-verification\\ui-core-detector'
const DEFAULT_PROFILE = 'E:\\codex-chrome-profiles\\shophuyvan-test'

const PAGES = {
  ads: '/pages/ads.html',
  promotions: '/pages/promotions.html',
  'admin-products': '/pages/admin-products.html',
  sku: '/pages/sku.html',
  'product-knowledge': '/pages/product-knowledge.html'
}

const VIEWPORTS = [
  { name: 'desktop', width: 1366, height: 900 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'mobile', width: 390, height: 844 }
]

function argValue(name, fallback = '') {
  const marker = `--${name}=`
  const found = process.argv.find(item => item.startsWith(marker))
  return found ? found.slice(marker.length) : fallback
}

function argFlag(name) {
  return process.argv.includes(`--${name}`)
}

function stamp() {
  const now = new Date()
  return now.toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-')
}

function parsePages() {
  const raw = argValue('pages', '')
  if (!raw) return Object.keys(PAGES)
  return raw.split(',').map(item => item.trim()).filter(Boolean)
}

const baseUrl = argValue('base', DEFAULT_BASE).replace(/\/$/, '')
const runStamp = argValue('stamp', stamp())
const outDir = argValue('out', join(DEFAULT_OUT, runStamp))
const headed = argFlag('headed') || process.env.UI_CORE_DETECT_HEADED === '1'
const profileDir = argValue('profile', DEFAULT_PROFILE)
const selectedPages = parsePages()

mkdirSync(outDir, { recursive: true })

function unique(items) {
  return Array.from(new Set(items))
}

function pageUrl(path) {
  const separator = path.includes('?') ? '&' : '?'
  return `${baseUrl}${path}${separator}verify=${encodeURIComponent(runStamp)}`
}

function normalizeFailures(results) {
  const failures = []
  for (const result of results) {
    const audit = result.audit || {}
    if (audit.overflowX) failures.push(`${result.page}/${result.viewport.name}: overflow`)
    for (const item of audit.visibleForbidden || []) {
      failures.push(`${result.page}/${result.viewport.name}: technical-copy ${item.term}`)
    }
    for (const item of audit.whiteBlocks || []) {
      failures.push(`${result.page}/${result.viewport.name}: white-block ${item.selector}`)
    }
    for (const item of audit.badControls || []) {
      failures.push(`${result.page}/${result.viewport.name}: light-control ${item.selector}`)
    }
    for (const item of audit.lowContrast || []) {
      failures.push(`${result.page}/${result.viewport.name}: low-contrast ${item.selector}`)
    }
  }
  return unique(failures)
}

async function createContext() {
  if (headed) {
    return chromium.launchPersistentContext(profileDir, {
      headless: false,
      viewport: null,
      args: ['--disable-dev-shm-usage']
    })
  }
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext()
  context.__browser = browser
  return context
}

async function closeContext(context) {
  const browser = context.__browser
  await context.close()
  if (browser) await browser.close()
}

async function auditPage(page, targetUrl, screenshotPath) {
  await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 60000 })
  await page.waitForTimeout(1200)
  const audit = await page.evaluate(() => {
    const forbidden = [
      { term: 'payload', pattern: /\bpayload\b/i },
      { term: 'endpoint', pattern: /\bendpoint\b/i },
      { term: 'request_id', pattern: /request[\s_-]?id/i },
      { term: 'read-model', pattern: /read[\s-]?model/i },
      { term: 'Core', pattern: /\bCore\b/ },
      { term: 'raw response', pattern: /raw response/i },
      { term: 'JSON', pattern: /\bJSON\b/ },
      { term: '[object Object]', pattern: /\[object Object\]/ },
      { term: 'undefined', pattern: /\bundefined\b/i },
      { term: 'null', pattern: /\bnull\b/i }
    ]

    function parseRgb(value) {
      const match = String(value || '').match(/rgba?\(([^)]+)\)/)
      if (!match) return null
      const parts = match[1].split(',').map(part => Number.parseFloat(part.trim()))
      if (parts.length < 3 || parts.some(part => Number.isNaN(part))) return null
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 }
    }

    function channel(value) {
      const normalized = value / 255
      return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
    }

    function luminance(rgb) {
      if (!rgb) return 0
      return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
    }

    function contrast(fg, bg) {
      const light = Math.max(luminance(fg), luminance(bg))
      const dark = Math.min(luminance(fg), luminance(bg))
      return (light + 0.05) / (dark + 0.05)
    }

    function visible(el) {
      if (!el || !(el instanceof Element)) return false
      const rect = el.getBoundingClientRect()
      if (rect.width < 1 || rect.height < 1) return false
      const style = getComputedStyle(el)
      return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || 1) > 0.05
    }

    function selector(el) {
      if (!el || !(el instanceof Element)) return ''
      if (el.id) return `#${el.id}`
      const cls = Array.from(el.classList || []).slice(0, 3).join('.')
      return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`
    }

    function visibleText(el) {
      return String(el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim()
    }

    function effectiveBg(el) {
      let current = el
      while (current && current instanceof Element) {
        const bg = parseRgb(getComputedStyle(current).backgroundColor)
        if (bg && bg.a > 0.05) return bg
        current = current.parentElement
      }
      return parseRgb(getComputedStyle(document.body).backgroundColor) || { r: 7, g: 19, b: 33, a: 1 }
    }

    function isAllowedLight(el) {
      return Boolean(
        el.closest('[data-allow-light], .shv-account-widget, .shv-account-floating, .toast, .modal, .drawer')
      )
    }

    const bodyText = visibleText(document.body)
    const visibleForbidden = forbidden
      .filter(item => item.pattern.test(bodyText))
      .map(item => ({ term: item.term }))

    const all = Array.from(document.querySelectorAll('body *')).filter(visible)
    const whiteBlocks = []
    const badControls = []
    const lowContrast = []

    for (const el of all) {
      if (isAllowedLight(el)) continue
      const rect = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      const bg = parseRgb(style.backgroundColor)
      const fg = parseRgb(style.color)
      const bgLum = luminance(bg)
      const text = visibleText(el)
      const isLeafText =
        text &&
        Array.from(el.children || []).filter(visible).every(child => !visibleText(child))

      if (
        bg &&
        bg.a > 0.95 &&
        bgLum > 0.88 &&
        rect.width * rect.height > 2200 &&
        !['IMG', 'SVG', 'CANVAS', 'VIDEO'].includes(el.tagName)
      ) {
        whiteBlocks.push({
          selector: selector(el),
          text: text.slice(0, 80),
          bg: style.backgroundColor,
          area: Math.round(rect.width * rect.height)
        })
      }

      if (
        ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(el.tagName) &&
        bg &&
        bg.a > 0.95 &&
        bgLum > 0.88 &&
        rect.width * rect.height > 200
      ) {
        badControls.push({
          selector: selector(el),
          text: text.slice(0, 80) || el.getAttribute('placeholder') || '',
          bg: style.backgroundColor
        })
      }

      if (isLeafText && fg) {
        const bgEffective = effectiveBg(el)
        const ratio = contrast(fg, bgEffective)
        const fontSize = Number.parseFloat(style.fontSize || '14')
        const minRatio = fontSize >= 18 ? 3 : 4.5
        if (ratio < minRatio && !el.matches('[disabled], [aria-disabled="true"]')) {
          lowContrast.push({
            selector: selector(el),
            text: text.slice(0, 80),
            ratio: Number(ratio.toFixed(2)),
            color: style.color,
            bg: `rgb(${Math.round(bgEffective.r)}, ${Math.round(bgEffective.g)}, ${Math.round(bgEffective.b)})`
          })
        }
      }
    }

    const width = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)
    const overflowX = width > window.innerWidth + 2
    return {
      title: document.title,
      h1: document.querySelector('h1')?.innerText?.trim() || '',
      bodyClass: document.body.className,
      cssLoaded: Boolean(document.querySelector('link[href*=".css"]')),
      shell: Boolean(document.querySelector('[data-shell-sidebar]') || document.querySelector('.shv-workspace-shell')),
      width,
      innerWidth: window.innerWidth,
      overflowX,
      visibleForbidden,
      whiteBlocks: whiteBlocks.slice(0, 20),
      badControls: badControls.slice(0, 20),
      lowContrast: lowContrast.slice(0, 30)
    }
  })
  await page.screenshot({ path: screenshotPath, fullPage: true })
  return audit
}

const context = await createContext()
const results = []

try {
  for (const pageName of selectedPages) {
    const path = PAGES[pageName]
    if (!path) throw new Error(`Unknown page: ${pageName}`)
    for (const viewport of VIEWPORTS) {
      const page = await context.newPage()
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      const screenshotPath = join(outDir, `${pageName}-${viewport.name}.png`)
      const targetUrl = pageUrl(path)
      const audit = await auditPage(page, targetUrl, screenshotPath)
      results.push({ page: pageName, path, url: targetUrl, viewport, screenshotPath, audit })
      await page.close()
    }
  }
} finally {
  await closeContext(context)
}

const failures = normalizeFailures(results)
const summary = {
  baseUrl,
  outDir,
  stamp: runStamp,
  headed,
  profileDir: headed ? profileDir : '',
  total: results.length,
  failed: failures,
  results
}

const summaryPath = join(outDir, 'summary.json')
writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
writeLine(JSON.stringify({ summaryPath, total: results.length, failed: failures.length }, null, 2))

if (failures.length) {
  process.exitCode = 1
}
