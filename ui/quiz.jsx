import { tr } from './i18n'
import React, { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, CircleCheck, CircleX, Eye, ListChecks, RotateCcw, Shuffle } from 'lucide-react'
import { Prose, References } from './parts'

const letter = index => String.fromCharCode(65 + index)

function Exercise({ quiz, send, question, showSource, skip, busy, generate }) {
  const { attempts, revealed, feedback, correct } = quiz
  const [choice, choose] = useState(null)
  const [retry, setRetry] = useState(false)
  const result = useRef(null)
  const group = useRef(null)
  const lastCount = useRef(attempts.length)
  const wasRevealed = useRef(revealed)
  const showAnswer = !retry && (revealed || attempts.length > 0)
  const answer = showAnswer ? attempts.at(-1) : choice
  const right = answer === correct

  useEffect(() => {
    if (attempts.length !== lastCount.current || revealed !== wasRevealed.current) {
      lastCount.current = attempts.length
      wasRevealed.current = revealed
      setRetry(false)
      requestAnimationFrame(() => result.current?.focus())
    }
  }, [attempts.length, revealed])

  function retryQuiz() {
    choose(null)
    setRetry(true)
    requestAnimationFrame(() => group.current?.querySelector('input')?.focus())
  }

  return (
    <article className="exercise">
      {question && <button className="origin" title={tr('backQuestion')} onClick={showSource}>
        <span>{tr('fromQuestion')}</span>{question}
      </button>}
      <div className="stem" data-testid="quiz-stem" id="quiz-stem"><Prose>{quiz.stem}</Prose></div>
      <fieldset ref={group} aria-labelledby="quiz-stem" disabled={busy || showAnswer}>
        {quiz.options.map((text, index) => {
          const selected = answer === index
          const outcome = showAnswer && correct === index ? 'correct' : showAnswer && selected ? 'wrong' : ''
          return (
            <label key={index} className={'option ' + outcome + (selected ? ' chosen' : '')}>
              <input name="answer" data-testid="option" data-index={index} type="radio"
                checked={selected} onChange={() => choose(index)} />
              <span className="letter">{letter(index)}</span>
              <Prose>{text}</Prose>
              {outcome === 'correct' ? <CircleCheck /> : outcome === 'wrong' ? <CircleX /> :
                selected && <Check />}
            </label>
          )
        })}
      </fieldset>
      {!showAnswer ? (
        <div className="actions">
          <button className="primary" data-testid="submit" disabled={busy || choice == null}
            onClick={() => send({ type: 'answer', quizId: quiz.id, index: choice, attempt: attempts.length })}>
            {tr('submit')}
          </button>
          <button className="link" data-testid="reveal" disabled={busy}
            onClick={() => retry ? setRetry(false) : send({ type: 'reveal', quizId: quiz.id })}>
            <Eye />{tr('reveal')}
          </button>
          <button data-testid="skip" className="link muted" onClick={skip}>{tr('skip')}</button>
        </div>
      ) : (
        <>
          <section data-testid="feedback" ref={result} tabIndex="-1" className="result" aria-live="polite">
            <h3>
              {!attempts.length ? <Eye /> : right ? <CircleCheck className="right" /> : <CircleX className="incorrect" />}
              {!attempts.length ? tr('shown') : right ? tr('right') : tr('again')}
              <span>{tr('correct', letter(correct))}</span>
            </h3>
            {answer != null && feedback?.[answer] && <Prose>{feedback[answer]}</Prose>}
            <Prose>{quiz.explanation}</Prose>
            <References refs={quiz.refs} send={send} />
            {attempts.length > 1 && <p className="caption">{tr('attempts')}{attempts.map(letter).join(' → ')}</p>}
            {revealed && <p className="caption">{tr('unscored')}</p>}
          </section>
          <div className="actions">
            {!right && <button className="secondary" data-testid="retry-quiz" disabled={busy} onClick={retryQuiz}>
              <RotateCcw />{tr('tryAgain')}
            </button>}
            <button className="primary" disabled={busy} onClick={generate}><Shuffle />{tr('anotherQuiz')}</button>
          </div>
        </>
      )}
    </article>
  )
}

export default function Quiz({ active, send, selectTab, busy, targetId }) {
  const { quizzes, id, messages } = active
  const quiz = quizzes.find(item => item.id === targetId) || quizzes.at(-1)
  const generate = sourceId => send({ type: 'quiz', id, sourceId })
  const skip = () => selectTab('lesson')
  if (busy === 'quiz') return <div className="loading" aria-hidden="true"><span className="skeleton" /></div>
  if (!quiz) return (
    <div className="first-question">
      <h2><ListChecks />{tr('apply')}</h2>
      <p>{tr('testConcept', active.lesson.concept)}</p>
      <button data-testid="new-quiz" className="primary" disabled={!!busy} onClick={() => generate()}>
        {tr('generate')}
      </button>
      {messages.length > 0 && <div className="quiz-sources">
        <h3>{tr('fromAsk')}</h3>
        {[...messages].reverse().map(m =>
          <button key={m.id} className="suggestion" disabled={!!busy}
            onClick={() => generate(m.id)}><ListChecks />{m.question}</button>
        )}
      </div>}
    </div>
  )
  return (
    <div>
      <div className="quiz-tools">
        <div className="select-wrap">
          <select aria-label={tr('switchQuiz')} data-testid="quiz-history" value={quiz.id}
            onChange={e => selectTab('quiz', e.target.value)}>
            {quizzes.map((q, i) =>
              <option key={q.id} value={q.id}>{tr('quizNumber', i + 1)} · {q.stem.slice(0, 36)}</option>
            )}
          </select>
          <ChevronDown />
        </div>
        <button data-testid="new-quiz" className="link" disabled={!!busy} onClick={() => generate()}>
          <ListChecks />{tr('newQuiz')}
        </button>
      </div>
      <Exercise key={quiz.id} quiz={quiz} send={send}
        question={messages.find(m => m.id === quiz.sourceId)?.question}
        showSource={() => selectTab('ask', quiz.sourceId)}
        skip={skip} busy={!!busy} generate={() => generate(quiz.sourceId)} />
    </div>
  )
}
