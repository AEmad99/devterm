import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import type { AgentChatImage } from '@shared/types'
import ModalShell from '../common/ModalShell'

function ImageViewer({ image, onClose }: { image: AgentChatImage; onClose: () => void }) {
  const [src, setSrc] = useState<string | null>(image.thumb)
  useEffect(() => {
    let live = true
    void window.devterm.agentChat
      .readImage(image.id)
      .then((full) => {
        if (live && full) setSrc(full)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [image.id])
  // Outside the pane, whose container query would trap a fixed overlay.
  return createPortal(
    <ModalShell
      open
      onClose={onClose}
      size="xl"
      className="agent-chat-viewer"
      title={`${image.name} (${image.width} × ${image.height})`}
    >
      <img src={src ?? image.thumb} alt={image.name} />
    </ModalShell>,
    document.body
  )
}

/** Thumbnails that open full size. `onRemove` makes them removable. */
export function ChatImages({
  images,
  pending = 0,
  onRemove
}: {
  images: AgentChatImage[]
  /** Images still being prepared. */
  pending?: number
  onRemove?: (id: string) => void
}) {
  const [viewing, setViewing] = useState<AgentChatImage | null>(null)
  if (images.length === 0 && pending === 0) return null
  return (
    <ul className="agent-chat-images" aria-label="Attached images">
      {images.map((image) => (
        <li key={image.id}>
          <button
            type="button"
            className="agent-chat-thumb"
            title={image.name}
            aria-label={`View ${image.name}`}
            onClick={() => setViewing(image)}
          >
            <img src={image.thumb} alt="" draggable={false} />
          </button>
          {onRemove && (
            <button
              type="button"
              className="agent-chat-thumb-x"
              title="Remove"
              aria-label={`Remove ${image.name}`}
              onClick={() => onRemove(image.id)}
            >
              <X size={12} />
            </button>
          )}
        </li>
      ))}
      {Array.from({ length: pending }, (_, i) => (
        <li
          key={`pending-${i}`}
          className="agent-chat-thumb is-pending"
          aria-label="Adding image"
        />
      ))}
      {viewing && <ImageViewer image={viewing} onClose={() => setViewing(null)} />}
    </ul>
  )
}
