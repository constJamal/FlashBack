import { expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ProjectStructure } from '../../../apps/desktop/src/renderer/src/ProjectStructure'
import type { TreeFile } from '../src/history/tree'

const file = (path: string, kind: TreeFile['kind']): TreeFile => ({ path, kind, size: 12, type: 'txt' })
it('renders recorded hierarchy and preserves excluded and Unicode labels', () => {
  const html = renderToStaticMarkup(createElement(ProjectStructure, {
    files: [file('src/日本語.txt', 'modified'), file('src/private.txt', 'excluded')], selected: null, select: () => {}
  }))
  expect(html).toContain('src folder')
  expect(html).toContain('日本語.txt')
  expect(html).toContain('private.txt excluded')
  expect(html).not.toContain('private.txt deleted')
})
it('bounds rendered project nodes for large histories', () => {
  const files = Array.from({ length: 10000 }, (_, i) => file('src/file' + i + '.txt', 'added'))
  const html = renderToStaticMarkup(createElement(ProjectStructure, { files, selected: null, select: () => {} }))
  expect((html.match(/role="button"/g) ?? []).length).toBe(150)
  expect(html).toContain('Later')
})
it('escapes historical names as text in the structure view', () => {
  const html = renderToStaticMarkup(createElement(ProjectStructure, {
    files: [file('<img src=x onerror=alert(1)>', 'added')], selected: null, select: () => {}
  }))
  expect(html).not.toContain('<img')
  expect(html).toContain('&lt;img')
})
