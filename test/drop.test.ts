// The card's drop zone uploads only files dragged in from outside the page, and the attachment
// list leaves out what the description shows inline.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { dragGuard } from '../web/src/lib/dropGuard.ts'
import { embeddedAttachmentIds } from '../shared/urls.ts'

const files = { types: ['Files'] }

describe('drop guard', () => {
  test('a file from outside the page may be uploaded', () => {
    const fromOutside = dragGuard(new EventTarget())
    assert.equal(fromOutside(files), true)
    assert.equal(fromOutside({ types: ['text/plain'] }), false)
  })

  test('a drag that started in the page is no upload, even when it carries files', () => {
    const page = new EventTarget()
    const fromOutside = dragGuard(page)
    // Chrome gives a dragged <img> the "Files" type with the image's bytes.
    page.dispatchEvent(new Event('dragstart'))
    assert.equal(fromOutside({ types: ['text/uri-list', 'text/html', 'Files'] }), false)
    page.dispatchEvent(new Event('dragend'))
    assert.equal(fromOutside(files), true)
  })

  test('a drop ends the drag even when dragend does not reach the page', () => {
    const page = new EventTarget()
    const fromOutside = dragGuard(page)
    page.dispatchEvent(new Event('dragstart'))
    page.dispatchEvent(new Event('drop'))
    assert.equal(fromOutside(files), true)
  })
})

describe('attachments shown in the description', () => {
  test('finds each inline attachment once', () => {
    const text = 'Before\n\n![image.png](/api/v1/attachments/14/content)\n![image.png](/api/v1/attachments/15/content) and [file](/api/v1/attachments/15/content)'
    assert.deepEqual([...embeddedAttachmentIds(text)], [14, 15])
  })

  test('ignores other numbers and empty text', () => {
    assert.deepEqual([...embeddedAttachmentIds('see attachments 16 and /api/v1/attachments/17/contents')], [])
    assert.deepEqual([...embeddedAttachmentIds(null)], [])
  })
})
