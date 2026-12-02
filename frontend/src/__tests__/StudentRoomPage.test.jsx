import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

const mockNavigate = jest.fn()
jest.mock('react-router-dom', () => ({
  useParams: () => ({ roomCode: 'ABC123' }),
  useNavigate: () => mockNavigate
}))

jest.mock('../config.js', () => ({ API_URL: '/api', SOCKET_URL: 'http://localhost', SOCKET_PATH: '/socket.io' }))

function makeSocket() {
  const handlers = {}
  return {
    on: (e, fn) => { (handlers[e] = handlers[e] || []).push(fn) },
    off: (e, fn) => {
      if (!handlers[e]) return
      if (!fn) { delete handlers[e]; return }
      handlers[e] = handlers[e].filter(x => x !== fn)
    },
    emit: (e, p) => {
      if (e === 'room:join') {
        ;(handlers['room:joined'] || []).forEach(fn => fn({ roomCode: p.roomCode, roomId: 'room1' }))
      }
    },
    serverEmit: (e, p) => { (handlers[e] || []).forEach(fn => fn(p)) }
  }
}

const mockSocketState = { socket: null }
const mockJoinRoomByCode = jest.fn()

jest.mock('../stores/authStore', () => () => ({
  user: { _id: 'student1', name: 'Student One', role: 'student' },
  token: 'tok123',
  logout: jest.fn()
}))

jest.mock('../stores/socketStore', () => () => ({
  socket: mockSocketState.socket,
  isConnected: true,
  joinRoom: (roomCode, userId) => mockSocketState.socket?.emit('room:join', { roomCode, userId }),
  leaveRoom: jest.fn()
}))

jest.mock('../stores/roomStore', () => () => ({
  joinRoomByCode: (...args) => mockJoinRoomByCode(...args),
  setAuthToken: jest.fn()
}))

jest.mock('../components/Sidebar', () => () => <div data-testid="sidebar" />)
jest.mock('../components/ThemeToggle', () => () => <div />)
jest.mock('../components/ProfileDropdown', () => () => <div />)
jest.mock('../components/Leaderboard', () => () => <div data-testid="leaderboard" />)
jest.mock('../components/ErrorBoundary', () => ({ children }) => <>{children}</>)
jest.mock('../components/YouTubeVideo', () => ({
  __esModule: true,
  default: () => <div />,
  extractYouTubeId: () => null
}))
jest.mock('../components/StudentClassFeedback', () => () => <div />)
jest.mock('../hooks/useIsMobile', () => () => false)

import StudentRoomPage from '../pages/StudentRoomPage'

describe('StudentRoomPage — multi-question launch & queue', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.spyOn(Math, 'random').mockReturnValue(0) // 0ms submit jitter
    mockSocketState.socket = makeSocket()
    mockJoinRoomByCode.mockResolvedValue({ _id: 'room1', name: 'Physics', code: 'ABC123', settings: { mode: 'normal' } })
  })

  afterEach(() => {
    jest.restoreAllMocks()
    jest.clearAllTimers()
    jest.useRealTimers()
    delete global.fetch
  })

  it('queues Q2 when teacher launches 2 questions back-to-back and delivers Q2 after student submits Q1', async () => {
    const submittedPayloads = []
    global.fetch = jest.fn(async (url, opts) => {
      if (url.includes('/responses/room/')) {
        return { ok: true, json: async () => ({ success: true, questions: [] }) }
      }
      if (url.endsWith('/responses') && opts?.method === 'POST') {
        submittedPayloads.push(JSON.parse(opts.body))
        return { ok: true, json: async () => ({ success: true }) }
      }
      return { ok: true, json: async () => ({}) }
    })

    render(<StudentRoomPage />)
    expect(await screen.findByText('Room: Physics')).toBeInTheDocument()

    const q1 = {
      _id: 'q1',
      type: 'MCQ',
      question: 'First Question?',
      options: [{ text: 'A1' }, { text: 'B1' }],
      timeToAnswer: 30
    }
    const q2 = {
      _id: 'q2',
      type: 'TF',
      question: 'Second Question.',
      options: [{ text: 'True' }, { text: 'False' }],
      timeToAnswer: 30
    }

    // Teacher launches Q1 and Q2 back-to-back (plus duplicate socket events)
    act(() => {
      mockSocketState.socket.serverEmit('new_question', q1)
      mockSocketState.socket.serverEmit('question:started', { questionId: 'q1', question: q1, timer: 30 })
      mockSocketState.socket.serverEmit('new_question', q2)
      mockSocketState.socket.serverEmit('question:started', { questionId: 'q2', question: q2, timer: 30 })
    })

    // Student sees Q1 first and knows Q2 is queued
    expect(screen.getByText('First Question?')).toBeInTheDocument()
    expect(screen.getByText(/\+1 more question queued/i)).toBeInTheDocument()

    // Select an option on Q1 and verify duplicate Q1 event does NOT clear selection
    fireEvent.click(screen.getByText('A1'))
    act(() => {
      mockSocketState.socket.serverEmit('new_question', q1)
    })

    // Submit Q1
    await act(async () => {
      fireEvent.click(screen.getByText('Submit Answer'))
      await Promise.resolve()
    })

    expect(submittedPayloads).toHaveLength(1)
    expect(submittedPayloads[0].questionId).toBe('q1')

    // Q2 is now active and answerable
    expect(screen.getByText('Second Question.')).toBeInTheDocument()

    fireEvent.click(screen.getByText('True'))
    await act(async () => {
      fireEvent.click(screen.getByText('Submit Answer'))
      await Promise.resolve()
    })

    expect(submittedPayloads).toHaveLength(2)
    expect(submittedPayloads[1].questionId).toBe('q2')
  })

  it('advances to queued Q2 automatically when Q1 timer expires', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ success: true, questions: [] })
    }))

    render(<StudentRoomPage />)
    expect(await screen.findByText('Room: Physics')).toBeInTheDocument()

    const q1 = { _id: 'q1', type: 'MCQ', question: 'Timed Q1?', options: [{ text: 'A' }, { text: 'B' }], timeToAnswer: 2 }
    const q2 = { _id: 'q2', type: 'MCQ', question: 'Timed Q2?', options: [{ text: 'C' }, { text: 'D' }], timeToAnswer: 30 }

    act(() => {
      mockSocketState.socket.serverEmit('new_question', q1)
      mockSocketState.socket.serverEmit('new_question', q2)
    })

    expect(screen.getByText('Timed Q1?')).toBeInTheDocument()

    // Advance 2 seconds so Q1 timer expires -> setTimeout(0) advances to Q2
    await act(async () => {
      jest.advanceTimersByTime(2050)
      await Promise.resolve()
    })

    expect(screen.getByText('Timed Q2?')).toBeInTheDocument()
  })

  it('recovers 2 open unanswered questions in chronological order via fetchPastResponses', async () => {
    const q1 = { _id: 'q1', type: 'MCQ', question: 'Recovered Q1?', options: [{ text: 'A' }, { text: 'B' }], timeToAnswer: 30, resultPending: true, answered: false }
    const q2 = { _id: 'q2', type: 'MCQ', question: 'Recovered Q2?', options: [{ text: 'C' }, { text: 'D' }], timeToAnswer: 30, resultPending: true, answered: false }

    // API returns newest-first [q2, q1]
    global.fetch = jest.fn(async (url) => {
      if (url.includes('/responses/room/')) {
        return { ok: true, json: async () => ({ success: true, questions: [q2, q1] }) }
      }
      return { ok: true, json: async () => ({}) }
    })

    render(<StudentRoomPage />)
    expect(await screen.findByRole('heading', { name: 'Recovered Q1?' })).toBeInTheDocument()
    expect(screen.getByText(/\+1 more question queued/i)).toBeInTheDocument()
  })
})
