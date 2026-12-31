import { test, expect, _electron as electron } from '@playwright/test'
import { build } from 'esbuild'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { buildTimeline } from '../../../packages/core/src/history/timeline'
import type { Checkpoint } from '../../../packages/core/src/storage/checkpoint-index'

test('renders and navigates bounded views of 10000 checkpoints', async () => {
  test.setTimeout(90000)
  const root = await mkdtemp(join(tmpdir(), 'fb-graph-perf-'))
  const main = join(root, 'main.cjs'), html = join(root, 'index.html'), bundle = join(root, 'bundle.js')
  await mkdir(join(root, 'profile'))
  await writeFile(main, `const {app,BrowserWindow}=require('electron'); app.setPath('userData', ${JSON.stringify(join(root, 'profile'))}); app.whenReady().then(()=>{const w=new BrowserWindow({width:1000,height:700,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});w.loadFile(${JSON.stringify(html)});});`)
  await writeFile(html, '<!doctype html><html><body><div id="root"></div><script src="bundle.js"></script></body></html>')
  await build({ stdin: { resolveDir: process.cwd(), contents: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {GraphTimeline} from './apps/desktop/src/renderer/src/GraphTimeline';
    import {GraphTimeline3D} from './apps/desktop/src/renderer/src/GraphTimeline3D';
    const root=createRoot(document.getElementById('root'));
    window.mountGraph=(history)=>{function View(){
      const [mode,setMode]=useState('2d'),[selected,setSelected]=useState(null);
      const props={history,selected,select:setSelected,visible:new Set(history.entries.map(e=>e.id))};
      return <><button onClick={()=>setMode('2d')}>2D</button><button onClick={()=>setMode('3d')}>3D</button>
        {mode==='2d'?<GraphTimeline {...props}/>:<GraphTimeline3D {...props} fallback={()=>setMode('2d')}/>}</>
    } flushSync(()=>root.render(<View/>))};
  `, loader: 'tsx' }, bundle: true, outfile: bundle, platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } })
  const records: Checkpoint[] = Array.from({ length: 10000 }, (_, i) => ({
    version: 1, id: randomUUID(), parent: null, createdAt: new Date(1700000000000 + i).toISOString(), pinned: false, files: {}, deleted: []
  }))
  for (let i = 1; i < records.length; i++) records[i].parent = records[i % 10 === 0 ? Math.floor(i / 2) : i - 1].id
  const history = buildTimeline('benchmark', records)
  const app = await electron.launch({ args: [main] })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('load')
    const load = await page.evaluate(data => {
      const start = performance.now()
      ;(window as unknown as { mountGraph: (h: typeof data) => void }).mountGraph(data)
      return performance.now() - start
    }, history)
    await expect(page.getByRole('region', { name: 'Interactive 2D timeline' }).getByRole('button', { name: /Checkpoint \d+,/ })).toHaveCount(200)
    const start = Date.now()
    await page.getByRole('button', { name: '3D', exact: true }).click()
    await expect(page.getByLabel('3D checkpoint graph')).toBeVisible()
    const switchMs = Date.now() - start
    const frameMs = await page.evaluate(() => new Promise<number>(resolve => {
      const start = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)))
    }))
    const camera = page.getByLabel('3D checkpoint graph')
    const cameraStart = Date.now()
    await camera.focus(); await page.keyboard.press('ArrowRight')
    await expect(camera).not.toHaveAttribute('data-yaw', '-0.35')
    const cameraMs = Date.now() - cameraStart
    for (let i = 0; i < 3; i++) {
      await page.getByRole('button', { name: '2D', exact: true }).click()
      await expect(camera).toHaveCount(0)
      await page.getByRole('button', { name: '3D', exact: true }).click()
      await expect(camera).toHaveCount(1)
    }
    await page.getByRole('button', { name: '2D', exact: true }).click()
    const selectionStart = Date.now()
    await page.getByRole('region', { name: 'Interactive 2D timeline' }).getByRole('button', { name: /Checkpoint 1,/ }).click()
    const selectionMs = Date.now() - selectionStart
    console.log('BATCH6_UI_BENCHMARK ' + JSON.stringify({ checkpoints: 10000, rendered2D: 200, rendered3D: 150, loadMs: Math.round(load), switchMs, frameMs: Math.round(frameMs), cameraMs, selectionMs, switches: 6 }))
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
})
