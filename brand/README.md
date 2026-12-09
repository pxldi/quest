# QUEST brand

- `icon.svg`: the app icon, "Waypoint". An amber map pin with a face stands at the
  end of a dotted clay trail, on the same dark tile as LARP's icon. PNGs at 16 to 1024 px and
  `favicon.ico` (16, 32, 48) are rendered from it with `rsvg-convert`.
- `wordmark.svg` uses `currentColor` for UEST and `#e9b02c` for the Q;
  `wordmark-dark.svg` and `wordmark-light.svg` have both colours baked in. The Q is
  a map pin turned on its side, its point the tail. The pin is `#e9b02c` on dark
  and `#bb7f0c` on light, where plain amber is too faint for a letter. UEST is
  Geist at weight 900, tracking -0.012em, converted to outlines, so no font is
  needed. The letters fill about 90% of the viewBox height, so a CSS height of
  13 px gives caps of about 12 px.

Colours (neutrals follow LARP, muted raised for AA):

| Token | Dark | Light |
| --- | --- | --- |
| accent (fills) | `#e9b02c` | `#e9b02c` |
| text on accent | `#1b1c20` | `#1b1c20` |
| accent as text | `#e9b02c` | `#8f6209` |
| pin Q in the wordmark | `#e9b02c` | `#bb7f0c` |
| accent soft | `rgb(233 176 44 / 0.13)` | `rgb(233 176 44 / 0.16)` |
| bg | `#0c0d0f` | `#f6f6f7` |
| surface | `#17181b` | `#ffffff` |
| text | `#ececef` | `#16171b` |
| text-2 | `#b2b4bb` | `#4c4f57` |
| muted | `#85888f` | `#6b6e76` |
| clay (secondary) | `#e08a65` | `#c2603f` |
| blue (agents, links) | `#7f9ff5` | `#3f5fc4` |

Type: Geist and Geist Mono, as in LARP.
