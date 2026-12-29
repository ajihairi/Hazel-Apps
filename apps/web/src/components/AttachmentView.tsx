import { Download, FileText, Music } from 'lucide-react'
import { formatBytes, mediaKind } from '../lib/format'
import type { Attachment } from '../types'

interface AttachmentListProps {
  attachments: Attachment[]
  onOpenMedia: (attachments: Attachment[], index: number) => void
}

export function AttachmentList({ attachments, onOpenMedia }: AttachmentListProps) {
  if (attachments.length === 0) return null
  const hasVisual = attachments.some((attachment) => {
    const kind = mediaKind(attachment.mime, attachment.name)
    return kind === 'image' || kind === 'video'
  })
  return (
    <div className={`attachment-grid ${hasVisual ? 'has-visual' : ''}`}>
      {attachments.map((attachment, index) => {
        const kind = mediaKind(attachment.mime, attachment.name)
        if (kind === 'image') {
          return (
            <button
              key={attachment.id}
              type="button"
              className="media-tile image-tile"
              onClick={() => onOpenMedia(attachments, index)}
              aria-label={`View image ${attachment.name}`}
            >
              <img src={attachment.url} alt={attachment.name} loading="lazy" />
              <span className="media-tile-caption">
                {attachment.name} · {formatBytes(attachment.size)}
              </span>
            </button>
          )
        }
        if (kind === 'video') {
          return (
            <div key={attachment.id} className="media-tile video-tile">
              <video src={attachment.url} controls preload="metadata" />
              <span className="media-tile-caption">
                {attachment.name} · {formatBytes(attachment.size)}
              </span>
            </div>
          )
        }
        if (kind === 'audio') {
          return (
            <div key={attachment.id} className="file-card audio-card">
              <div className="file-card-icon">
                <Music size={18} />
              </div>
              <div className="file-card-info">
                <span className="file-card-name">{attachment.name}</span>
                <span className="file-card-meta">{formatBytes(attachment.size)} · audio</span>
                <audio src={attachment.url} controls className="audio-player" />
              </div>
            </div>
          )
        }
        const icon = <FileText size={18} />
        return (
          <a
            key={attachment.id}
            className="file-card"
            href={attachment.url}
            target="_blank"
            rel="noreferrer"
            download={attachment.name}
          >
            <div className="file-card-icon">{icon}</div>
            <div className="file-card-info">
              <span className="file-card-name">{attachment.name}</span>
              <span className="file-card-meta">{formatBytes(attachment.size)}</span>
            </div>
            <Download size={16} className="file-card-download" />
          </a>
        )
      })}
    </div>
  )
}
