import { tr } from './i18n'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronRight, CircleHelp, CodeXml, Lightbulb, ListChecks, MessageSquarePlus, Route, Send, Square, X } from 'lucide-react'
import { CodeBlock, Prose, ReadingNote, References, Source, Tool } from './parts'
import './learn.css'

function Topic({ active, send, busy, step = -1, showHint, onHint, children }) {
  const syntax = step >= 0
  const item = syntax ? active.lesson.tour[step] : active
  const term = syntax ? item.syntax.term : active.lesson.concept
  const { preference, dismissed } = item
  const [opened, setOpened] = useState()
  const quiet = !!preference || dismissed
  const expanded = syntax ? showHint : (opened ?? !quiet)
  const toggleOpen = syntax ? onHint : setOpened
  const label = preference === 'known' ? tr('known') : preference === 'less' ? tr('fewer') : ''
  const trigger = (action, value) => send({ type: 'learning', action, id: active.id, step, value })
  function save(value) {
    toggleOpen(value === 'reset' ? true : undefined)
    trigger(value ? 'preference' : 'dismiss', value)
  }
  const toggle = (
    <button type="button" className="topic-toggle" aria-expanded={expanded}
      data-testid={syntax ? 'syntax-toggle' : 'concept-toggle'} onClick={() => toggleOpen(!expanded)}>
      {syntax ? <CodeXml /> : <Lightbulb />}
      <span>{syntax && (quiet && !expanded ? tr('showHint') : tr('syntax'))}{(!syntax || expanded || !quiet) && term}</span>
      <ChevronRight className="chevron" />
    </button>
  )
  return (
    <div className={syntax ? 'syntax-hint' : 'topic'} data-testid={syntax ? 'syntax-hint' : 'topic'}>
      <div className="topic-header">
        {syntax ? toggle : <h2>{toggle}</h2>}
        {label && <span className="caption">{label}</span>}
        {preference && <button className="link" data-testid="topic-reset" onClick={() => save('reset')}>{tr('undo')}</button>}
        {expanded && <Tool data-testid="topic-dismiss" label={tr('collapseOnce')} onClick={() => save()}><X /></Tool>}
      </div>
      {expanded && <div className="topic-body">
        {children}
        <div className="topic-actions">
          <button className="link" data-testid="topic-example" disabled={!!busy} onClick={() => trigger('example')}>
            <MessageSquarePlus />{tr('another')}
          </button>
          {syntax && <button className="link" data-testid="topic-quiz" disabled={!!busy} onClick={() => trigger('quiz')}>
            <ListChecks />{tr('practiceSyntax')}
          </button>}
          {!preference && <>
            <button data-testid="topic-known" title={tr('knownHelp')} onClick={() => save('known')}>
              <Check />{tr('gotIt')}
            </button>
            <button data-testid="topic-less" title={tr('fewerHelp')} onClick={() => save('less')}>
              {tr('less')}
            </button>
          </>}
        </div>
      </div>}
    </div>
  )
}

export function Lesson({ active, send, selectTab, busy }) {
  const { lesson, id } = active
  const [opened, setOpened] = useState({})
  const core = lesson.tour.filter(item => item.role === 'core').length
  const multiple = lesson.tour.filter(item => item.lines).length > 1
  const allOpen = lesson.tour.every((item, i) => !item.lines || opened[i])
  const list = useRef(null)
  const reveal = useRef(null)
  const toggle = (i, value) => {
    if (value && (!opened[i] || value === 'hint')) reveal.current = i
    setOpened(prev => ({ ...prev, [i]:value }))
  }
  useLayoutEffect(() => {
    if (reveal.current === null) return
    const row = list.current.children[reveal.current]
    reveal.current = null
    // Keep the explanation with its example, including near the bottom edge.
    // Expanding the entire tour or changing tabs must not move the reader.
    const area = row.closest('main')
    const room = area.clientHeight - 64
    const target = row.offsetHeight <= room ? row : row.querySelector('.step-tools')
    target.scrollIntoView({ block: target.offsetHeight > room ? 'start' : 'nearest' })
  }, [opened])
  let number = 0
  return (
    <article className="lesson">
      <div className="summary" data-testid="summary"><Prose>{lesson.summary}</Prose></div>
      {lesson.tour.length > 0 && <section className="tour">
        <div className="tour-heading">
          <h2><Route />{tr('tour')}<span className="caption">{tr('steps', core)}</span></h2>
          {multiple && <button className="link" data-testid="code-all"
            onClick={() => setOpened(allOpen ? {} : lesson.tour.map((_, i) => opened[i] || 'code'))}>
            {allOpen ? tr('collapseAll') : tr('expandAll')}
          </button>}
        </div>
        <ol ref={list}>
          {lesson.tour.map((item, i) =>
            <li key={i} data-testid="tour-step" data-role={item.role}>
              {item.role === 'support' ? <span className="evidence-dot" aria-hidden="true" /> :
                <span className="node">{++number}</span>}
              <h3>{item.role === 'support' && <span className="evidence-label">{tr('support')}</span>}{item.title}</h3>
              <Prose>{item.body}</Prose>
              <div className="step-tools">
                {item.lines && <button className="code-toggle" data-testid="code-toggle"
                  aria-expanded={!!opened[i]} onClick={() => toggle(i, opened[i] ? null : 'code')}>
                  <ChevronRight />{tr('codeLines', item.lines.length)}
                </button>}
                {item.syntax && <Topic active={active} send={send} busy={busy} step={i}
                  showHint={opened[i] === 'hint'} onHint={show => toggle(i, show ? 'hint' : 'code')}>
                  <Prose>{item.syntax.meaning}</Prose>
                </Topic>}
                <Source source={item} send={send} step={i} />
                {opened[i] && item.lines && <CodeBlock source={item} />}
              </div>
            </li>
          )}
        </ol>
      </section>}
      <section className="concept" data-testid="concept">
        {active.localOnly ? <Prose>{lesson.why}</Prose> : (
          <Topic active={active} send={send} busy={busy}><Prose>{lesson.why}</Prose></Topic>
        )}
        <ul data-testid="takeaways">
          {lesson.takeaways.map((point, index) => <li key={index}><Prose>{point}</Prose></li>)}
        </ul>
      </section>
      {!active.localOnly && <div className="actions">
        <button className="secondary" onClick={() => selectTab('ask')}><MessageSquarePlus />{tr('askMore')}</button>
        <button className="primary" disabled={!!busy}
          onClick={() => send({ type: 'quiz', id })}><ListChecks />{tr('practice')}</button>
      </div>}
    </article>
  )
}

function Waiting({ asking, progress }) {
  const { startedAt, question } = asking
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <article className="turn pending" data-testid="pending-question">
      <h3><MessageSquarePlus />{question}</h3>
      <div className="reply-progress">
        <span className="dots" aria-hidden="true"><i /><i /><i /></span>
        <span role="status">{progress || tr('preparing')}</span>
        <span className="caption" data-testid="elapsed">{tr('seconds', Math.max(0, Math.floor((now - startedAt) / 1000)))}</span>
      </div>
    </article>
  )
}

export function Discussion({ active, targetId, send, busy, asking, progress, draft, setDraft }) {
  const { messages, id, lesson } = active
  const field = useRef(null)
  const thread = useRef(null)
  const follow = useRef(true)
  useEffect(() => {
    const node = targetId && [...thread.current.querySelectorAll('[data-testid="message"]')]
      .find(row => row.dataset.id === targetId)
    const last = thread.current.lastElementChild
    if (node) node.scrollIntoView({ block: 'start' })
    else if (asking || (messages.length && follow.current)) last?.scrollIntoView({ block: 'nearest' })
    if (!asking) return
    // Don't pull the reader back down if they scrolled up while waiting.
    const area = thread.current.closest('main')
    const track = () => { follow.current = last.getBoundingClientRect().top < field.current.getBoundingClientRect().top }
    track()
    area.addEventListener('scroll', track)
    return () => area.removeEventListener('scroll', track)
  }, [messages.length, targetId, asking?.startedAt])
  function ask() {
    const question = draft.trim()
    if (busy || !question) return
    send({ type: 'ask', question })
    field.current?.focus({ preventScroll: true })
  }
  return (
    <>
      <div ref={thread} className="discussion">
        {!messages.length && !asking && <div className="first-question">
          <h2><CircleHelp />{tr('askTitle')}</h2>
          <p>{tr('askHint')}</p>
          {[tr('exampleQuestion', lesson.concept), tr('edgeQuestion')].map(text =>
            <button key={text} className="suggestion" onClick={() => { setDraft(text); field.current?.focus() }}>
              <MessageSquarePlus />{text}
            </button>
          )}
        </div>}
        {messages.map(message =>
          <article data-testid="message" data-id={message.id} className="turn" key={message.id}>
            <h3><MessageSquarePlus />{message.question}</h3>
            <ReadingNote reading={message.reading} />
            <Prose data-testid="answer-text">{message.answer}</Prose>
            <References refs={message.refs} send={send} />
            <button className="link" data-testid="practice" data-id={message.id} disabled={!!busy}
              onClick={() => send({ type: 'quiz', id, sourceId: message.id })}>
              <ListChecks />{tr('quizFromAsk')}
            </button>
          </article>
        )}
        {asking && <Waiting key={asking.startedAt} asking={asking} progress={progress} />}
      </div>
      <form className="composer" onSubmit={e => { e.preventDefault(); ask() }}>
        <div>
          <textarea ref={field} rows="2" maxLength={4000} value={draft} data-testid="ask-input"
            placeholder={asking ? tr('draft') : tr('askPlaceholder')} aria-label={tr('question')}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (!busy && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault()
                ask()
              }
            }} />
          <div className="actions">
            <span className="caption">{asking ? tr('wait') : tr('sendHint')}</span>
            {asking ? <button type="button" className="secondary" data-testid="cancel"
              onClick={() => send({ type: 'cancel' })}><Square />{tr('stop')}</button> :
              <button type="submit" data-testid="ask-send" className="primary" disabled={!draft.trim() || !!busy}>
                <Send />{tr('send')}
              </button>}
          </div>
        </div>
      </form>
    </>
  )
}
