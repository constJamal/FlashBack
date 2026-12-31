import { ipcRenderer } from 'electron'

// This isolated preload exposes no bridge to the protected page.
function selector(element: Element): string | null {
  const parts: string[] = []
  let node: Element | null = element
  while (node && parts.length < 20) {
    const tag = node.tagName.toLowerCase()
    if (!/^[a-z][a-z0-9-]*$/.test(tag)) return null
    const siblings = node.parentElement ? [...node.parentElement.children].filter(x => x.tagName === node!.tagName) : [node]
    parts.unshift(tag + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')')
    node = node.parentElement
  }
  return node ? null : parts.join(' > ')
}
window.addEventListener('DOMContentLoaded', () => {
  document.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    const target = event.target.closest('button, a, input, select, [role="button"]') ?? event.target
    const path = selector(target)
    if (!path) return
    if (event.altKey) {
      event.preventDefault(); event.stopImmediatePropagation()
      const text = (target.textContent ?? '').trim().slice(0, 500)
      ipcRenderer.send('flashback-protect:record', { kind: 'success', selector: path, ...(text ? { text } : {}) })
    } else if (!['TEXTAREA', 'SELECT'].includes(target.tagName) &&
      !(target instanceof HTMLInputElement && !['button', 'submit', 'checkbox', 'radio'].includes(target.type))) {
      ipcRenderer.send('flashback-protect:record', { kind: 'click', selector: path })
    }
  }, true)
  document.addEventListener('input', event => {
    const target = event.target
    if (!event.isTrusted || !(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return
    const path = selector(target)
    if (path && target.value.length <= 8192) ipcRenderer.send('flashback-protect:record', { kind: 'input', selector: path, value: target.value })
  }, true)
})
