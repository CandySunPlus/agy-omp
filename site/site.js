const page = document.documentElement
const language = document.querySelector('#language')
const copy = document.querySelector('#copy')
const gallery = document.querySelector('dialog')
const repo = 'https://github.com/CandySunPlus/agy-omp'
const chinese = () => page.lang === 'zh-CN'
let timer

function setLanguage(zh) {
  page.lang = zh ? 'zh-CN' : 'en'
  language.lang = zh ? 'en' : 'zh-CN'
  document.title = zh ? 'agy-omp — 在 Tern 里使用 Antigravity' : 'agy-omp — Antigravity in Tern'
  for (const el of document.querySelectorAll('[data-zh]')) {
    el.dataset.en ??= el.textContent
    el.textContent = zh ? el.dataset.zh : el.dataset.en
  }
  for (const el of document.querySelectorAll('h1, .cli pre')) el.hidden = el.lang !== page.lang
  for (const link of document.querySelectorAll('[data-doc]')) {
    link.dataset.original ??= link.href
    link.href = zh ? repo + '/blob/' + link.dataset.doc : link.dataset.original
  }
  for (const img of document.querySelectorAll('[data-alt]')) {
    img.dataset.original ??= img.alt
    img.alt = zh ? img.dataset.alt : img.dataset.original
  }
  const usageImage = zh ? 'media/tool-usage-zh.png' : 'media/tool-usage-en.png'
  document.querySelector('#usage img').src = usageImage
  document.querySelector('#usage a').href = usageImage
  document.dispatchEvent(new Event('languagechange'))
}

const url = new URL(location.href)
let initial = url.searchParams.get('lang')
try { initial ??= localStorage.getItem('agy-language') } catch {}
setLanguage((initial || navigator.language).startsWith('zh'))
language.onclick = () => {
  setLanguage(!chinese())
  url.hash = location.hash
  url.searchParams.set('lang', chinese() ? 'zh' : 'en')
  history.replaceState(null, '', url)
  try { localStorage.setItem('agy-language', page.lang) } catch {}
}

document.querySelector('#gallery').onclick = () => gallery.showModal()
for (const key of ['platform', 'cli', 'view', 'demo']) {
  const buttons = document.querySelectorAll('[data-' + key + ']')
  for (const button of buttons) {
    button.setAttribute('aria-controls', button.dataset[key])
    button.onclick = () => {
      for (const other of buttons) {
        other.setAttribute('aria-pressed', other === button)
        const panel = document.getElementById(other.dataset[key])
        panel.hidden = other !== button
        if (panel.hidden) stopDemo(panel.querySelector('video'))
      }
      if (key === 'platform') resetCopy()
      if (key === 'demo') playDemo()
    }
  }
}

function resetCopy() {
  clearTimeout(timer)
  copy.textContent = chinese() ? '复制' : 'Copy'
}
copy.onclick = async () => {
  const command = document.querySelector('#install pre:not([hidden])')
  try {
    await navigator.clipboard.writeText(command.textContent)
    copy.textContent = chinese() ? '已复制' : 'Copied'
  } catch {
    window.getSelection().selectAllChildren(command)
    copy.textContent = chinese() ? '已选中' : 'Selected'
  }
  clearTimeout(timer)
  timer = setTimeout(resetCopy, 2200)
}

// Only the active clip plays, and only while the demo is in view.
const demos = document.querySelector('#demos')
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
let inView = false
const manualPauses = new Set()
for (const video of demos.querySelectorAll('video')) {
  video.addEventListener('pause', () => {
    if (inView && !document.hidden && !video.closest('figure').hidden) manualPauses.add(video)
  })
  video.addEventListener('play', () => manualPauses.delete(video))
}
function stopDemo(video) {
  if (video && !video.paused) video.pause()
}
function playDemo() {
  const video = demos.querySelector('figure:not([hidden]) video')
  if (!video) return
  if (!inView || document.hidden) {
    stopDemo(video)
  } else if (!reduced.matches && !navigator.connection?.saveData && !manualPauses.has(video)) {
    video.play().catch(() => {}) // Native controls remain available.
  }
}
new IntersectionObserver(([entry]) => {
  inView = entry.intersectionRatio >= 0.35
  playDemo()
}, { threshold: 0.35 }).observe(demos)
document.addEventListener('visibilitychange', playDemo)
reduced.addEventListener('change', () => {
  if (reduced.matches) stopDemo(demos.querySelector('figure:not([hidden]) video'))
})
