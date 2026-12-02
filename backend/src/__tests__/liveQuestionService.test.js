import { jest } from '@jest/globals'

const mockRooms = new Map()
const mockQuestions = new Map()
const mockRoomLiveCalls = []

jest.unstable_mockModule('../models/Room.js', () => ({
  default: {
    findById: (id) => ({
      select: () => ({
        lean: async () => mockRooms.get(String(id)) || null
      })
    }),
    updateOne: async ({ _id }, update) => {
      const r = mockRooms.get(String(_id))
      if (r && update.currentQuestion !== undefined) {
        r.currentQuestion = update.currentQuestion
      }
      return { acknowledged: true }
    }
  }
}))

jest.unstable_mockModule('../models/Question.js', () => ({
  default: {
    findById: (id) => ({
      select: () => ({
        lean: async () => mockQuestions.get(String(id)) || null
      })
    }),
    find: (filter) => ({
      select: () => ({
        lean: async () => {
          const out = []
          for (const q of mockQuestions.values()) {
            if (String(q.roomId) !== String(filter.roomId)) continue
            if (filter.status && q.status !== filter.status) continue
            if (filter._id?.$ne && String(q._id) === String(filter._id.$ne)) continue
            if (filter.closeAt?.$gt && !(q.closeAt && new Date(q.closeAt).getTime() > filter.closeAt.$gt.getTime())) continue
            out.push(q)
          }
          return out
        }
      }),
      sort: () => ({
        lean: async () => {
          const out = []
          for (const q of mockQuestions.values()) {
            if (String(q.roomId) !== String(filter.roomId)) continue
            if (filter.status && q.status !== filter.status) continue
            if (filter.$or) {
              const matches = filter.$or.some(clause => {
                if (clause._id) return String(q._id) === String(clause._id)
                if (clause.closeAt?.$gt) return q.closeAt && new Date(q.closeAt).getTime() > clause.closeAt.$gt.getTime()
                return false
              })
              if (!matches) continue
            }
            out.push(q)
          }
          return out.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
        }
      })
    }),
    updateOne: async ({ _id }, update) => {
      const q = mockQuestions.get(String(_id))
      if (q && update.$set) {
        Object.assign(q, update.$set)
      }
      return { acknowledged: true }
    }
  }
}))

jest.unstable_mockModule('../services/roomLiveCache.js', () => ({
  setRoomLive: async (roomId, questionId) => {
    mockRoomLiveCalls.push({ roomId: String(roomId), questionId: String(questionId) })
  }
}))

const {
  setLiveQuestion,
  sanitizeQuestionForStudents,
  getOpenLiveQuestions,
  normalizeQuestionType,
  normalizeQuestionDifficulty,
  normalizeQuestionOptions
} = await import('../services/liveQuestionService.js')

describe('liveQuestionService', () => {
  beforeEach(() => {
    mockRooms.clear()
    mockQuestions.clear()
    mockRoomLiveCalls.length = 0
  })

  it('sanitizeQuestionForStudents strips explanation and isCorrect flags', () => {
    const sanitized = sanitizeQuestionForStudents({
      _id: 'q1',
      question: '2+2?',
      explanation: 'Basic arithmetic',
      options: [
        { text: '3', isCorrect: false },
        { text: '4', isCorrect: true }
      ]
    })
    expect(sanitized.explanation).toBeUndefined()
    expect(sanitized.options).toEqual([{ text: '3' }, { text: '4' }])
  })

  it('preserves Q1 answering window when Q2 is launched immediately after Q1', async () => {
    const now = Date.now()
    mockRooms.set('room1', { _id: 'room1', currentQuestion: null })
    mockQuestions.set('q1', { _id: 'q1', roomId: 'room1', status: 'approved', timeToAnswer: 30, createdAt: new Date(now), closeAt: null })
    mockQuestions.set('q2', { _id: 'q2', roomId: 'room1', status: 'approved', timeToAnswer: 30, createdAt: new Date(now + 50), closeAt: null })

    await setLiveQuestion('room1', 'q1')
    expect(mockRooms.get('room1').currentQuestion).toBe('q1')

    await setLiveQuestion('room1', 'q2')
    expect(mockRooms.get('room1').currentQuestion).toBe('q2')

    const q1 = mockQuestions.get('q1')
    // Q1 must remain answerable for at least its 30s window + 10s grace (~40s), not cut to 10s
    expect(q1.closeAt.getTime()).toBeGreaterThanOrEqual(now + 39000)
    expect(mockQuestions.get('q2').closeAt).toBeNull()

    const open = await getOpenLiveQuestions('room1', 'q2')
    expect(open.map(q => q._id)).toEqual(['q1', 'q2'])
  })

  it('stacks closeAt windows when 3 questions are launched back-to-back', async () => {
    const now = Date.now()
    mockRooms.set('room1', { _id: 'room1', currentQuestion: null })
    mockQuestions.set('q1', { _id: 'q1', roomId: 'room1', status: 'approved', timeToAnswer: 30, createdAt: new Date(now), closeAt: null })
    mockQuestions.set('q2', { _id: 'q2', roomId: 'room1', status: 'approved', timeToAnswer: 30, createdAt: new Date(now + 50), closeAt: null })
    mockQuestions.set('q3', { _id: 'q3', roomId: 'room1', status: 'approved', timeToAnswer: 30, createdAt: new Date(now + 100), closeAt: null })

    await setLiveQuestion('room1', 'q1')
    await setLiveQuestion('room1', 'q2')
    await setLiveQuestion('room1', 'q3')

    expect(mockQuestions.get('q1').closeAt.getTime()).toBeGreaterThanOrEqual(now + 39000)
    expect(mockQuestions.get('q2').closeAt.getTime()).toBeGreaterThanOrEqual(now + 69000)
    expect(mockQuestions.get('q3').closeAt).toBeNull()
  })

  it('prevents an out-of-order late event from reverting currentQuestion to an older question', async () => {
    const now = Date.now()
    mockRooms.set('room1', { _id: 'room1', currentQuestion: null })
    mockQuestions.set('q1', { _id: 'q1', roomId: 'room1', status: 'approved', timeToAnswer: 30, createdAt: new Date(now), closeAt: null })
    mockQuestions.set('q2', { _id: 'q2', roomId: 'room1', status: 'approved', timeToAnswer: 30, createdAt: new Date(now + 100), closeAt: null })

    await setLiveQuestion('room1', 'q2')
    await setLiveQuestion('room1', 'q1')

    expect(mockRooms.get('room1').currentQuestion).toBe('q2')
  })

  it('normalizes question type, difficulty, and options so Q2 never fails Mongoose enum validation', () => {
    expect(normalizeQuestionType('T/F')).toBe('TF')
    expect(normalizeQuestionType('True/False')).toBe('TF')
    expect(normalizeQuestionType('Multiple Choice')).toBe('MCQ')
    expect(normalizeQuestionType('multi-select')).toBe('MSQ')
    expect(normalizeQuestionDifficulty('Medium')).toBe('medium')
    expect(normalizeQuestionDifficulty('UNKNOWN')).toBe('medium')
    expect(normalizeQuestionOptions([{ text: '' }, { text: 'Yes', isCorrect: true }], 'MCQ')).toEqual([
      { text: 'Option A', isCorrect: true },
      { text: 'Option B', isCorrect: false }
    ])
  })
})
