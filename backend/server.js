const express = require('express')
const cors = require('cors')
const dotenv = require('dotenv')
const mongoose = require('mongoose')
const multer = require('multer')
const sharp = require('sharp')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const os = require('os')
const { Queue, Worker } = require('bullmq')
const Redis = require('ioredis')
const Ajv = require('ajv')
const pino = require('pino')
const pinoHttp = require('pino-http')

dotenv.config()

const app = express()
const logger = pino({ level: process.env.LOG_LEVEL || 'info' })
app.use(
  pinoHttp({
    logger,
    autoLogging: {
      ignore: (req) => {
        const url = req.url || ''
        if (req.method === 'OPTIONS' || req.method === 'HEAD') return true
        if (url.startsWith('/api/health')) return true
        if (/^\/api\/chapters\/[^/]+\/status(?:$|[/?])/.test(url)) return true
        return false
      },
    },
  })
)
app.use(cors({ origin: process.env.CORS_ORIGIN || '*' }))
app.use(express.json({ limit: '2mb' }))

const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/pic2text'
const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379'
const groqApiKeys = [
  process.env.GROQ_API_KEY,
  process.env.GROQ_API_KEY_2,
  process.env.GROQ_API_KEY_3,
].filter(Boolean)
let currentKeyIndex = 0
const groqBaseUrl = process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1/chat/completions'

mongoose.set('strictQuery', true)

const ProjectSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    description: { type: String, default: '' },
    status: { type: String, default: 'active' },
    lastAccessedAt: { type: Date },
  },
  { timestamps: true }
)

const ChapterSchema = new mongoose.Schema(
  {
    projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', index: true },
    chapterName: { type: String, required: true },
    chapterNumber: { type: Number, required: true },
    totalPages: { type: Number, required: true },
    lessonNames: { type: [String], default: [] },
    processing: {
      ocrStatus: { type: String, default: 'idle' },
      structureStatus: { type: String, default: 'idle' },
      ocrProgress: { type: Number, default: 0 },
      structureProgress: { type: Number, default: 0 },
      ocrPaused: { type: Boolean, default: false },
      lastError: { type: String, default: '' },
      lastUpdated: { type: Date, default: Date.now },
    },
    structuring: {
      model: { type: String, default: 'moonshotai/kimi-k2-instruct-0905' },
    },
    editedOcrText: { type: String, default: '' },
    jsonOutput: { type: String, default: '' },
    jsonChecksum: { type: String, default: '' },
    ocrTextChecksum: { type: String, default: '' },
    jsonMetadata: {
      processingTimestamp: { type: Date },
      lessonBoundaries: { type: [String], default: [] },
    },
  },
  { timestamps: true }
)

const ImageSchema = new mongoose.Schema(
  {
    chapterId: { type: mongoose.Schema.Types.ObjectId, ref: 'Chapter', index: true },
    filename: { type: String, required: true },
    contentType: { type: String, required: true },
    size: { type: Number, required: true },
    gridFsId: { type: mongoose.Schema.Types.ObjectId, required: true },
    pageNumber: { type: Number, required: true },
    rotation: { type: Number, default: 0 },
    status: { type: String, default: 'pending' },
    retries: { type: Number, default: 0 },
    ocrText: { type: String, default: '' },
    ocrChecksum: { type: String, default: '' },
    quality: {
      width: { type: Number, default: 0 },
      height: { type: Number, default: 0 },
      score: { type: Number, default: 0 },
      issues: { type: [String], default: [] },
    },
  },
  { timestamps: true }
)

ImageSchema.index({ chapterId: 1, pageNumber: 1 }, { unique: true })

const Project = mongoose.model('Project', ProjectSchema)
const Chapter = mongoose.model('Chapter', ChapterSchema)
const ImagePage = mongoose.model('ImagePage', ImageSchema)

let gfsBucket = null

const redis = new Redis(redisUrl, {
  maxRetriesPerRequest: null,
  enableOfflineQueue: false,
  retryStrategy: (times) => (times <= 1 ? 200 : null),
})
let redisErrorLogged = false
redis.on('error', (err) => {
  if (redisErrorLogged) return
  redisErrorLogged = true
  logger.warn({ err }, 'redis_connection_error')
})
const ocrQueue = new Queue('ocr-queue', {
  connection: redis,
  limiter: { max: 30, duration: 60000 },
})

const ajv = new Ajv({ allErrors: true })
const jsonSchema = {
  type: 'object',
  properties: {
    chapter_name: { type: 'string' },
    chapter_number: { type: 'number' },
    total_pages: { type: 'number' },
    processing_timestamp: { type: 'string' },
    lesson_boundaries: { type: 'array', items: { type: 'string' } },
    lessons: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          lesson_name: { type: 'string' },
          content: { type: 'string' },
          images: { type: 'array', items: { type: 'string' } },
        },
        required: ['lesson_name', 'content', 'images'],
      },
    },
  },
  required: ['chapter_name', 'chapter_number', 'total_pages', 'processing_timestamp', 'lesson_boundaries', 'lessons'],
}
const validateJson = ajv.compile(jsonSchema)

const upload = multer({
  storage: multer.diskStorage({
    destination: os.tmpdir(),
    filename: (req, file, cb) => {
      const unique = `${Date.now()}-${crypto.randomUUID()}`
      cb(null, `${unique}-${file.originalname}`)
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: 100 },
  fileFilter: (req, file, cb) => {
    if (!['image/jpeg', 'image/png'].includes(file.mimetype)) {
      return cb(new Error('INVALID_FILE_TYPE'))
    }
    cb(null, true)
  },
})

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const hashBuffer = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex')

const getImageBuffer = async (gridFsId) =>
  new Promise((resolve, reject) => {
    const chunks = []
    const stream = gfsBucket.openDownloadStream(gridFsId)
    stream.on('data', (chunk) => chunks.push(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(Buffer.concat(chunks)))
  })

const callGroq = async ({ model, messages, maxTokens = 4096, temperature = 0.1 }) => {
  const keysToTry = groqApiKeys.length || 1
  let lastError = null
  for (let attempt = 0; attempt < keysToTry; attempt += 1) {
    const keyIndex = (currentKeyIndex + attempt) % groqApiKeys.length
    const apiKey = groqApiKeys[keyIndex]
    if (!apiKey) break
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 120000)
    try {
      const payload = { model, messages, max_tokens: maxTokens, temperature }
      const body = JSON.stringify(payload)
      logger.debug({ bodyLength: body.length, keyIndex }, 'groq_request')
      const response = await fetch(groqBaseUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body,
        signal: controller.signal,
      })
      if (!response.ok) {
        const text = await response.text()
        if (response.status === 429 && attempt < keysToTry - 1) {
          logger.warn({ keyIndex, nextKey: (keyIndex + 1) % groqApiKeys.length }, 'rate_limit_rotating_key')
          continue
        }
        throw new Error(`GROQ_ERROR:${response.status}:${text}`)
      }
      const data = await response.json()
      const content = data?.choices?.[0]?.message?.content
      if (!content) throw new Error('GROQ_EMPTY_RESPONSE')
      const usage = data?.usage || {}
      currentKeyIndex = keyIndex
      return { content, usage }
    } catch (err) {
      lastError = err
      if ((err.message?.includes('429') || err.message?.includes('rate_limit')) && attempt < keysToTry - 1) {
        logger.warn({ keyIndex, attempt }, 'rate_limit_rotating_key_on_error')
        continue
      }
      throw err
    } finally {
      clearTimeout(timeout)
    }
  }
  currentKeyIndex = (currentKeyIndex + 1) % (groqApiKeys.length || 1)
  throw lastError || new Error('ALL_API_KEYS_RATE_LIMITED')
}

const normalizeJsonText = (text) => {
  let cleaned = text.trim()
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```[a-zA-Z]*\n?/, '').replace(/```$/, '').trim()
  }
  // Find the first '{' and its matching '}' by tracking depth (respecting strings)
  const start = cleaned.indexOf('{')
  if (start === -1) return cleaned
  let depth = 0
  let inStr = false
  let esc = false
  let end = -1
  for (let i = start; i < cleaned.length; i += 1) {
    const c = cleaned[i]
    if (esc) { esc = false; continue }
    if (c === '\\') { esc = true; continue }
    if (c === '"') { inStr = !inStr; continue }
    if (inStr) continue
    if (c === '{' || c === '[') depth += 1
    else if (c === '}' || c === ']') {
      depth -= 1
      if (depth === 0) { end = i; break }
    }
  }
  if (end !== -1) {
    cleaned = cleaned.slice(start, end + 1)
  } else {
    // No matching close found — take from start to end (truncated JSON, repair will handle)
    cleaned = cleaned.slice(start)
  }
  cleaned = cleaned.replace(/,\s*([}\]])/g, '$1')
  let result = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < cleaned.length; i += 1) {
    const char = cleaned[i]
    if (escaped) {
      escaped = false
      result += char
      continue
    }
    if (char === '\\') {
      escaped = true
      result += char
      continue
    }
    if (char === '"') {
      inString = !inString
      result += char
      continue
    }
    if (inString && (char === '\n' || char === '\r' || char === '\t')) {
      result += char === '\t' ? '\\t' : char === '\r' ? '\\r' : '\\n'
      continue
    }
    result += char
  }
  return result
}

const repairTruncatedJson = (text) => {
  let repaired = text.trim()
  // If we're inside an open string, close it
  let inStr = false
  let esc = false
  for (let i = 0; i < repaired.length; i += 1) {
    const c = repaired[i]
    if (esc) { esc = false; continue }
    if (c === '\\') { esc = true; continue }
    if (c === '"') { inStr = !inStr }
  }
  if (inStr) {
    repaired += '"'
  }
  // Remove a trailing comma if present
  repaired = repaired.replace(/,\s*$/, '')
  // Count open brackets/braces and close them
  const stack = []
  inStr = false
  esc = false
  for (let i = 0; i < repaired.length; i += 1) {
    const c = repaired[i]
    if (esc) { esc = false; continue }
    if (c === '\\') { esc = true; continue }
    if (c === '"') { inStr = !inStr; continue }
    if (inStr) continue
    if (c === '{') stack.push('}')
    else if (c === '[') stack.push(']')
    else if (c === '}' || c === ']') stack.pop()
  }
  while (stack.length > 0) {
    repaired += stack.pop()
  }
  return repaired
}

const safeJsonParse = (text) => {
  try {
    return JSON.parse(text)
  } catch (error) {
    try {
      const normalized = normalizeJsonText(text)
      return JSON.parse(normalized)
    } catch (innerError) {
      // Attempt repair of truncated JSON (e.g. from max_tokens cutoff)
      try {
        const normalized = normalizeJsonText(text)
        const repaired = repairTruncatedJson(normalized)
        return JSON.parse(repaired)
      } catch (repairError) {
        throw new Error(`INVALID_JSON:${repairError.message}`)
      }
    }
  }
}

const buildBaseJson = (chapter, lessonNames) => ({
  chapter_name: chapter.chapterName,
  chapter_number: chapter.chapterNumber,
  total_pages: chapter.totalPages,
  processing_timestamp: new Date().toISOString(),
  lesson_boundaries: lessonNames,
  lessons: lessonNames.map((name) => ({
    lesson_name: name,
    content: '',
    images: [],
  })),
})

const updateChapterOcrProgress = async (chapterId) => {
  const total = await ImagePage.countDocuments({ chapterId })
  const done = await ImagePage.countDocuments({ chapterId, status: 'done' })
  const progress = total === 0 ? 0 : Math.round((done / total) * 100)
  await Chapter.findByIdAndUpdate(chapterId, {
    'processing.ocrProgress': progress,
    'processing.ocrStatus': done === total ? 'done' : 'processing',
    'processing.lastUpdated': new Date(),
  })
}

const ensureProject = async (req, res, next) => {
  const project = await Project.findById(req.params.projectId || req.params.id)
  if (!project) {
    return res.status(404).json({ error: 'PROJECT_NOT_FOUND' })
  }
  req.project = project
  return next()
}

const ensureChapter = async (req, res, next) => {
  const chapter = await Chapter.findById(req.params.id)
  if (!chapter) {
    return res.status(404).json({ error: 'CHAPTER_NOT_FOUND' })
  }
  req.chapter = chapter
  return next()
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true })
})

app.post('/api/projects', async (req, res, next) => {
  try {
    const { name, description } = req.body
    if (!name) {
      return res.status(400).json({ error: 'MISSING_FIELDS' })
    }
    const project = await Project.create({
      name,
      description: description || '',
      lastAccessedAt: new Date(),
    })
    return res.status(201).json(project)
  } catch (err) {
    return next(err)
  }
})

app.get('/api/projects', async (req, res, next) => {
  try {
    const projects = await Project.find().sort({ createdAt: -1 })
    return res.json(projects)
  } catch (err) {
    return next(err)
  }
})

app.get('/api/projects/:id', ensureProject, async (req, res) => {
  await Project.findByIdAndUpdate(req.project._id, { lastAccessedAt: new Date() })
  res.json(req.project)
})

app.patch('/api/projects/:id', ensureProject, async (req, res, next) => {
  try {
    const update = req.body
    const project = await Project.findByIdAndUpdate(req.project._id, update, { new: true })
    return res.json(project)
  } catch (err) {
    return next(err)
  }
})

app.get('/api/projects/:projectId/chapters', ensureProject, async (req, res, next) => {
  try {
    const chapters = await Chapter.find({ projectId: req.project._id }).sort({ createdAt: -1 })
    return res.json(chapters)
  } catch (err) {
    return next(err)
  }
})

app.post('/api/chapters', async (req, res, next) => {
  try {
    const { chapterName, chapterNumber, totalPages, projectId } = req.body
    if (!chapterName || !chapterNumber || !totalPages) {
      return res.status(400).json({ error: 'MISSING_FIELDS' })
    }
    if (projectId) {
      const project = await Project.findById(projectId)
      if (!project) {
        return res.status(404).json({ error: 'PROJECT_NOT_FOUND' })
      }
    }
    const chapter = await Chapter.create({
      projectId: projectId || undefined,
      chapterName,
      chapterNumber,
      totalPages,
    })
    return res.status(201).json(chapter)
  } catch (err) {
    return next(err)
  }
})

app.get('/api/chapters', async (req, res, next) => {
  try {
    const filter = req.query.projectId ? { projectId: req.query.projectId } : {}
    const chapters = await Chapter.find(filter).sort({ createdAt: -1 })
    return res.json(chapters)
  } catch (err) {
    return next(err)
  }
})

app.get('/api/chapters/:id', ensureChapter, async (req, res) => {
  res.json(req.chapter)
})

app.patch('/api/chapters/:id', ensureChapter, async (req, res, next) => {
  try {
    const update = req.body
    const chapter = await Chapter.findByIdAndUpdate(req.params.id, update, { new: true })
    return res.json(chapter)
  } catch (err) {
    return next(err)
  }
})

app.post('/api/chapters/:id/lessons', ensureChapter, async (req, res, next) => {
  try {
    const { lessonNames } = req.body
    if (!Array.isArray(lessonNames)) {
      return res.status(400).json({ error: 'INVALID_LESSONS' })
    }
    const chapter = await Chapter.findByIdAndUpdate(
      req.params.id,
      { lessonNames },
      { new: true }
    )
    return res.json(chapter)
  } catch (err) {
    return next(err)
  }
})

app.post('/api/chapters/:id/images', ensureChapter, upload.array('images', 100), async (req, res, next) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: 'NO_FILES' })
    }
    const startingPage = Number(req.body.startingPage || 1)
    const rotation = Number(req.body.rotation || 0)
    const saved = []
    for (let i = 0; i < req.files.length; i += 1) {
      const file = req.files[i]
      const buffer = await fs.promises.readFile(file.path)
      const checksum = hashBuffer(buffer)
      const metadata = await sharp(buffer).metadata()
      const issues = []
      if ((metadata.width || 0) < 1000 || (metadata.height || 0) < 1000) {
        issues.push('LOW_RESOLUTION')
      }
      if (file.size < 50000) {
        issues.push('LOW_FILE_SIZE')
      }
      const score = Math.max(
        0,
        Math.min(100, Math.round(((metadata.width || 0) * (metadata.height || 0)) / 100000))
      )
      const pageNumber = startingPage + i
      const uploadStream = gfsBucket.openUploadStream(file.originalname, {
        contentType: file.mimetype,
        metadata: {
          chapterId: req.params.id,
          checksum,
        },
      })
      await new Promise((resolve, reject) => {
        fs.createReadStream(file.path)
          .pipe(uploadStream)
          .on('error', reject)
          .on('finish', resolve)
      })
      const imageDoc = await ImagePage.create({
        chapterId: req.params.id,
        filename: file.originalname,
        contentType: file.mimetype,
        size: file.size,
        gridFsId: uploadStream.id,
        pageNumber,
        rotation,
        quality: {
          width: metadata.width || 0,
          height: metadata.height || 0,
          score,
          issues,
        },
      })
      saved.push(imageDoc)
      await fs.promises.unlink(file.path)
    }
    await Chapter.findByIdAndUpdate(req.params.id, {
      'processing.ocrStatus': 'idle',
      'processing.ocrProgress': 0,
      'processing.lastUpdated': new Date(),
    })
    return res.status(201).json(saved)
  } catch (err) {
    return next(err)
  }
})

app.get('/api/chapters/:id/images', ensureChapter, async (req, res, next) => {
  try {
    const images = await ImagePage.find({ chapterId: req.params.id }).sort({ pageNumber: 1 })
    return res.json(images)
  } catch (err) {
    return next(err)
  }
})

app.get('/api/images/:id', async (req, res, next) => {
  try {
    const image = await ImagePage.findById(req.params.id)
    if (!image) {
      return res.status(404).json({ error: 'IMAGE_NOT_FOUND' })
    }
    res.setHeader('Content-Type', image.contentType)
    gfsBucket.openDownloadStream(image.gridFsId).pipe(res)
  } catch (err) {
    return next(err)
  }
})

app.patch('/api/images/:id', async (req, res, next) => {
  try {
    const { rotation } = req.body
    const image = await ImagePage.findByIdAndUpdate(
      req.params.id,
      { rotation: Number(rotation || 0) },
      { new: true }
    )
    if (!image) {
      return res.status(404).json({ error: 'IMAGE_NOT_FOUND' })
    }
    return res.json(image)
  } catch (err) {
    return next(err)
  }
})

app.delete('/api/images/:id', async (req, res, next) => {
  try {
    const image = await ImagePage.findById(req.params.id)
    if (!image) {
      return res.status(404).json({ error: 'IMAGE_NOT_FOUND' })
    }
    await gfsBucket.delete(image.gridFsId)
    await image.deleteOne()
    return res.json({ ok: true })
  } catch (err) {
    return next(err)
  }
})

app.patch('/api/chapters/:id/images/reorder', ensureChapter, async (req, res, next) => {
  try {
    const { orderedIds } = req.body
    if (!Array.isArray(orderedIds)) {
      return res.status(400).json({ error: 'INVALID_ORDER' })
    }
    const tempUpdates = orderedIds.map((id, index) => ({
      updateOne: {
        filter: { _id: id },
        update: { pageNumber: 10000 + index + 1 },
      },
    }))
    const finalUpdates = orderedIds.map((id, index) => ({
      updateOne: {
        filter: { _id: id },
        update: { pageNumber: index + 1 },
      },
    }))
    await ImagePage.bulkWrite(tempUpdates, { ordered: false })
    await ImagePage.bulkWrite(finalUpdates, { ordered: false })
    const images = await ImagePage.find({ chapterId: req.params.id }).sort({ pageNumber: 1 })
    return res.json(images)
  } catch (err) {
    return next(err)
  }
})

app.post('/api/chapters/:id/process/ocr', ensureChapter, async (req, res, next) => {
  try {
    if (!groqApiKeys.length) {
      return res.status(400).json({ error: 'MISSING_GROQ_KEY' })
    }
    const images = await ImagePage.find({ chapterId: req.params.id }).sort({ pageNumber: 1 })
    if (images.length === 0) {
      return res.status(400).json({ error: 'NO_IMAGES' })
    }
    await ImagePage.updateMany({ chapterId: req.params.id }, { status: 'pending', retries: 0 })
    await Chapter.findByIdAndUpdate(req.params.id, {
      'processing.ocrStatus': 'processing',
      'processing.ocrProgress': 0,
      'processing.ocrPaused': false,
      'processing.lastError': '',
      'processing.lastUpdated': new Date(),
    })
    for (const image of images) {
      await ocrQueue.add(
        'ocr-image',
        { imageId: image._id.toString(), chapterId: req.params.id },
        { attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: true }
      )
    }
    return res.json({ queued: images.length })
  } catch (err) {
    return next(err)
  }
})

// ── Pause / Resume / Restart / Abort endpoints ──────────────────────

app.post('/api/chapters/:id/process/ocr/abort', ensureChapter, async (req, res, next) => {
  try {
    await ocrQueue.obliterate({ force: true }).catch(() => {})
    await ImagePage.updateMany({ chapterId: req.params.id }, { status: 'pending', ocrText: '', ocrChecksum: '', retries: 0 })
    await Chapter.findByIdAndUpdate(req.params.id, {
      'processing.ocrStatus': 'idle',
      'processing.ocrProgress': 0,
      'processing.ocrPaused': false,
      'processing.lastError': '',
      'processing.lastUpdated': new Date(),
    })
    return res.json({ ok: true })
  } catch (err) { return next(err) }
})

app.post('/api/chapters/:id/process/ocr/pause', ensureChapter, async (req, res, next) => {
  try {
    await Chapter.findByIdAndUpdate(req.params.id, {
      'processing.ocrPaused': true,
      'processing.ocrStatus': 'paused',
      'processing.lastUpdated': new Date(),
    })
    return res.json({ ok: true })
  } catch (err) { return next(err) }
})

app.post('/api/chapters/:id/process/ocr/resume', ensureChapter, async (req, res, next) => {
  try {
    await Chapter.findByIdAndUpdate(req.params.id, {
      'processing.ocrPaused': false,
      'processing.ocrStatus': 'processing',
      'processing.lastUpdated': new Date(),
    })
    const pendingImages = await ImagePage.find({
      chapterId: req.params.id,
      status: { $in: ['pending', 'failed'] },
    }).sort({ pageNumber: 1 })
    for (const image of pendingImages) {
      await ocrQueue.add(
        'ocr-image',
        { imageId: image._id.toString(), chapterId: req.params.id },
        { attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: true }
      )
    }
    return res.json({ queued: pendingImages.length })
  } catch (err) { return next(err) }
})

app.post('/api/chapters/:id/process/ocr/restart', ensureChapter, async (req, res, next) => {
  try {
    if (!groqApiKeys.length) return res.status(400).json({ error: 'MISSING_GROQ_KEY' })
    const pendingImages = await ImagePage.find({
      chapterId: req.params.id,
      status: { $in: ['pending', 'failed'] },
    }).sort({ pageNumber: 1 })
    if (pendingImages.length === 0) return res.json({ queued: 0, message: 'ALL_DONE' })
    await Chapter.findByIdAndUpdate(req.params.id, {
      'processing.ocrStatus': 'processing',
      'processing.ocrPaused': false,
      'processing.lastError': '',
      'processing.lastUpdated': new Date(),
    })
    for (const image of pendingImages) {
      await ocrQueue.add(
        'ocr-image',
        { imageId: image._id.toString(), chapterId: req.params.id },
        { attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: true }
      )
    }
    return res.json({ queued: pendingImages.length })
  } catch (err) { return next(err) }
})

app.get('/api/chapters/:id/status', ensureChapter, async (req, res, next) => {
  try {
    const total = await ImagePage.countDocuments({ chapterId: req.params.id })
    const done = await ImagePage.countDocuments({ chapterId: req.params.id, status: 'done' })
    const failed = await ImagePage.countDocuments({ chapterId: req.params.id, status: 'failed' })
    const processing = await ImagePage.countDocuments({ chapterId: req.params.id, status: 'processing' })
    res.json({
      chapter: req.chapter,
      images: { total, done, failed, processing },
    })
  } catch (err) {
    return next(err)
  }
})

app.get('/api/chapters/:id/ocr-text', ensureChapter, async (req, res, next) => {
  try {
    // Return the user-edited text (with $$$$$$ markers) if it exists
    if (req.chapter.editedOcrText) {
      return res.json({ text: req.chapter.editedOcrText })
    }
    // Otherwise reconstruct from per-page OCR texts
    const images = await ImagePage.find({ chapterId: req.params.id }).sort({ pageNumber: 1 })
    const text = images
      .map((image) => `Page ${image.pageNumber}\n${image.ocrText || ''}`)
      .join('\n\n')
    return res.json({ text })
  } catch (err) {
    return next(err)
  }
})

app.patch('/api/chapters/:id/ocr-text', ensureChapter, async (req, res, next) => {
  try {
    const { text } = req.body
    if (typeof text !== 'string') {
      return res.status(400).json({ error: 'INVALID_TEXT' })
    }
    // Save the full edited text (with $$$$$$ markers etc.) on the chapter
    await Chapter.findByIdAndUpdate(req.params.id, { editedOcrText: text })
    // Also update per-page OCR texts if Page N markers are present
    const sections = text.split(/(?=^Page \d+$)/m).filter(Boolean)
    for (const section of sections) {
      const match = section.match(/^Page (\d+)\n?([\s\S]*)$/)
      if (!match) continue
      const pageNumber = parseInt(match[1], 10)
      const ocrText = match[2].trim()
      await ImagePage.findOneAndUpdate(
        { chapterId: req.params.id, pageNumber },
        { ocrText }
      )
    }
    return res.json({ ok: true })
  } catch (err) {
    return next(err)
  }
})

app.get('/api/chapters/:id/json', ensureChapter, async (req, res, next) => {
  try {
    return res.json({ json: req.chapter.jsonOutput, metadata: req.chapter.jsonMetadata })
  } catch (err) {
    return next(err)
  }
})

app.patch('/api/chapters/:id/json', ensureChapter, async (req, res, next) => {
  try {
    const { json } = req.body
    if (typeof json !== 'string') {
      return res.status(400).json({ error: 'INVALID_JSON' })
    }
    const checksum = hashBuffer(Buffer.from(json, 'utf-8'))
    const chapter = await Chapter.findByIdAndUpdate(
      req.params.id,
      { jsonOutput: json, jsonChecksum: checksum },
      { new: true }
    )
    return res.json({ json: chapter.jsonOutput, checksum: chapter.jsonChecksum })
  } catch (err) {
    return next(err)
  }
})

app.get('/api/chapters/:id/json/download', ensureChapter, async (req, res, next) => {
  try {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename=chapter-${req.params.id}.json`)
    return res.send(req.chapter.jsonOutput || '')
  } catch (err) {
    return next(err)
  }
})

// ── Manual Split: split OCR text by $$$$$$ markers into lessons ──────
app.post('/api/chapters/:id/process/manual-split', ensureChapter, async (req, res, next) => {
  try {
    const { text } = req.body
    if (typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'MISSING_TEXT' })
    }
    const chapter = req.chapter
    const lessonNames = chapter.lessonNames || []
    if (lessonNames.length === 0) {
      return res.status(400).json({ error: 'NO_LESSONS', message: 'Add lesson names first' })
    }

    const DELIMITER = '$$$$$$'
    const parts = text.split(DELIMITER)

    // parts[0] = preamble (before first marker, ignored)
    // parts[1] = Lesson 1, parts[2] = Lesson 2, etc.
    const lessonParts = parts.slice(1) // skip preamble

    if (lessonParts.length === 0) {
      return res.status(400).json({
        error: 'NO_MARKERS',
        message: 'No $$$$$$ markers found in text. Add at least one marker to indicate where lessons start.',
      })
    }

    if (lessonParts.length !== lessonNames.length) {
      return res.status(400).json({
        error: 'MARKER_LESSON_MISMATCH',
        message: `Found ${lessonParts.length} section(s) but ${lessonNames.length} lesson(s) defined. Use exactly ${lessonNames.length} $$$$$$ marker(s).`,
        found: lessonParts.length,
        expected: lessonNames.length,
      })
    }

    const baseJson = buildBaseJson(chapter, lessonNames)
    for (let i = 0; i < lessonNames.length; i++) {
      baseJson.lessons[i].content = (lessonParts[i] || '').trim()
    }

    const finalJson = JSON.stringify(baseJson, null, 2)
    const checksum = hashBuffer(Buffer.from(finalJson, 'utf-8'))

    await Chapter.findByIdAndUpdate(chapter._id, {
      jsonOutput: finalJson,
      jsonChecksum: checksum,
      jsonMetadata: { processingTimestamp: new Date(), lessonBoundaries: lessonNames },
      'processing.structureStatus': 'done',
      'processing.structureProgress': 100,
      'processing.lastError': '',
      'processing.lastUpdated': new Date(),
    })

    return res.json({ ok: true, json: finalJson, lessonCount: lessonNames.length })
  } catch (err) {
    return next(err)
  }
})

// ── Fix Text with LLM: send one lesson section at a time ────────────
app.post('/api/chapters/:id/process/fix-text', ensureChapter, async (req, res, next) => {
  try {
    if (!groqApiKeys.length) {
      return res.status(400).json({ error: 'MISSING_GROQ_KEY' })
    }
    const { text, model } = req.body
    if (typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'MISSING_TEXT' })
    }

    const modelName = model || req.chapter.structuring?.model || 'moonshotai/kimi-k2-instruct-0905'
    const DELIMITER = '$$$$$$'

    // Split by $$$$$$ markers — send each section to LLM individually
    const parts = text.split(DELIMITER)

    const fixedParts = []
    for (let i = 0; i < parts.length; i++) {
      const section = parts[i]
      // Skip empty sections
      if (!section.trim()) {
        fixedParts.push(section)
        continue
      }
      try {
        const result = await callGroq({
          model: modelName,
          messages: [
            {
              role: 'system',
              content:
                'You are a text fixer for OCR output of a Bengali Physics textbook.\n'
                + 'Fix broken sentences, incomplete equations, obvious OCR errors, and formatting inconsistencies.\n'
                + 'Preserve the meaning and structure exactly. Do NOT add new content, remove content, or rearrange anything.\n'
                + 'Output ONLY the fixed text, nothing else. No explanations, no markdown wrapping.',
            },
            {
              role: 'user',
              content: section,
            },
          ],
          maxTokens: 8192,
          temperature: 0.1,
        })
        fixedParts.push(result.content)
      } catch (err) {
        logger.warn({ sectionIndex: i, error: err.message }, 'fix_text_section_failed')
        // On failure, keep original section
        fixedParts.push(section)
      }
    }

    // Re-join with the same $$$$$$ delimiter
    const fixedText = fixedParts.join(DELIMITER)
    return res.json({ ok: true, text: fixedText })
  } catch (err) {
    return next(err)
  }
})

app.use((err, req, res, next) => {
  if (err?.message === 'INVALID_FILE_TYPE') {
    return res.status(400).json({ error: 'INVALID_FILE_TYPE' })
  }
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'FILE_TOO_LARGE' })
  }
  logger.error({ err }, 'request_error')
  return res.status(500).json({ error: 'SERVER_ERROR', detail: err.message })
})

const start = async () => {
  await mongoose.connect(mongoUri)
  gfsBucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'images' })

  new Worker(
    'ocr-queue',
    async (job) => {
      const image = await ImagePage.findById(job.data.imageId)
      if (!image) {
        return
      }
      // Check if OCR is paused for this chapter
      const chapterCheck = await Chapter.findById(image.chapterId, { 'processing.ocrPaused': 1 })
      if (chapterCheck?.processing?.ocrPaused) {
        logger.info({ imageId: image._id.toString() }, 'ocr_paused_skipping')
        return
      }
      await ImagePage.findByIdAndUpdate(image._id, { status: 'processing' })
      try {
        const buffer = await getImageBuffer(image.gridFsId)
        const rotated = await sharp(buffer).rotate(image.rotation || 0).toBuffer()
        const base64 = rotated.toString('base64')
        const { content } = await callGroq({
          model: 'meta-llama/llama-4-maverick-17b-128e-instruct',
          messages: [
            {
              role: 'system',
              content:
                'Extract Bengali text exactly as seen. Preserve formatting, equations, and add diagram descriptions in brackets.',
            },
            {
              role: 'user',
              content: [
                { type: 'text', text: `পৃষ্ঠা ${image.pageNumber} টেক্সট বের করো` },
                { type: 'image_url', image_url: { url: `data:${image.contentType};base64,${base64}` } },
              ],
            },
          ],
          maxTokens: 4096,
        })
        const checksum = hashBuffer(Buffer.from(content, 'utf-8'))
        await ImagePage.findByIdAndUpdate(image._id, {
          status: 'done',
          ocrText: content,
          ocrChecksum: checksum,
        })
        await updateChapterOcrProgress(image.chapterId)
      } catch (error) {
        const attempts = job.opts.attempts || 1
        const attemptsMade = job.attemptsMade + 1
        const isFinal = attemptsMade >= attempts
        await ImagePage.findByIdAndUpdate(image._id, {
          status: isFinal ? 'failed' : 'pending',
          retries: attemptsMade,
        })
        await Chapter.findByIdAndUpdate(image.chapterId, {
          'processing.lastError': error.message,
          'processing.lastUpdated': new Date(),
        })
        throw error
      }
    },
    { connection: redis, concurrency: 1 }
  )

  app.listen(process.env.PORT || 4000, () => {
    logger.info({ port: process.env.PORT || 4000 }, 'server_started')
  })
}

start().catch((err) => {
  logger.error({ err }, 'startup_error')
  process.exit(1)
})
