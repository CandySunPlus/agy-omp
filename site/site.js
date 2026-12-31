// Sweep a family of nested orbits around the terminal prompt.
const coil = document.querySelector('#coil')
for (let i = 0; i < 90; i++) {
  const a = i * Math.PI / 90
  const ellipse = document.createElementNS(coil.namespaceURI, 'ellipse')
  ellipse.setAttribute('rx', 235 + 36 * Math.sin(3 * a))
  ellipse.setAttribute('ry', 89 + 30 * Math.cos(5 * a))
  ellipse.setAttribute('transform', `rotate(${-60 + i * .92}) translate(${39 * Math.sin(4 * a)} 0)`)
  coil.append(ellipse)
}

const copy = document.querySelector('#copy')
let timer
for (const key of ['platform', 'cli', 'view']) {
  const buttons = document.querySelectorAll(`[data-${key}]`)
  for (const button of buttons) {
    button.onclick = () => {
      for (const other of buttons) {
        other.setAttribute('aria-pressed', other === button)
        document.getElementById(other.dataset[key]).hidden = other !== button
      }
      if (key === 'platform') copy.textContent = 'Copy'
    }
  }
}
copy.onclick = async () => {
  const command = document.querySelector('#install pre:not([hidden])')
  try {
    await navigator.clipboard.writeText(command.textContent)
    copy.textContent = 'Copied!'
  } catch {
    window.getSelection().selectAllChildren(command)
    copy.textContent = 'Selected'
  }
  clearTimeout(timer)
  timer = setTimeout(() => copy.textContent = 'Copy', 2200)
}
