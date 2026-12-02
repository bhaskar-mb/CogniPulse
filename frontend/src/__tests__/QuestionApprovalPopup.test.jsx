import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import QuestionApprovalPopup from '../components/QuestionApprovalPopup'
import TextQuestionApprovalPopup from '../components/TextQuestionApprovalPopup'

describe('Approval Popups under React.StrictMode — 2-question sequential launch', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.clearAllTimers()
    jest.useRealTimers()
  })

  const twoQuestions = [
    {
      id: 'q1',
      type: 'MCQ',
      question: 'First Question?',
      options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }],
      timeToAnswer: 2
    },
    {
      id: 'q2',
      type: 'TF',
      question: 'Second Question.',
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }],
      timeToAnswer: 2
    }
  ]

  it('QuestionApprovalPopup advances from Q1 to Q2 (not skipping Q2) under StrictMode when Q1 timer ends', () => {
    const onApprove = jest.fn()
    const onReject = jest.fn()
    const onClose = jest.fn()
    const onComplete = jest.fn()

    render(
      <React.StrictMode>
        <QuestionApprovalPopup
          questions={twoQuestions}
          onApprove={onApprove}
          onReject={onReject}
          onClose={onClose}
          onComplete={onComplete}
        />
      </React.StrictMode>
    )

    expect(screen.getByText('First Question?')).toBeInTheDocument()
    fireEvent.click(screen.getByText(/Approve & Launch/i))
    expect(onApprove).toHaveBeenCalledTimes(1)
    expect(onApprove).toHaveBeenLastCalledWith(expect.objectContaining({ question: 'First Question?' }))

    // Let Q1's 2s timer finish + 300ms auto-advance delay
    act(() => {
      jest.advanceTimersByTime(2400)
    })

    // Must land on Q2, NOT crash or skip past Q2
    expect(screen.getByText('Second Question.')).toBeInTheDocument()
    expect(onComplete).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText(/Approve & Launch/i))
    expect(onApprove).toHaveBeenCalledTimes(2)
    expect(onApprove).toHaveBeenLastCalledWith(expect.objectContaining({ question: 'Second Question.' }))
  })

  it('TextQuestionApprovalPopup advances from Q1 to Q2 (not skipping Q2) under StrictMode when Q1 timer ends', () => {
    const onApprove = jest.fn()
    const onReject = jest.fn()
    const onClose = jest.fn()
    const onNext = jest.fn()

    render(
      <React.StrictMode>
        <TextQuestionApprovalPopup
          questions={twoQuestions}
          onApprove={onApprove}
          onReject={onReject}
          onClose={onClose}
          onNext={onNext}
          isLast={true}
        />
      </React.StrictMode>
    )

    expect(screen.getByText('First Question?')).toBeInTheDocument()
    fireEvent.click(screen.getByText(/Launch to Class/i))
    expect(onApprove).toHaveBeenCalledTimes(1)

    act(() => {
      jest.advanceTimersByTime(2400)
    })

    expect(screen.getByText('Second Question.')).toBeInTheDocument()
    expect(onNext).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText(/Launch to Class/i))
    expect(onApprove).toHaveBeenCalledTimes(2)
    expect(onApprove).toHaveBeenLastCalledWith(expect.objectContaining({ question: 'Second Question.' }))
  })
})
