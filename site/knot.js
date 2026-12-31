// Keep the selected F composition and its ten-second camera cycle.
const model = document.querySelector('#model')
const stage = model.closest('.stage')
const poster = model.querySelector('img')
const toggle = document.querySelector('#toggle')
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const canvas = document.createElement('canvas')
const mobile = matchMedia('(max-width: 700px)')

let visible = false
let paused = motion.matches
let frame = 0, last = 0, time = 0
let yaw = 0, tilt = 0
let context, loading, view

function label() {
  const zh = document.documentElement.lang.startsWith('zh')
  toggle.querySelector('span').textContent = zh ? (paused ? '播放' : '暂停') : (paused ? 'Play' : 'Pause')
  const svg = toggle.querySelector('svg')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.innerHTML = paused
    ? '<path fill="currentColor" d="M3 1l12 7-12 7z"/>'
    : '<path fill="currentColor" d="M4 2h2v12H4zM10 2h2v12h-2z"/>'
}

function fallback() {
  intersection.disconnect()
  resize.disconnect()
  document.removeEventListener('visibilitychange', sync)
  motion.removeEventListener('change', preference)
  cancelAnimationFrame(frame)
  canvas.remove()
  poster.style.visibility = ''
  toggle.hidden = true
  visible = false
  view?.dispose()
  view = null
}

function animate(now) {
  frame = requestAnimationFrame(animate)
  if (now - last < 32) return
  time = (time + Math.min(.06, (now - last) / 1000)) % 10
  last = now
  view.draw()
}

function sync() {
  cancelAnimationFrame(frame)
  if (!visible || document.hidden) return
  if (!context) {
    context = canvas.getContext('webgl2', { alpha: true, antialias: true })
    if (!context) return fallback()
    canvas.addEventListener('webglcontextlost', fallback, { once: true })
  }
  // Respect reduced motion without downloading Three.js until the user presses Play.
  if (paused) {
    toggle.hidden = false
    return
  }
  if (!view) {
    loading ??= Promise.all([
      import('./vendor/three.module.js'),
      document.fonts.load('640 30px Mono'),
    ]).then(([T]) => {
      if (context.isContextLost()) return
      view = build(T)
      view.resize()
      model.append(canvas)
      poster.style.visibility = 'hidden'
      toggle.hidden = false
      resize.observe(model)
      sync()
    }).catch(fallback)
    return
  }
  last = performance.now()
  frame = requestAnimationFrame(animate)
}

function preference() {
  paused = motion.matches
  yaw = tilt = time = 0
  view?.draw()
  label()
  sync()
}

toggle.addEventListener('click', () => {
  paused = !paused
  label()
  sync()
})
stage.addEventListener('pointermove', event => {
  if (motion.matches || mobile.matches || paused || event.pointerType === 'touch') return
  const box = stage.getBoundingClientRect()
  yaw = .21 * ((event.clientX - box.left) / box.width - .5)
  tilt = .18 * ((event.clientY - box.top) / box.height - .5)
})
stage.addEventListener('pointerleave', () => { yaw = tilt = 0 })
document.addEventListener('languagechange', label)
label()

const resize = new ResizeObserver(() => view?.resize())
const intersection = new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting
  sync()
})
document.addEventListener('visibilitychange', sync)
motion.addEventListener('change', preference)
intersection.observe(model)

function typeMap(T) {
  const sheet = document.createElement('canvas')
  sheet.width = 4096
  sheet.height = 512
  const ctx = sheet.getContext('2d')
  ctx.textBaseline = 'middle'
  ctx.font = '640 30px Mono'
  const rows = [
    '+  /btw   -   /review   +   /fork    /usage    /sessions   ',
    '///    >   +++   /mcp   //   /jobs    /settings   /fork   ',
    '/review   /fork    >    /btw   /review   +   /usage   ',
  ]
  for (let j = 0; j < 16; j++) {
    const text = rows[j % rows.length]
    for (let k = 0; k < 212; k++) {
      const glyph = text[(k + j * 9) % text.length]
      const dot = glyph === ' ' && k % 3 === 0
      ctx.fillStyle = dot ? '#aaa' : '#fff'
      ctx.fillText(dot ? '·' : glyph, k * sheet.width / 212, 32 * (j + .5))
    }
  }
  const map = new T.CanvasTexture(sheet)
  map.wrapS = map.wrapT = T.RepeatWrapping
  map.anisotropy = 4
  return map
}

function build(T) {
  const renderer = new T.WebGLRenderer({ canvas, context, alpha: true, antialias: true })
  renderer.setClearColor(0xffffff, 0)
  renderer.debug.onShaderError = () => { throw new Error('Unable to render knot') }
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(32, 1, .1, 100)
  camera.position.z = 13.3
  const map = typeMap(T)
  const geometry = new T.TorusKnotGeometry(1.76, .59, mobile.matches ? 220 : 360, mobile.matches ? 32 : 56, 2, 3)
  const material = new T.ShaderMaterial({
    uniforms: { typeMap: { value: map } },
    vertexShader: `
      varying vec3 N, V;
      varying vec2 U;
      void main() {
        vec4 pos = modelViewMatrix * vec4(position, 1.);
        N = normalMatrix * normal;
        V = -pos.xyz;
        U = uv;
        gl_Position = projectionMatrix * pos;
      }`,
    fragmentShader: `
      varying vec3 N, V;
      varying vec2 U;
      uniform sampler2D typeMap;
      void main() {
        vec3 n = normalize(N), v = normalize(V), r = reflect(-v, n);
        float nv = clamp(dot(n, v), 0., 1.);
        float diff = clamp(dot(n, normalize(vec3(-.43, .82, .4))) * .48 + .52, 0., 1.);
        float stripe = exp(-pow(abs((r.y - .24*r.x - .45) * 4.), 2.));
        float rim = pow(1. - nv, 3.);
        float edge = exp(-pow(abs((r.x + .15*r.y - .7) * 8.), 2.));
        float b = texture2D(typeMap, U).r;
        float depth = smoothstep(10.7, 15.8, V.z);
        vec3 alloy = mix(vec3(.24, .36, .6), vec3(.92, .965, 1.), diff) + .33*stripe + .22*edge;
        alloy = mix(alloy, vec3(.53, .6, .73), depth * .76);
        float edgeFade = smoothstep(.03, .18, nv);
        vec3 base = vec3(.059, .104, .213) + .12*stripe + .10*edge + .18*depth + .19*rim;
        gl_FragColor = vec4(mix(base, alloy, max(b, .13*pow(diff, 2.)) * edgeFade), 1.);
      }`,
  })
  const knot = new T.Mesh(geometry, material)
  knot.position.y = .15
  scene.add(knot)
  function ease(t) {
    const x = Math.min(1, Math.max(0, t))
    return x*x*x * (10 + x * (-15 + 6*x))
  }
  function draw(force = false) {
    const turn = ease((time - .4) / 4.5) - ease((time - 5.55) / 4.45)
    const x = -.29 + .59*turn + tilt, y = -.29 + 1.08*turn + yaw, z = 1.4 - .44*turn
    // Keep the last frame on screen through the two still portions of the cycle.
    if (!force && knot.rotation.x === x && knot.rotation.y === y && knot.rotation.z === z) return
    knot.rotation.set(x, y, z, 'YXZ')
    renderer.render(scene, camera)
  }
  return {
    draw,
    resize() {
      const { clientWidth: w, clientHeight: h } = model
      if (!w || !h) return
      const ratio = Math.min(devicePixelRatio, 1.5)
      if (camera.aspect === w / h && canvas.width === Math.floor(w * ratio) && canvas.height === Math.floor(h * ratio)) return
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setDrawingBufferSize(w, h, ratio)
      draw(true)
    },
    dispose() {
      geometry.dispose()
      material.dispose()
      map.dispose()
      renderer.dispose()
    },
  }
}
