import { tr } from './i18n'
import React, { useState } from 'react'
import * as Tabs from '@radix-ui/react-tabs'
import { ArrowLeft, BookOpen, ChevronRight, CircleHelp, FolderGit2, GitCommitHorizontal,
  ListChecks, LockKeyhole, MessageSquare, RefreshCw, Search, X } from 'lucide-react'
import { Prose, stamp, Tool } from './parts'

function Topics({ topics, select, send }) {
  return (
    <>
      <p className="caption topic-stats-help">{tr('statsHelp')}</p>
      {topics.map(t => (
        <div className="record topic-stat" key={t.key}>
          <button className="record-title" data-testid="history-topic" onClick={() => select(t)}>
            <strong>{t.term}</strong>
            <small>{[t.dialect, tr('projects', t.projects), tr('lessons', t.lessons),
              t.questions ? tr('questions', t.questions) : ''].filter(Boolean).join(' · ')}</small>
            <span className="topic-metric">
              <span>{t.attempted ? tr('firstCorrect', t.firstSolved, t.attempted) : tr('noAttempts')}
                {t.revealed > 0 && ' · ' + tr('viewCount', t.revealed)}</span>
              <ChevronRight />
            </span>
          </button>
          {t.repeated.map(([question,count]) =>
            <div className="question-row" key={question}>
              <button title={question} data-testid="topic-repeated" onClick={() => select(t, question)}>
                <MessageSquare /><span>{question}</span><b>×{count}</b>
              </button>
            </div>
          )}
          {t.preference && <div className="record-counts">
            <span>{t.preference === 'known' ? tr('known') : tr('fewer')}</span>
            <button className="link" onClick={() => send({type:'learning', action:'reset', key:t.key})}>{tr('undo')}</button>
          </div>}
        </div>
      ))}
    </>
  )
}

function Preview({ item, close }) {
  return (
    <div className="foreign-preview filters" data-testid="history-preview">
      <div className="history-controls">
        <button className="link" data-testid="history-back" onClick={close}><ArrowLeft />{tr('backAll')}</button>
        <span className="caption"><LockKeyhole />{tr('readonly')}</span>
      </div>
      <div className="history-list scroll">
        {item.loading || item.warning ? <p role="status">{item.warning || tr('loadingHistory')}</p> : <>
          <span className="caption">{item.repo} · {item.project.slice(0,6)}</span>
          <h2>{item.title}</h2>
          <Prose>{item.summary}</Prose>
          {item.tour.map((step,i) => <section key={i}>
            <h3>{step.title}</h3><Prose>{step.body}</Prose>
          </section>)}
          <section><h3>{item.concept}</h3><Prose>{item.why}</Prose>
            {item.takeaways?.map((text, i) => <Prose key={i}>{text}</Prose>)}
          </section>
          {item.messages.map((m,i) => <section key={i}>
            <h3>{m.question}</h3><Prose>{m.answer}</Prose>
          </section>)}
          {item.quizzes.map((q,i) => <section key={i}>
            <div className="caption">{tr('practiceNo', i + 1)} · {q.outcome}</div>
            <Prose>{q.stem}</Prose>{q.explanation && <Prose>{q.explanation}</Prose>}
          </section>)}
        </>}
      </div>
      <footer>{tr('otherFooter')}</footer>
    </div>
  )
}

function History({ items, activeId, send, showRecord, learning = {} }) {
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [focus, setFocus] = useState(null)
  const { all, foreign = [], topics = [], preview, loading, skipped, warning } = learning
  const browse = (action, item) => send({type:'learning', action, id:item?.id, project:item?.project})
  if (preview) return (
    <aside id="history" className="history" aria-label={tr('otherHistory')}>
      <Preview item={preview} close={() => browse('closePreview')} />
    </aside>
  )

  const records = all ? [...items, ...foreign].sort((a,b) => b.createdAt - a.createdAt) : items
  const word = query.trim().toLowerCase()
  const matches = text => text?.toLowerCase().includes(word)
  const results = records.filter(item => {
    if (filter === 'quizzes' && !item.quizCount) return false
    if (filter === 'questions' && !item.questions.length) return false
    if (focus && !item.topics?.some(t => t.key === focus.key)) return false
    return !word || matches(item.repo) || matches(item.title) || matches(item.label) || matches(item.summary)
      || item.questions.some(q => matches(q.question)) || item.topics?.some(t => matches(t.term) || matches(t.dialect))
  })
  const filteredTopics = topics.filter(t => !word || matches(t.term) || matches(t.dialect))
  const pick = (item, tab, targetId) => {
    if (item.project !== learning.project) return browse('preview', item)
    send({ type: 'select', id: item.id, tab, targetId })
    showRecord()
  }
  const selectTopic = (t, question = '') => {
    setFilter(question ? 'questions' : 'all')
    setQuery(question)
    setFocus(t)
  }
  const onFilter = key => {
    setFilter(key)
    if (key === 'topics') setFocus(null)
  }
  return (
    <aside id="history" className="history" aria-label={tr('history')}>
      <div className="history-controls">
        <h2><BookOpen />{tr('history')}<span>{records.length}</span></h2>
        <div className="history-scopes" role="group" aria-label={tr('historyScope')}>
          <button data-testid="history-local" aria-pressed={!all} onClick={() => browse('local')}>{tr('thisProject')}</button>
          <button data-testid="history-global" aria-pressed={!!all} onClick={() => browse('all')}>{tr('allProjects')}</button>
          {all && <Tool label={tr('refresh')} disabled={loading} onClick={() => browse('all')}><RefreshCw /></Tool>}
        </div>
        <div className="search">
          <Search />
          <input data-testid="history-search" value={query} type="text"
            aria-label={tr('searchHistory')} placeholder={filter === 'topics' ? tr('searchTopics') : tr('search')}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }} />
          {query && <button aria-label={tr('clear')} onClick={() => setQuery('')}><X /></button>}
        </div>
        {focus && <button className="link topic-focus" onClick={() => { setFocus(null); setFilter('topics') }}>
          <ArrowLeft />{focus.term}<X />
        </button>}
      </div>
      <Tabs.Root value={filter} onValueChange={onFilter} className="filters">
        <Tabs.List aria-label={tr('filter')}>
          {[['all', tr('all')], ['questions', tr('qFilter')], ['quizzes', tr('quiz')], ['topics',tr('topics')]].map(([key, label]) =>
            <Tabs.Trigger key={key} value={key} data-testid={'history-' + key}>{label}</Tabs.Trigger>
          )}
        </Tabs.List>
        <Tabs.Content className="history-list scroll" value={filter} key={filter}>
          {loading && <div className="empty-list" role="status">{tr('loadingLocal')}</div>}
          {(skipped > 0 || warning) && <p className="caption topic-stats-help">{warning || tr('skipped', skipped)}</p>}
          {filter === 'topics' ? filteredTopics.length ?
            <Topics topics={filteredTopics} select={selectTopic} send={send} /> :
            !loading && <div className="empty-list">{word ? tr('noTopics') : tr('topicsHint')}</div> :
            !results.length && !loading && <div className="empty-list">
              {word || focus ? tr('noMatch') : filter === 'questions' ? tr('askEmpty')
                : filter === 'quizzes' ? tr('quizEmpty') : tr('empty')}
            </div>}
          {filter !== 'topics' && results.map(item => {
            const questions = [...item.questions].reverse()
            const matching = word ? questions.filter(q => matches(q.question)) : questions
            const displayed = filter === 'questions' ? (matching.length ? matching : questions)
              : filter === 'all' ? matching.slice(0, 1) : []
            const other = item.project !== learning.project
            const active = !other && item.id === activeId
            return (
              <div key={item.project + item.id} className={'record' + (active ? ' current' : '')}>
                <button className="record-title" data-testid={other ? 'history-foreign' : 'history-item'} data-id={item.id}
                  aria-current={active ? 'true' : undefined} title={item.title}
                  onClick={() => pick(item, filter === 'quizzes' ? 'quiz' : 'lesson')}>
                  {all && <span className="record-meta"><FolderGit2 />
                    <span>{item.repo} · {other ? item.project.slice(0,6) + ' · ' + tr('readonly') : tr('current')}</span>
                  </span>}
                  <span className="record-meta"><GitCommitHorizontal />
                    <span>{item.label}</span><time>{stamp(item.createdAt)}</time>
                  </span>
                  <strong>{item.title}</strong>
                </button>
                {displayed.map(q =>
                  <div key={q.id} className="question-row">
                    <button title={q.question} data-testid="history-question" data-id={q.id}
                      onClick={() => pick(item, 'ask', q.id)}>
                      <MessageSquare /><span>{q.question}</span>
                    </button>
                    {!other && <Tool className="practice-link" label={tr('fromHistory')} data-testid="history-practice" data-id={q.id}
                      onClick={() => { send({ type: 'quiz', id: item.id, sourceId: q.id }); showRecord() }}>
                      <ListChecks />{tr('quiz')}
                    </Tool>}
                  </div>
                )}
                {(questions.length > displayed.length || item.quizCount > 0) && <div className="record-counts">
                  {questions.length > displayed.length && <button onClick={() => pick(item, 'ask')}>
                    <CircleHelp />{tr('questionCount', questions.length)}
                  </button>}
                  {item.quizCount > 0 && <button onClick={() => pick(item, 'quiz')}>
                    <ListChecks />{tr('quizCount', item.quizCount)}
                  </button>}
                </div>}
              </div>
            )
          })}
        </Tabs.Content>
      </Tabs.Root>
      <footer><LockKeyhole />{all ? tr('otherLocal') : tr('savedLocally')}</footer>
    </aside>
  )
}

export default React.memo(History)
