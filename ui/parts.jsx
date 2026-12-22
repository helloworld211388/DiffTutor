import { tr } from './i18n'
import React from 'react'
import * as Tooltip from '@radix-ui/react-tooltip'
import * as Dialog from '@radix-ui/react-alert-dialog'
import { ArrowUpRight, FileCode2, Trash2 } from 'lucide-react'
import Markdown from 'react-markdown'

export function Tool({ label, children, ...props }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button className="tool" aria-label={label} {...props}>{children}</button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="hint" sideOffset={5} collisionPadding={8}>
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

export function DeleteRecord({ item, send }) {
  return (
    <Dialog.Root>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <Dialog.Trigger className="tool" aria-label={tr('delete')} data-testid="delete">
            <Trash2 />
          </Dialog.Trigger>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="hint" sideOffset={5}>{tr('delete')}</Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim" />
        <Dialog.Content className="dialog">
          <Dialog.Title>{tr('deleteTitle')}</Dialog.Title>
          <Dialog.Description>
            {tr('deleteBody', item.lesson.title)}
          </Dialog.Description>
          <div className="actions">
            <Dialog.Cancel className="secondary">{tr('cancel')}</Dialog.Cancel>
            <Dialog.Action className="primary" data-testid="confirm-delete"
              onClick={() => send({ type: 'delete', id: item.id })}>
              {tr('confirmDelete')}
            </Dialog.Action>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

// Only text formatting is trusted. Source links are constructed separately
// using the host's validated references, never model-provided URLs.
const formatting = ['p', 'ul', 'ol', 'li', 'strong', 'em', 'pre', 'code',
  'blockquote', 'hr', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']

// Markdown parses Python names such as __qualname__ as bold text.
// Restore the literal identifier without modifying code spans or blocks.
function preserveNames() {
  return (tree, file) => {
    function visit(node) {
      if (node.type === 'strong' && node.position) {
        const raw = file.value.slice(node.position.start.offset, node.position.end.offset)
        if (/^__[a-zA-Z][a-zA-Z0-9_]*__$/.test(raw)) return { type: 'inlineCode', value: raw }
      }
      if (node.children) node.children = node.children.map(visit)
      return node
    }
    return visit(tree)
  }
}

export const Prose = React.memo(function Prose({ children, ...props }) {
  return (
    <div className="prose" {...props}>
      <Markdown remarkPlugins={[preserveNames]} allowedElements={formatting} unwrapDisallowed skipHtml>{children}</Markdown>
    </div>
  )
})

// Tokenize each row as text. Only the host can supply the original source.
function Excerpt({ text }) {
  const pieces = text.split(/(\/\/.*|".*?"|'.*?'|`.*?`|\b(?:async|await|class|const|def|else|export|false|for|from|func|function|guard|if|import|in|let|new|nil|null|return|throw|true|typeof|undefined|var|while)\b|\b\d+(?:\.\d+)?\b|\b\w+(?=\())/g)
  return pieces.map((piece, index) => {
    if (index % 2 === 0) return piece
    const type = /^\/\//.test(piece) ? 'comment' : /^["'`]/.test(piece) ? 'string'
      : /^\d/.test(piece) ? 'number' : pieces[index + 1]?.startsWith('(') ? 'function' : 'keyword'
    return <span className={'token-' + type} key={index}>{piece}</span>
  })
}

export function CodeBlock({ source: { lines, startLine, endLine, line } }) {
  const indent = lines.reduce((min, row) => row.trim() ? Math.min(min, row.search(/\S/)) : min, Infinity)
  return <div className="excerpt" data-testid="code-block">
    {lines.map((text, i) => {
      const n = startLine + i
      return <code key={n} className={n === line ? 'code-focus' : undefined}>
        <span className="line-no" aria-label={n === line ? tr('focusLine', n) : tr('line', n)}>
          {String(n).padStart(String(endLine).length)}
        </span>
        <span><Excerpt text={text.slice(indent)} /></span>
      </code>
    })}
  </div>
}

export function Source({ source, send, step }) {
  const { path, line, side, startLine, endLine } = source
  const range = endLine > startLine ? startLine + '–' + endLine : line
  const location = (side === 'before' ? tr('before') + ' · ' : '') + path + ':' + range
  return (
    <button data-testid="source" data-path={path} data-line={line} data-side={side}
      className="source" title={tr('openSource', location)} aria-label={tr('openSource', location)}
      onClick={() => send({ type: 'open', path, line, side, step })}>
      <span className="file"><FileCode2 />
        {side === 'before' && <span>{tr('before')}</span>}
        <bdi dir="rtl"><bdi><span className="filename">{step == null ? path : path.split('/').pop()}:</span>{range}</bdi></bdi><ArrowUpRight />
      </span>
    </button>
  )
}

export function References({ refs, send }) {
  if (!refs?.length) return null
  return <div className="refs">{refs.map((source, i) => <Source source={source} send={send} key={i} />)}</div>
}

export function ReadingNote({ reading }) {
  if (!reading || !(reading.stale || reading.planned || reading.paths?.length)) return null
  return <div className="reading-note" data-testid="reading-note">
    {reading.paths?.length ? <details>
      <summary>{tr('extraFiles', reading.paths.length)}{reading.planned ? tr('modelPicked') : ''}</summary>
      {reading.paths.map(file => <div key={file}>{file}</div>)}
    </details> : reading.planned && <span>{tr('reuse')}</span>}
    {reading.stale && <div>{tr('stale')}</div>}
  </div>
}

export function stamp(time, withDate = true) {
  const date = new Date(time)
  const year = withDate && date.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined
  return new Intl.DateTimeFormat(document.documentElement.lang, {
    ...(withDate && { year, month: 'short', day: 'numeric' }), hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(date)
}
