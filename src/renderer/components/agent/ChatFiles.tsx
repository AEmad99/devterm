import { RefreshCw, X } from 'lucide-react'
import type { AgentChatFile } from '@shared/types'
import { formatBytes } from '../../lib/format'
import { FileTypeIcon } from '../common/FileTypeIcon'

/** Attached files as cards. `onRemove` makes them removable. */
export function ChatFiles({
  files,
  pending = 0,
  onRemove
}: {
  files: AgentChatFile[]
  /** Files still being copied. */
  pending?: number
  onRemove?: (id: string) => void
}) {
  if (files.length === 0 && pending === 0) return null
  return (
    <ul className="agent-chat-files" aria-label="Attached files">
      {files.map((file) => (
        <li
          key={file.id}
          className={`agent-chat-file${onRemove ? ' is-removable' : ''}`}
          title={file.path ?? file.name}
        >
          <FileTypeIcon entry={{ name: file.name, isDir: file.isDir ?? false }} size={18} />
          <span className="agent-chat-file-text">
            <span>{file.name}</span>
            <small>{file.size === undefined ? 'Folder' : formatBytes(file.size)}</small>
          </span>
          {onRemove && (
            <button
              type="button"
              className="agent-chat-icon-btn"
              title="Remove"
              aria-label={`Remove ${file.name}`}
              onClick={() => onRemove(file.id)}
            >
              <X size={14} />
            </button>
          )}
        </li>
      ))}
      {pending > 0 && (
        <li className="agent-chat-file is-pending" role="status">
          <RefreshCw size={14} className="agent-chat-spin" />
          <span>{pending === 1 ? 'Adding file…' : `Adding ${pending} files…`}</span>
        </li>
      )}
    </ul>
  )
}
