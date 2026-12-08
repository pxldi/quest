// Tells a file dragged in from outside the page from a drag that started in it. Chrome gives a
// dragged <img> a "Files" type, so a stray drag of an image inside a card looked like an upload.

type Target = { addEventListener: (type: string, fn: () => void, capture?: boolean) => void }

export function dragGuard(target: Target) {
  let inside = false
  target.addEventListener('dragstart', () => (inside = true), true)
  target.addEventListener('dragend', () => (inside = false), true)
  // Bubbling, so the page's own drop handlers still see the drag as inside before it resets.
  target.addEventListener('drop', () => (inside = false))
  return (dt: { types: ArrayLike<string> | readonly string[] }) => !inside && Array.from(dt.types).includes('Files')
}

/** Whether a drag carries files from outside the page, so dropping it may upload them. */
export const fromOutside = typeof window !== 'undefined' && typeof window.addEventListener === 'function' ? dragGuard(window) : () => false
