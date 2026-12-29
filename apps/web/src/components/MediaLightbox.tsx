import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { formatBytes, mediaKind } from '../lib/format'
import type { Attachment } from '../types'

interface MediaLightboxProps {
  attachments: Attachment[]
  initialIndex: number
  onClose: () => void
}

export function MediaLightbox({ attachments, initialIndex, onClose }: MediaLightboxProps) {
  const media = useMemo(
    () => attachments.filter((item) => {
      const kind = mediaKind(item.mime, item.name)
      return kind === 'image' || kind === 'video'
    }),
    [attachments],
  )
  const [index, setIndex] = useState(() => {
    const selected = attachments[initialIndex]
    const found = selected ? media.findIndex((item) => item.id === selected.id) : -1
    return found >= 0 ? found : 0
  })

  const current = media[index]

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
      if (event.key === 'ArrowLeft' && media.length > 1) {
        setIndex((value) => (value - 1 + media.length) % media.length)
      }
      if (event.key === 'ArrowRight' && media.length > 1) {
        setIndex((value) => (value + 1) % media.length)
      }
    }
    window.addEventListener('keydown', onKey)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
    }
  }, [media.length, onClose])

  if (!current) return null
  const kind = mediaKind(current.mime, current.name)

  return (
    <div className="lightbox-backdrop" role="dialog" aria-modal="true" aria-label="Media viewer" onClick={onClose}>
      <div className="lightbox-panel" onClick={(event) => event.stopPropagation()}>
        <div className="lightbox-top">
          <div className="lightbox-meta">
            <span className="lightbox-name">{current.name}</span>
            <span className="lightbox-size">{formatBytes(current.size)}</span>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close media viewer">
            <X size={18} />
          </button>
        </div>
        <div className="lightbox-stage">
          {kind === 'image' ? (
            <img src={current.url} alt={current.name} className="lightbox-media" />
          ) : (
            <video src={current.url} controls autoPlay className="lightbox-media" />
          )}
          {media.length > 1 && (
            <>
              <button
                type="button"
                className="lightbox-nav prev"
                aria-label="Previous media"
                onClick={() => setIndex((value) => (value - 1 + media.length) % media.length)}
              >
                <ChevronLeft size={22} />
              </button>
              <button
                type="button"
                className="lightbox-nav next"
                aria-label="Next media"
                onClick={() => setIndex((value) => (value + 1) % media.length)}
              >
                <ChevronRight size={22} />
              </button>
            </>
          )}
        </div>
        {media.length > 1 && (
          <div className="lightbox-counter">
            {index + 1} / {media.length}
          </div>
        )}
      </div>
    </div>
  )
}
