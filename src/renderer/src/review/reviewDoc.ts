import type { JSONContent } from '@tiptap/core'
import type { ReviewView } from '../../../shared/reviews'
import { splitBlocks } from '../../../shared/blocks'
import { splitFrontMatter } from '../editor/markdown'

export interface ReviewMark {
  node: number
  kind: 'add' | 'del'
  spotId: string
  spotIndex: number
  last: boolean
}

const FRONT_MATTER_NOTE = 'Properties at the top of the file'

function isFrontMatter(block: string | undefined): boolean {
  return (
    block !== undefined &&
    block.startsWith('---\n') &&
    splitBlocks(block).length === 1 &&
    splitFrontMatter(block).frontMatter !== null
  )
}

function frontMatterNode(): JSONContent {
  return { type: 'paragraph', content: [{ type: 'text', text: FRONT_MATTER_NOTE }] }
}

/**
 * Lays a review out as one document: unchanged base text, and for each spot the
 * removed nodes followed by the added nodes. `marks` says which nodes belong to a spot.
 */
export function buildReviewDoc(
  view: ReviewView,
  toNodes: (md: string) => JSONContent[]
): { doc: JSONContent; marks: ReviewMark[] } {
  const blocks = splitBlocks(view.base)
  const content: JSONContent[] = []
  const marks: ReviewMark[] = []
  let at = 0

  const unchanged = (from: number, to: number): void => {
    if (to <= from) return
    if (from === 0 && isFrontMatter(blocks[0])) from = 1
    if (to <= from) return
    content.push(...toNodes(blocks.slice(from, to).join('')))
  }

  view.spots.forEach((spot, spotIndex) => {
    unchanged(at, spot.baseStart)
    const first = marks.length
    const push = (items: string[], kind: 'add' | 'del'): void => {
      if (items.length === 0) return
      const nodes =
        spot.baseStart === 0 && isFrontMatter(items[0])
          ? [frontMatterNode(), ...(items.length > 1 ? toNodes(items.slice(1).join('')) : [])]
          : toNodes(items.join(''))
      for (const n of nodes) {
        marks.push({ node: content.length, kind, spotId: spot.id, spotIndex, last: false })
        content.push(n)
      }
    }
    push(spot.removed, 'del')
    push(spot.added, 'add')
    if (marks.length === first) {
      marks.push({ node: content.length, kind: 'add', spotId: spot.id, spotIndex, last: false })
      content.push({ type: 'paragraph', content: [{ type: 'text', text: 'Change not shown' }] })
    }
    marks[marks.length - 1].last = true
    at = spot.baseEnd
  })
  unchanged(at, blocks.length)
  return { doc: { type: 'doc', content }, marks }
}
