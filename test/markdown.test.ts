// Renders the web UI's Markdown component the way the browser build does, through Vite, so the
// tests see what a reader's browser would be told to load.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createElement, type ComponentType, type Context } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type ViteDevServer } from 'vite'

describe('markdown written by other people', () => {
  let vite: ViteDevServer
  let render: (text: string) => string
  let renderInCard: (text: string) => string

  before(async () => {
    // The app's modules read browser globals when they load (language, theme, popstate, a style
    // element for toasts). None of that matters to what Markdown renders, so one object that
    // answers every property and call with itself stands in for all of them.
    const anything: unknown = new Proxy(function () {}, { get: (_t, key) => (key === Symbol.toPrimitive ? () => '' : anything), apply: () => anything })
    Object.assign(globalThis, {
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      document: anything,
      window: anything,
      matchMedia: anything,
    })
    vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'silent' })
    const mod = (await vite.ssrLoadModule('/src/board/Markdown.tsx')) as {
      Markdown: ComponentType<{ text: string }>
      ViewImage: Context<((src: string) => void) | null>
    }
    render = (text) => renderToStaticMarkup(createElement(mod.Markdown, { text }))
    renderInCard = (text) => renderToStaticMarkup(createElement(mod.ViewImage.Provider, { value: () => {} }, createElement(mod.Markdown, { text })))
  })
  after(() => vite.close())

  test('an image on another host is a link, not a request', () => {
    for (const src of ['https://evil.example/pixel.png?card=SN-1', '//evil.example/p.png', '/api/v1/attachments/1/content/../../../users']) {
      const html = render(`![chart](${src})`)
      assert.doesNotMatch(html, /<img/, src)
      assert.match(html, /<a [^>]*>chart<\/a>/, src)
    }
  })

  test('an attachment of this site is an image', () => {
    assert.match(render('![shot](/api/v1/attachments/7/content)'), /<img src="\/api\/v1\/attachments\/7\/content"/)
  })

  test('an attachment image cannot be dragged, so a stray drag is no upload', () => {
    assert.match(render('![shot](/api/v1/attachments/7/content)'), /<img [^>]*draggable="false"/)
    assert.match(renderInCard('![shot](/api/v1/attachments/7/content)'), /<img [^>]*draggable="false"/)
  })

  test('in a card, an attachment image is a button that opens the viewer', () => {
    assert.match(renderInCard('![shot](/api/v1/attachments/7/content)'), /<button [^>]*aria-label="shot"[^>]*><img src="\/api\/v1\/attachments\/7\/content"/)
    assert.doesNotMatch(render('![shot](/api/v1/attachments/7/content)'), /<button/)
  })

  test('raw HTML and script URLs do not reach the page', () => {
    const html = render('<img src=x onerror=alert(1)>\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))')
    assert.doesNotMatch(html, /<img|<script|javascript:/)
  })
})
