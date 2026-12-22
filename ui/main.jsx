import { tr } from './i18n'
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as Tabs from '@radix-ui/react-tabs'
import * as Tooltip from '@radix-ui/react-tooltip'
import {
  ArrowRight, BookOpen, CircleAlert, Files, FolderGit2, GitCommitHorizontal, GitCompareArrows,
  Info, ListChecks, LoaderCircle, MessageSquare, PanelLeft, ChevronDown, FileStack, Cpu, ScanText, X,
} from 'lucide-react'
import History from './history'
import { DeleteRecord, ReadingNote, stamp, Tool } from './parts'
import { Discussion, Lesson } from './lesson'
import Quiz from './quiz'
import './style.css'

const vscode = acquireVsCodeApi()
const send = message => vscode.postMessage(message)
const smallScreen = matchMedia('(max-width: 740px)')
const scopes = [
  [tr('workspace'), [
    ['workspace', GitCompareArrows, tr('allChanges'), tr('explainAll'), tr('explainAllHelp')],
    ['files', Files, tr('pickFiles'), tr('chooseFiles'), tr('chooseFilesHelp')],
  ]],
  [tr('commits'), [
    ['commit', GitCommitHorizontal, tr('allCommit'), tr('explainCommit'), tr('explainCommitHelp')],
    ['commitFiles', FileStack, tr('pickFiles'), tr('chooseCommitFiles'), tr('chooseCommitFilesHelp')],
  ]],
]
const starts = scopes.flatMap(([, actions]) => actions)

function StartActions({ showRecord }) {
  return <div className="start-groups">
    {scopes.map(([scope, actions]) =>
      <div key={scope} className="start-group" role="group" aria-label={scope}>
        <span>{scope}</span>
        {actions.map(([type, Icon, short, title]) =>
          <Tool key={type} className="start" label={title} data-testid={type}
            onClick={() => { showRecord(); send({ type }) }}>
            <Icon />{short}
          </Tool>
        )}
      </div>
    )}
  </div>
}

function Welcome({ provider, mode }) {
  return (
    <div className="welcome">
      <div>
        <svg className="diff-mark" viewBox="0 0 114 80" fill="none" aria-hidden="true">
          <g stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <rect x="2" y="17" width="69" height="60" rx="6" />
            <path d="M12 27h12m5 0h4M12 39h5m6 0h7M12 51h5m6 0h7M12 63h5m6 0h7" />
            <rect className="front" x="36" y="3" width="76" height="63" rx="6" />
            <path d="M47 14h12m5 0h4" />
            <path className="incorrect" d="M47 28h5m7 0h24" />
            <path className="right" d="M47 40h5m-2.5-2.5v5M59 40h38M47 52h5m-2.5-2.5v5M59 52h16" />
          </g>
        </svg>
        <h1>{tr('welcome')}</h1>
        <p>{tr('intro')}</p>
        <div className="start-options">
          {starts.map(([type, Icon, , title, description]) =>
            <button key={type} data-testid={type} onClick={() => send({ type })}>
              <Icon /><span><strong>{title}</strong><small>{description}</small></span><ArrowRight />
            </button>
          )}
        </div>
        <p className="caption">{tr('inlineTip')}</p>
        <p className="caption">{tr("privacy", provider)}</p>
        <p className="caption">{{quick: tr('quickTip'), smart: tr('smartTip'), deep: tr('deepTip')}[mode]}</p>
      </div>
    </div>
  )
}

function Status({ busy, error, notice, progress, tab }) {
  if (busy === 'ask' && tab === 'ask') return null
  if (busy) return (
    <div className="status" role="status">
      <LoaderCircle className="spinner" />
      <span>{progress || { lesson: tr('lessonBusy'), ask: tr('askBusy'), quiz: tr('quizBusy') }[busy]}</span>
      <button data-testid="cancel" className="link" onClick={() => send({ type: 'cancel' })}>{tr('cancel')}</button>
    </div>
  )
  if (!error && !notice) return null
  return (
    <div className={'status ' + (error ? 'failure' : '')} role={error ? 'alert' : 'status'}>
      {error ? <CircleAlert /> : <Info />}
      <span className="scroll" data-testid={error ? 'error' : 'notice'}>{error || notice}</span>
      {error && <button data-testid="retry" className="secondary" onClick={() => send({ type: 'retry' })}>{tr('retry')}</button>}
      <button className="tool" data-testid="dismiss" aria-label={tr('dismiss')} onClick={() => send({ type: 'dismiss' })}>
        <X />
      </button>
    </div>
  )
}

function Coverage({ active, busy }) {
  const { coverage: c, truncated, localOnly, revision } = active
  if (!c) return truncated && <p className="truncated"><Info />{tr('truncated')}</p>
  const missing = c.omitted.length + (c.diffPartial?.length || 0)
  const pieces = c.sourcePartial || c.partial
  const more = (c.omitted.length || c.partial.length) && revision !== 'VIRTUAL'
  const read = c.full.length + c.partial.length
  const complete = !missing && !c.skipped && c.diffPartial && !localOnly
  const budget = active.reading
  if (!budget && !localOnly && !truncated && !c.renames.length && c.total < 2) return null
  const sections = [
    [tr('unread'), c.omitted], [tr('partialDiff'), c.diffPartial || []],
    [tr('snippets'), pieces], [tr('fullFiles'), c.full], [tr('related'), c.related || []],
    [tr('imports'), (c.imports || []).map(([from, to]) => from + ' → ' + to)],
    [tr('rename'), c.renames.map(r => r.oldPath + ' → ' + r.path + (r.unchanged ? tr('unchanged') : ''))],
  ]
  return <div className={'coverage' + (missing ? ' limited' : '')} data-testid="coverage">
    <details>
      <summary><ChevronDown />
        <span>{localOnly ? tr('local') : complete ?
          tr('fullDiff') + (pieces.length ? tr('asNeeded') : '') :
          [tr('countChanged', c.total), c.diffPartial ? tr('countFull', read - c.diffPartial.length) : tr('countRead', read),
            c.diffPartial?.length && tr('countPartial', c.diffPartial.length),
            c.omitted.length && tr('countUnread', c.omitted.length),
            c.skipped && tr('countSkipped', c.skipped)].filter(Boolean).join(' · ')}</span>
      </summary>
      {budget && <p data-testid="window-info">
        {{quick:tr('quick'),smart:tr('smart'),deep:tr('deep')}[budget.mode]} · {tr('budget', budget.window.toLocaleString(),
          {manual:tr('manual'),catalogue:tr('cache'),estimate:tr('estimate')}[budget.source], budget.codeTokens.toLocaleString())}
      </p>}
      {sections.filter(([, paths]) => paths.length).map(([label, paths]) =>
        <div className="file-list" key={label}><b>{label}</b><div>{paths.map(p => <div key={p}>{p}</div>)}</div></div>)}
      {c.skipped > 0 && <p>{tr('skipReason')}</p>}
    </details>
    {!localOnly && (!!missing || !!pieces.length) && <div className="coverage-actions">
      {!complete && <span>{missing || !c.diffPartial ? tr('incomplete') : tr('complete')}</span>}
      {!!more && <button className="link" data-testid="more" disabled={!!busy}
        onClick={() => send({ type: 'more', id: active.id })}>{tr('more')}</button>}
      <button className="link" disabled={!!busy} onClick={() => send({ type: 'reading' })}>{tr('changeMode')}</button>
    </div>}
    <ReadingNote reading={active.reading} />
  </div>
}

function Record({ state, draft, setDraft }) {
  const { active, targetId, tab, busy } = state
  const { id, stats, lesson, label, createdAt, characters } = active
  const area = useRef(null)
  const lessonScroll = useRef(0)
  const selectTab = (tab, targetId = '') => send({ type: 'select', id, tab, targetId })
  const props = { active, targetId, send, selectTab, busy }
  useLayoutEffect(() => { area.current.scrollTop = tab === 'lesson' ? lessonScroll.current : 0 }, [tab, tab === 'ask' ? '' : targetId])
  return (
    <main className="scroll" ref={area} onScroll={e => {
      if (tab === 'lesson') lessonScroll.current = e.currentTarget.scrollTop
    }}>
      <div className="page">
        <div className="meta">
          <span title={label}><GitCommitHorizontal /><b>{label}</b></span>
          <span>{tr('fileCount', stats.files)}</span>
          <span className="stats"><i>+{stats.additions}</i><i>−{stats.deletions}</i></span>
          <time>{stamp(createdAt)}</time>
          {active.reading && !active.localOnly ? <span data-testid="budget"
            title={tr('codeUsageHelp')}>
            {tr('tokens', active.reading.used.toLocaleString())}
          </span> : characters != null && !active.localOnly && <span data-testid="budget">
            {tr('characters', characters.toLocaleString())}
          </span>}
          <DeleteRecord item={active} send={send} />
        </div>
        <h1 data-testid="lesson-title">{lesson.title}</h1>
        <Coverage active={active} busy={busy} />
        {active.localOnly ? <Lesson {...props} /> : <Tabs.Root value={tab} onValueChange={next => selectTab(next)}>
          <Tabs.List className="nav" aria-label={tr('content')} onMouseDownCapture={event => {
            // Chromium can scroll a sticky tab back to its original position
            // as it receives focus, overwriting the reader's place.
            const tab = event.target.closest('[role=tab]')
            if (tab && event.button === 0 && !event.ctrlKey) {
              tab.focus({ preventScroll: true })
            }
          }}>
            {[['lesson', BookOpen, tr('lesson')], ['ask', MessageSquare, tr('ask'), active.messages.length],
              ['quiz', ListChecks, tr('quiz'), active.quizzes.length]].map(([key, Icon, name, count]) =>
              <Tabs.Trigger key={key} value={key} data-testid={'tab-' + key}>
                <Icon />{name}{count > 0 && <span>{count}</span>}
              </Tabs.Trigger>
            )}
          </Tabs.List>
          <Tabs.Content value="lesson" forceMount style={{ display:tab === 'lesson' ? 'block' : 'none' }}>
            <Lesson {...props} />
          </Tabs.Content>
          <Tabs.Content value="ask"><Discussion {...props} asking={state.asking} progress={state.progress}
            draft={draft} setDraft={setDraft} /></Tabs.Content>
          <Tabs.Content value="quiz"><Quiz {...props} /></Tabs.Content>
        </Tabs.Root>}
      </div>
    </main>
  )
}

function App() {
  const [state, update] = useState(null)
  const [drafts, setDrafts] = useState({})
  const [collapsed, collapse] = useState(smallScreen.matches)
  const toggle = useRef(null)
  const showRecord = useCallback(() => {
    if (smallScreen.matches) {
      collapse(true)
      toggle.current?.focus()
    }
  }, [])
  useEffect(() => {
    function receive({ data }) {
      if (data?.type !== 'state') return
      const next = data.state
      update(next)
      if (next.busy === 'lesson' && smallScreen.matches) collapse(true)
      // Hold the submitted draft separately until its answer is saved. The
      // user may already be composing a different question in the meantime.
      setDrafts(previous => {
        const result = { ...previous }
        for (const [key, draft] of Object.entries(previous)) {
          const item = next.items.find(record => record.id === key)
          if (!item) {
            delete result[key]
          } else if (next.active?.id === key && next.asking) {
            if (!draft.sent && draft.text.trim() === next.asking.question) {
              result[key] = { text: '', sent: draft.text, count: item.questions.length }
            }
          } else if (draft.sent) {
            const saved = item.questions.length > draft.count && item.questions.at(-1)?.question === draft.sent.trim()
            result[key] = { text: draft.text || (saved ? '' : draft.sent) }
          }
        }
        return result
      })
    }
    const resize = e => collapse(e.matches)
    window.addEventListener('message', receive)
    smallScreen.addEventListener('change', resize)
    send({ type: 'ready' })
    return () => {
      window.removeEventListener('message', receive)
      smallScreen.removeEventListener('change', resize)
    }
  }, [])
  if (!state) return <div className="loading" role="status"><LoaderCircle className="spinner" />{tr('loading')}</div>
  const { active, repo, items, provider, busy, model, effort, side } = state
  const input = text => setDrafts(previous => ({
    ...previous, [active.id]: { ...previous[active.id], text },
  }))
  return (
    <Tooltip.Provider delayDuration={450}>
      <div className={'app' + (side ? ' compact' : '')} onKeyDown={e => {
        if (!e.defaultPrevented && e.key === 'Escape' && !collapsed) showRecord()
      }}>
        <header className="bar">
          <button ref={toggle} data-testid="history-toggle" className="tool"
            title={collapsed ? tr('openHistory') : tr('closeHistory')}
            aria-label={collapsed ? tr('openHistory') : tr('closeHistory')}
            aria-controls="history" aria-expanded={!collapsed} onClick={() => collapse(!collapsed)}>
            <PanelLeft />
          </button>
          <div className="repo" title={repo}><FolderGit2 /><span>{repo}</span></div>
          {active && <StartActions showRecord={showRecord} />}
          <div className="bar-actions">
            <Tool className="reading" label={tr('reading') + state.modeTitle} data-testid="reading"
              disabled={!!busy} onClick={() => send({ type: 'reading' })}>
              <ScanText /><span>{state.modeTitle}</span>
            </Tool>
            <Tool className="settings" disabled={!!busy} label={tr('selectModel') + provider + (state.host ? ' · ' + state.host : '') + ' · ' + model + (effort ? ' · ' + state.effortTitle + ' ' + effort : '')}
              data-testid="settings" onClick={() => send({ type: 'settings' })}>
              <Cpu /><span>{state.host === 'opencode.ai' ? 'OpenCode API' : provider} · {model}</span>
              {state.effortSet && <span className="effort">{effort}</span>}<ChevronDown />
            </Tool>
          </div>
        </header>
        <div className="layout">
          <div className="sidebar" hidden={collapsed}>
            <History items={items} learning={state.learning} activeId={active?.id} send={send} showRecord={showRecord} />
          </div>
          <div className="content">
            <Status {...state} />
            {active ? <Record key={active.id} state={state} draft={drafts[active.id]?.text ?? ''} setDraft={input} /> :
              busy ? <div className="loading" aria-hidden="true"><span className="skeleton" /></div> :
              <main className="scroll"><Welcome provider={state.host || provider} mode={state.mode} /></main>}
          </div>
        </div>
      </div>
    </Tooltip.Provider>
  )
}

createRoot(document.getElementById('root')).render(<App />)
