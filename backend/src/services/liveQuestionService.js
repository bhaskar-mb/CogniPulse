import { setRoomLive } from './roomLiveCache.js'

const DEFAULT_GRACE_MS = 10000
const VALID_TYPES = new Set(['MCQ', 'TF', 'MSQ', 'CODING', 'CONCEPT'])
const VALID_DIFFICULTIES = new Set(['easy', 'medium', 'hard'])

export function normalizeQuestionType(rawType, fallback = 'MCQ') {
  const fb = VALID_TYPES.has(String(fallback || '').toUpperCase()) ? String(fallback).toUpperCase() : 'MCQ'
  if (!rawType) return fb
  const upper = String(rawType).trim().toUpperCase()
  if (VALID_TYPES.has(upper)) return upper
  if (upper === 'T/F' || upper === 'TRUE/FALSE' || upper === 'TRUE_FALSE' || upper === 'TRUEFALSE' || upper === 'BOOLEAN' || upper === 'TRUE OR FALSE') {
    return 'TF'
  }
  if (upper === 'MULTIPLE CHOICE' || upper === 'MULTIPLE_CHOICE' || upper === 'SINGLE' || upper === 'SINGLE CHOICE') {
    return 'MCQ'
  }
  if (upper === 'MULTIPLE SELECT' || upper === 'MULTIPLE_SELECT' || upper === 'MULTI-SELECT' || upper === 'MULTI_SELECT' || upper === 'MULTI ANSWER' || upper === 'MULTI_ANSWER') {
    return 'MSQ'
  }
  if (upper.includes('CODE') || upper.includes('CODING')) return 'CODING'
  if (upper.includes('CONCEPT')) return 'CONCEPT'
  return fb
}

export function normalizeQuestionDifficulty(rawDifficulty, fallback = 'medium') {
  const fb = VALID_DIFFICULTIES.has(String(fallback || '').toLowerCase()) ? String(fallback).toLowerCase() : 'medium'
  if (!rawDifficulty) return fb
  const lower = String(rawDifficulty).trim().toLowerCase()
  if (VALID_DIFFICULTIES.has(lower)) return lower
  return fb
}

export function normalizeQuestionOptions(options, type = 'MCQ') {
  const arr = Array.isArray(options) ? options : []
  const cleaned = arr
    .map((o, idx) => {
      if (typeof o === 'string') {
        const text = o.trim()
        return text ? { text, isCorrect: idx === 0 } : null
      }
      if (o && typeof o === 'object') {
        const text = String(o.text ?? o.option ?? '').trim()
        return text ? { text, isCorrect: Boolean(o.isCorrect || o.correct) } : null
      }
      return null
    })
    .filter(Boolean)

  if (type === 'TF') {
    const t = cleaned.find(o => o.text.toLowerCase() === 'true')
    const f = cleaned.find(o => o.text.toLowerCase() === 'false')
    if (t && f) {
      return [
        { text: 'True', isCorrect: Boolean(t.isCorrect) },
        { text: 'False', isCorrect: Boolean(f.isCorrect) }
      ]
    }
  }

  if (cleaned.length >= 2) return cleaned
  return [
    { text: 'Option A', isCorrect: true },
    { text: 'Option B', isCorrect: false }
  ]
}

function getGraceMs() {
  return Number(process.env.POLL_RESPONSE_GRACE_MS) || DEFAULT_GRACE_MS
}

// Mark which question is CURRENTLY LIVE for a room. Set on every launch and NEVER cleared: the read
// endpoints withhold the correct answer of `currentQuestion` from students while it is live, and it
// stays the current one until the NEXT launch overwrites it (or the room ends). This is the only
// desync-safe "poll is live" signal — a per-student/teacher timer can't be, since each student runs
// their own answering window.
export async function setLiveQuestion(roomId, questionId) {
  try {
    const Room = (await import('../models/Room.js')).default
    const Question = (await import('../models/Question.js')).default
    const GRACE = getGraceMs()

    const room = await Room.findById(roomId).select('currentQuestion').lean()
    const outgoing = room?.currentQuestion
    if (outgoing && String(outgoing) !== String(questionId)) {
      const [outDoc, inDoc] = await Promise.all([
        Question.findById(outgoing).select('createdAt timeToAnswer').lean(),
        Question.findById(questionId).select('createdAt').lean()
      ])
      // Guard against out-of-order late socket events reverting a newer live question back to an older one.
      if (outDoc?.createdAt && inDoc?.createdAt && new Date(inDoc.createdAt).getTime() < new Date(outDoc.createdAt).getTime()) {
        return
      }
      const nowMs = Date.now()
      const createdMs = outDoc?.createdAt ? new Date(outDoc.createdAt).getTime() : nowMs
      const windowMs = (Number(outDoc?.timeToAnswer) || 30) * 1000
      // If multiple questions were launched back-to-back, preserve the outgoing poll's remaining
      // answering window (and stack after any still-open earlier queued polls) so students who
      // answer them sequentially don't hit a premature 409 poll_closed.
      const openEarlier = await Question.find({
        roomId,
        status: 'approved',
        closeAt: { $gt: new Date(nowMs) },
        _id: { $ne: outgoing }
      }).select('closeAt').lean()
      const maxEarlierCloseMs = openEarlier.reduce((max, q) => {
        const t = q.closeAt ? new Date(q.closeAt).getTime() : 0
        return t > max ? t : max
      }, 0)
      const closeAtMs = Math.max(
        nowMs + GRACE,
        createdMs + windowMs + GRACE,
        maxEarlierCloseMs ? maxEarlierCloseMs + windowMs : 0
      )
      await Question.updateOne({ _id: outgoing }, { $set: { closeAt: new Date(closeAtMs) } })
    }
    // The incoming poll is now live — clear any stale closeAt (e.g. if it is being re-launched).
    await Question.updateOne({ _id: questionId }, { $set: { closeAt: null } })
    await Room.updateOne({ _id: roomId }, { currentQuestion: questionId })
    // Refresh the shared room-live cache so POST /responses can check the live poll without a Mongo
    // read per submit (see services/roomLiveCache.js). Launch is the sole writer of this value.
    await setRoomLive(roomId, questionId)
  } catch { /* non-fatal */ }
}

// Remove answer-revealing fields (which option is correct, and the explanation) from a question
// before it is broadcast to STUDENTS on launch. Students receive this over the socket, so leaving
// the answer in it lets them read `isCorrect` straight from the browser's WS frames. Removing it
// breaks nothing: the teacher renders from its own local copy, scoring is computed server-side from
// the submitted option index, and the answer is revealed afterwards through the results path. Option
// order/count are preserved (students submit answers by index).
export function sanitizeQuestionForStudents(q) {
  if (!q || typeof q !== 'object') return q
  const obj = typeof q.toObject === 'function' ? q.toObject() : { ...q }
  const { explanation, ...rest } = obj
  if (Array.isArray(rest.options)) {
    rest.options = rest.options.map(o =>
      (o && typeof o === 'object') ? (({ isCorrect, ...opt }) => opt)(o) : o
    )
  }
  return rest
}

// Return all currently open approved questions for a room in chronological order (oldest first):
// any superseded question whose answering window (closeAt - GRACE) hasn't elapsed yet, plus
// room.currentQuestion. Used for late-join / reconnect socket recovery when 2+ questions were launched.
export async function getOpenLiveQuestions(roomId, currentQuestionId) {
  const Question = (await import('../models/Question.js')).default
  const GRACE = getGraceMs()
  const cutoff = new Date(Date.now() + GRACE)
  const orClauses = [{ closeAt: { $gt: cutoff } }]
  if (currentQuestionId) {
    orClauses.push({ _id: currentQuestionId })
  }
  return Question.find({
    roomId,
    status: 'approved',
    $or: orClauses
  }).sort({ createdAt: 1 }).lean()
}
