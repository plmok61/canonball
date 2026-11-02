import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { ReviewMark } from './reviewDoc'

export const reviewPluginKey = new PluginKey('canonballReview')

function button(label: string, aria: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = label
  b.setAttribute('aria-label', aria)
  // Keep the editor's selection and focus where they are.
  b.addEventListener('mousedown', (e) => e.preventDefault())
  b.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    onClick()
  })
  return b
}

function buttons(
  mark: ReviewMark,
  onDecide: (spotId: string, accept: boolean) => void
): HTMLElement {
  const n = mark.spotIndex + 1
  const wrap = document.createElement('span')
  wrap.className = 'cb-review-spot-buttons'
  wrap.contentEditable = 'false'
  wrap.append(
    button('Reject', `Reject change ${n}`, () => onDecide(mark.spotId, false)),
    button('Accept', `Accept change ${n}`, () => onDecide(mark.spotId, true))
  )
  return wrap
}

/** Colours the nodes of each spot and puts Accept/Reject at the end of each one. */
export function reviewPlugin(
  marks: ReviewMark[],
  opts: { buttons: boolean; onDecide(spotId: string, accept: boolean): void }
): Plugin {
  const build = (doc: PMNode): DecorationSet => {
    const decos: Decoration[] = []
    const byNode = new Map(marks.map((m) => [m.node, m]))
    let index = 0
    doc.forEach((node, offset) => {
      const mark = byNode.get(index++)
      if (!mark) return
      decos.push(
        Decoration.node(offset, offset + node.nodeSize, {
          class: mark.kind === 'del' ? 'cb-review-del' : 'cb-review-add',
          'data-spot': mark.spotId
        })
      )
      if (mark.last && opts.buttons) {
        // Inside a textblock the buttons sit at the end of its last line.
        const at = node.isTextblock ? offset + node.nodeSize - 1 : offset + node.nodeSize
        decos.push(
          Decoration.widget(at, () => buttons(mark, opts.onDecide), {
            side: 1,
            key: `spot-${mark.spotId}-${mark.spotIndex}`,
            stopEvent: () => true,
            ignoreSelection: true
          })
        )
      }
    })
    return DecorationSet.create(doc, decos)
  }
  return new Plugin({
    key: reviewPluginKey,
    state: {
      init: (_c, state) => build(state.doc),
      apply: (tr, old, _o, state) => (tr.docChanged ? build(state.doc) : old)
    },
    props: {
      decorations(state) {
        return reviewPluginKey.getState(state) as DecorationSet
      }
    }
  })
}
