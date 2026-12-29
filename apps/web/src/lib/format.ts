export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  const decimals = value >= 10 || index === 0 ? 0 : 1
  return `${value.toFixed(decimals)} ${units[index]}`
}

export function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatRelative(timestamp: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000))
  if (seconds < 45) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  return new Date(timestamp).toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
  })
}

export function basename(path: string): string {
  const trimmed = path.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  const parts = trimmed.split('/')
  return parts[parts.length - 1] || trimmed
}

export type MediaKind = 'image' | 'video' | 'audio' | 'file'

export function mediaKind(mime: string, name = ''): MediaKind {
  const type = mime.toLowerCase()
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  const lower = name.toLowerCase()
  if (/\.(png|jpe?g|gif|webp|avif|svg|bmp)$/.test(lower)) return 'image'
  if (/\.(mp4|mov|webm|m4v|ogv)$/.test(lower)) return 'video'
  if (/\.(mp3|m4a|wav|ogg|aac|flac)$/.test(lower)) return 'audio'
  return 'file'
}
