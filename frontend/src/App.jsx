import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Editor from 'react-simple-code-editor'
import Prism from 'prismjs'
import 'prismjs/components/prism-json'
import './App.css'

function App() {
  const apiBase = import.meta.env.VITE_API_BASE_URL || 'http://localhost:4000'
  const [projects, setProjects] = useState([])
  const [selectedProjectId, setSelectedProjectId] = useState('')
  const [projectForm, setProjectForm] = useState({ name: '', description: '' })
  const [projectError, setProjectError] = useState('')
  const [chapters, setChapters] = useState([])
  const [selectedChapterId, setSelectedChapterId] = useState('')
  const [chapterForm, setChapterForm] = useState({
    chapterName: '',
    chapterNumber: '',
    totalPages: '',
  })
  const [images, setImages] = useState([])
  const [selectedImageId, setSelectedImageId] = useState('')
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [lessonNames, setLessonNames] = useState([])
  const [lessonInput, setLessonInput] = useState('')
  const [status, setStatus] = useState(null)
  const [processError, setProcessError] = useState('')
  const [structuringModel, setStructuringModel] = useState('moonshotai/kimi-k2-instruct-0905')
  const [ocrText, setOcrText] = useState('')
  const [ocrLoading, setOcrLoading] = useState(false)
  const [ocrError, setOcrError] = useState('')
  const [fixingText, setFixingText] = useState(false)
  const [splitPreview, setSplitPreview] = useState(null)
  const [splitError, setSplitError] = useState('')
  const [jsonText, setJsonText] = useState('')
  const [jsonError, setJsonError] = useState('')
  const [autoSaveStatus, setAutoSaveStatus] = useState('')
  const lastSavedJson = useRef('')
  const dragImageId = useRef('')
  const dragLessonIndex = useRef(null)

  const selectedImage = useMemo(
    () => images.find((image) => image._id === selectedImageId) || images[0],
    [images, selectedImageId]
  )

  const fetchProjects = useCallback(async () => {
    const response = await fetch(`${apiBase}/api/projects`)
    const data = await response.json()
    setProjects(data)
    if (!selectedProjectId && data.length > 0) {
      setSelectedProjectId(data[0]._id)
    }
  }, [apiBase, selectedProjectId])

  const fetchChapters = useCallback(async () => {
    if (!selectedProjectId) {
      setChapters([])
      setSelectedChapterId('')
      return
    }
    const response = await fetch(`${apiBase}/api/chapters?projectId=${selectedProjectId}`)
    const data = await response.json()
    setChapters(data)
    if (!selectedChapterId && data.length > 0) {
      setSelectedChapterId(data[0]._id)
    }
  }, [apiBase, selectedChapterId, selectedProjectId])

  const fetchChapterDetails = useCallback(
    async (chapterId) => {
      if (!chapterId) return
      const chapterResponse = await fetch(`${apiBase}/api/chapters/${chapterId}`)
      const chapterData = await chapterResponse.json()
      setLessonNames(chapterData.lessonNames || [])
      setStructuringModel(
        chapterData.structuring?.model || 'moonshotai/kimi-k2-instruct-0905'
      )
    },
    [apiBase]
  )

  const fetchImages = useCallback(
    async (chapterId) => {
      if (!chapterId) return
      const response = await fetch(`${apiBase}/api/chapters/${chapterId}/images`)
      const data = await response.json()
      setImages(data)
      if (data.length > 0) {
        setSelectedImageId(data[0]._id)
      }
    },
    [apiBase]
  )

  const fetchStatus = useCallback(
    async (chapterId) => {
      if (!chapterId) return
      const response = await fetch(`${apiBase}/api/chapters/${chapterId}/status`)
      const data = await response.json()
      setStatus(data)
    },
    [apiBase]
  )

  const fetchJson = useCallback(
    async (chapterId) => {
      if (!chapterId) return
      const response = await fetch(`${apiBase}/api/chapters/${chapterId}/json`)
      const data = await response.json()
      setJsonText(data.json || '')
      lastSavedJson.current = data.json || ''
    },
    [apiBase]
  )

  const saveJson = useCallback(async () => {
    if (!selectedChapterId) return
    const response = await fetch(`${apiBase}/api/chapters/${selectedChapterId}/json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ json: jsonText }),
    })
    if (!response.ok) {
      setJsonError('Save failed')
    } else {
      setJsonError('')
    }
  }, [apiBase, jsonText, selectedChapterId])

  useEffect(() => {
    fetchProjects()
  }, [fetchProjects])

  useEffect(() => {
    fetchChapters()
  }, [fetchChapters])

  useEffect(() => {
    if (!selectedChapterId) return
    fetchChapterDetails(selectedChapterId)
    fetchImages(selectedChapterId)
    fetchStatus(selectedChapterId)
    fetchJson(selectedChapterId)
    setOcrText('')
    setOcrError('')
  }, [fetchChapterDetails, fetchImages, fetchJson, fetchStatus, selectedChapterId])

  // Poll status and auto-refresh JSON during/after processing
  useEffect(() => {
    if (!selectedChapterId) return
    const interval = setInterval(async () => {
      try {
        const response = await fetch(`${apiBase}/api/chapters/${selectedChapterId}/status`)
        const data = await response.json()
        setStatus(data)
        const structStatus = data?.chapter?.processing?.structureStatus || ''
        if (['processing', 'done', 'invalid', 'paused', 'failed'].includes(structStatus)) {
          fetchJson(selectedChapterId)
        }
      } catch {
        // ignore polling errors
      }
    }, 5000)
    return () => clearInterval(interval)
  }, [apiBase, fetchJson, selectedChapterId])

  useEffect(() => {
    if (!selectedChapterId) return
    const interval = setInterval(async () => {
      if (jsonText && jsonText !== lastSavedJson.current) {
        await saveJson()
        lastSavedJson.current = jsonText
        setAutoSaveStatus('Auto-save complete')
        setTimeout(() => setAutoSaveStatus(''), 2000)
      }
    }, 30000)
    return () => clearInterval(interval)
  }, [jsonText, saveJson, selectedChapterId])

  const createProject = async () => {
    setProjectError('')
    const payload = {
      name: projectForm.name.trim(),
      description: projectForm.description.trim(),
    }
    if (!payload.name) {
      setProjectError('Please enter a project name')
      return
    }
    const response = await fetch(`${apiBase}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!response.ok) {
      setProjectError('Failed to create project')
      return
    }
    const data = await response.json()
    setSelectedProjectId(data._id)
    setProjectForm({ name: '', description: '' })
    fetchProjects()
  }

  const handleProjectChange = (event) => {
    setSelectedProjectId(event.target.value)
    setSelectedChapterId('')
    setChapters([])
    setImages([])
    setStatus(null)
    setProcessError('')
  }

  const createChapter = async () => {
    setUploadError('')
    const payload = {
      projectId: selectedProjectId,
      chapterName: chapterForm.chapterName.trim(),
      chapterNumber: Number(chapterForm.chapterNumber),
      totalPages: Number(chapterForm.totalPages),
    }
    if (!selectedProjectId) {
      setUploadError('Please select a project')
      return
    }
    if (!payload.chapterName || !payload.chapterNumber || !payload.totalPages) {
      setUploadError('Please fill all fields')
      return
    }
    const response = await fetch(`${apiBase}/api/chapters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!response.ok) {
      setUploadError('Failed to create chapter')
      return
    }
    const data = await response.json()
    setSelectedChapterId(data._id)
    setChapterForm({ chapterName: '', chapterNumber: '', totalPages: '' })
    fetchChapters()
  }

  const uploadImages = async (fileList, startingPage) => {
    if (!selectedChapterId || !fileList?.length) {
      setUploadError('Please select a chapter')
      return
    }
    setUploading(true)
    setUploadError('')
    setUploadProgress(0)
    const formData = new FormData()
    Array.from(fileList).forEach((file) => formData.append('images', file))
    if (startingPage) {
      formData.append('startingPage', String(startingPage))
    }
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${apiBase}/api/chapters/${selectedChapterId}/images`)
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        const percent = Math.round((event.loaded / event.total) * 100)
        setUploadProgress(percent)
      }
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        setUploadProgress(100)
        fetchImages(selectedChapterId)
      } else {
        setUploadError('Upload failed')
      }
      setUploading(false)
    }
    xhr.onerror = () => {
      setUploadError('Network error')
      setUploading(false)
    }
    xhr.send(formData)
  }

  const handleFileInput = (event) => {
    const files = event.target.files
    if (!files) return
    const invalid = Array.from(files).find(
      (file) =>
        !['image/jpeg', 'image/png'].includes(file.type) || file.size > 10 * 1024 * 1024
    )
    if (invalid) {
      setUploadError('Only JPEG/PNG files up to 10MB allowed')
      return
    }
    const nextPage = images.length > 0 ? images.length + 1 : 1
    uploadImages(files, nextPage)
  }

  const onDrop = (event) => {
    event.preventDefault()
    const files = event.dataTransfer.files
    handleFileInput({ target: { files } })
  }

  const onDragOver = (event) => {
    event.preventDefault()
  }

  const handleImageDragStart = (id) => {
    dragImageId.current = id
  }

  const handleImageDrop = async (targetId) => {
    const sourceId = dragImageId.current
    if (!sourceId || sourceId === targetId) return
    const sourceIndex = images.findIndex((image) => image._id === sourceId)
    const targetIndex = images.findIndex((image) => image._id === targetId)
    const updated = [...images]
    const [moved] = updated.splice(sourceIndex, 1)
    updated.splice(targetIndex, 0, moved)
    setImages(updated)
    const orderedIds = updated.map((image) => image._id)
    await fetch(`${apiBase}/api/chapters/${selectedChapterId}/images/reorder`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderedIds }),
    })
    fetchImages(selectedChapterId)
  }

  const rotateImage = async (direction) => {
    if (!selectedImage) return
    const nextRotation = ((selectedImage.rotation || 0) + direction + 360) % 360
    await fetch(`${apiBase}/api/images/${selectedImage._id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rotation: nextRotation }),
    })
    fetchImages(selectedChapterId)
  }

  const selectPrevImage = () => {
    if (!selectedImage) return
    const currentIndex = images.findIndex((image) => image._id === selectedImage._id)
    const nextIndex = Math.max(0, currentIndex - 1)
    setSelectedImageId(images[nextIndex]?._id || selectedImage._id)
  }

  const selectNextImage = () => {
    if (!selectedImage) return
    const currentIndex = images.findIndex((image) => image._id === selectedImage._id)
    const nextIndex = Math.min(images.length - 1, currentIndex + 1)
    setSelectedImageId(images[nextIndex]?._id || selectedImage._id)
  }

  const deleteImage = async () => {
    if (!selectedImage) return
    await fetch(`${apiBase}/api/images/${selectedImage._id}`, { method: 'DELETE' })
    fetchImages(selectedChapterId)
  }

  const replaceImage = async (event) => {
    const file = event.target.files?.[0]
    if (!file || !selectedImage) return
    await fetch(`${apiBase}/api/images/${selectedImage._id}`, { method: 'DELETE' })
    await uploadImages([file], selectedImage.pageNumber)
  }

  const startOcr = async () => {
    if (!selectedChapterId) {
      setProcessError('Please select a chapter')
      return
    }
    if (images.length === 0) {
      setProcessError('Upload at least one image')
      return
    }
    setProcessError('')
    const response = await fetch(`${apiBase}/api/chapters/${selectedChapterId}/process/ocr`, {
      method: 'POST',
    })
    if (!response.ok) {
      const data = await response.json()
      setProcessError(data?.error || 'Failed to start OCR')
      return
    }
    fetchStatus(selectedChapterId)
  }

  const pauseOcr = async () => {
    if (!selectedChapterId) return
    await fetch(`${apiBase}/api/chapters/${selectedChapterId}/process/ocr/pause`, { method: 'POST' })
    fetchStatus(selectedChapterId)
  }

  const resumeOcr = async () => {
    if (!selectedChapterId) return
    setProcessError('')
    await fetch(`${apiBase}/api/chapters/${selectedChapterId}/process/ocr/resume`, { method: 'POST' })
    fetchStatus(selectedChapterId)
  }

  const restartOcr = async () => {
    if (!selectedChapterId) return
    setProcessError('')
    const response = await fetch(`${apiBase}/api/chapters/${selectedChapterId}/process/ocr/restart`, { method: 'POST' })
    if (!response.ok) {
      const data = await response.json()
      setProcessError(data?.error || 'Failed to restart OCR')
      return
    }
    fetchStatus(selectedChapterId)
  }

  const startStructure = async () => {
    if (!selectedChapterId) {
      setProcessError('Please select a chapter')
      return
    }
    if (lessonNames.length === 0) {
      setProcessError('Add at least one lesson')
      return
    }
    setProcessError('')
    const response = await fetch(`${apiBase}/api/chapters/${selectedChapterId}/process/structure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: structuringModel,
      }),
    })
    if (!response.ok) {
      const data = await response.json()
      setProcessError(data?.error || 'Failed to start structuring')
      return
    }
    fetchStatus(selectedChapterId)
  }

  const pauseStructure = async () => {
    if (!selectedChapterId) return
    await fetch(`${apiBase}/api/chapters/${selectedChapterId}/process/structure/pause`, { method: 'POST' })
    fetchStatus(selectedChapterId)
  }

  const resumeStructure = async () => {
    if (!selectedChapterId) return
    setProcessError('')
    await fetch(`${apiBase}/api/chapters/${selectedChapterId}/process/structure/resume`, { method: 'POST' })
    fetchStatus(selectedChapterId)
  }

  const restartStructure = async () => {
    if (!selectedChapterId) return
    setProcessError('')
    const response = await fetch(`${apiBase}/api/chapters/${selectedChapterId}/process/structure/restart`, { method: 'POST' })
    if (!response.ok) {
      const data = await response.json()
      setProcessError(data?.error || 'Failed to restart structuring')
      return
    }
    fetchStatus(selectedChapterId)
  }

  const abortOcr = async () => {
    if (!selectedChapterId) return
    setProcessError('')
    await fetch(`${apiBase}/api/chapters/${selectedChapterId}/process/ocr/abort`, { method: 'POST' })
    fetchStatus(selectedChapterId)
  }

  const abortStructure = async () => {
    if (!selectedChapterId) return
    setProcessError('')
    await fetch(`${apiBase}/api/chapters/${selectedChapterId}/process/structure/abort`, { method: 'POST' })
    fetchStatus(selectedChapterId)
    fetchJson(selectedChapterId)
  }

  const loadOcrText = async () => {
    if (!selectedChapterId) {
      setOcrError('Please select a chapter')
      return
    }
    setOcrLoading(true)
    setOcrError('')
    const response = await fetch(`${apiBase}/api/chapters/${selectedChapterId}/ocr-text`)
    if (!response.ok) {
      setOcrError('Failed to load OCR text')
      setOcrLoading(false)
      return
    }
    const data = await response.json()
    setOcrText(data.text || '')
    setOcrLoading(false)
  }

  const saveOcrText = async () => {
    if (!selectedChapterId) return
    setOcrError('')
    const response = await fetch(`${apiBase}/api/chapters/${selectedChapterId}/ocr-text`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: ocrText }),
    })
    if (!response.ok) {
      setOcrError('Failed to save OCR text')
    }
  }

  // Preview how text will be split by $$$$$$ markers
  const updateSplitPreview = useCallback((text) => {
    const DELIMITER = '$$$$$$'
    if (!text.includes(DELIMITER)) {
      setSplitPreview(null)
      return
    }
    const parts = text.split(DELIMITER)
    const lessonParts = parts.slice(1) // skip preamble
    setSplitPreview({
      preamble: parts[0].trim(),
      lessonParts: lessonParts.map((p, i) => ({
        index: i,
        lessonName: lessonNames[i] || `(Lesson ${i + 1} — not defined)`,
        preview: p.trim().slice(0, 200) + (p.trim().length > 200 ? '...' : ''),
        charCount: p.trim().length,
        matched: i < lessonNames.length,
      })),
      markerCount: lessonParts.length,
      lessonCount: lessonNames.length,
      isValid: lessonParts.length === lessonNames.length,
    })
  }, [lessonNames])

  // Update preview whenever OCR text or lessons change
  useEffect(() => {
    updateSplitPreview(ocrText)
  }, [ocrText, updateSplitPreview])

  const insertMarker = () => {
    setOcrText((prev) => prev + '\n$$$$$$\n')
  }

  const manualSplit = async () => {
    if (!selectedChapterId) {
      setSplitError('Please select a chapter')
      return
    }
    if (lessonNames.length === 0) {
      setSplitError('Add at least one lesson name first')
      return
    }
    if (!ocrText.includes('$$$$$$')) {
      setSplitError('No $$$$$$ markers found in the text')
      return
    }
    setSplitError('')
    try {
      const response = await fetch(`${apiBase}/api/chapters/${selectedChapterId}/process/manual-split`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: ocrText }),
      })
      const data = await response.json()
      if (!response.ok) {
        setSplitError(data.message || data.error || 'Split failed')
        return
      }
      // Refresh JSON
      fetchJson(selectedChapterId)
      fetchStatus(selectedChapterId)
      setSplitError('')
    } catch {
      setSplitError('Network error during split')
    }
  }

  const fixTextWithLlm = async () => {
    if (!selectedChapterId || !ocrText.trim()) {
      setOcrError('Load OCR text first')
      return
    }
    setFixingText(true)
    setOcrError('')
    try {
      const response = await fetch(`${apiBase}/api/chapters/${selectedChapterId}/process/fix-text`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: ocrText, model: structuringModel }),
      })
      const data = await response.json()
      if (!response.ok) {
        setOcrError(data.message || data.error || 'Fix text failed')
        setFixingText(false)
        return
      }
      setOcrText(data.text)
      setFixingText(false)
    } catch {
      setOcrError('Network error during text fixing')
      setFixingText(false)
    }
  }

  const addLesson = async () => {
    const trimmed = lessonInput.trim()
    if (!trimmed) return
    const next = [...lessonNames, trimmed]
    setLessonNames(next)
    setLessonInput('')
    await fetch(`${apiBase}/api/chapters/${selectedChapterId}/lessons`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lessonNames: next }),
    })
  }

  const removeLesson = async (index) => {
    const next = lessonNames.filter((_, idx) => idx !== index)
    setLessonNames(next)
    await fetch(`${apiBase}/api/chapters/${selectedChapterId}/lessons`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lessonNames: next }),
    })
  }

  const handleLessonDragStart = (index) => {
    dragLessonIndex.current = index
  }

  const handleLessonDrop = async (index) => {
    const sourceIndex = dragLessonIndex.current
    if (sourceIndex === null || sourceIndex === index) return
    const updated = [...lessonNames]
    const [moved] = updated.splice(sourceIndex, 1)
    updated.splice(index, 0, moved)
    setLessonNames(updated)
    await fetch(`${apiBase}/api/chapters/${selectedChapterId}/lessons`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lessonNames: updated }),
    })
  }

  const validateJson = () => {
    try {
      JSON.parse(jsonText)
      setJsonError('')
      return true
    } catch {
      setJsonError('Invalid JSON')
      return false
    }
  }

  const formatJson = () => {
    try {
      const formatted = JSON.stringify(JSON.parse(jsonText), null, 2)
      setJsonText(formatted)
      setJsonError('')
    } catch {
      setJsonError('Could not format JSON')
    }
  }

  const downloadJson = async () => {
    const response = await fetch(`${apiBase}/api/chapters/${selectedChapterId}/json/download`)
    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `chapter-${selectedChapterId}.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  const overallProgress = useMemo(() => {
    if (!status?.chapter) return 0
    const ocr = status.chapter.processing?.ocrProgress || 0
    const structure = status.chapter.processing?.structureProgress || 0
    return Math.round((ocr + structure) / 2)
  }, [status])

  const canStartOcr = Boolean(selectedChapterId && images.length > 0)
  const canStartStructure = Boolean(selectedChapterId && lessonNames.length > 0)
  const ocrProcessing = status?.chapter?.processing?.ocrStatus === 'processing'
  const structureProcessing = status?.chapter?.processing?.structureStatus === 'processing'
  const ocrPaused = status?.chapter?.processing?.ocrPaused === true || status?.chapter?.processing?.ocrStatus === 'paused'
  const structurePaused = status?.chapter?.processing?.structurePaused === true || status?.chapter?.processing?.structureStatus === 'paused'
  const ocrFailed = status?.chapter?.processing?.ocrStatus === 'failed'
  const structureFailed = status?.chapter?.processing?.structureStatus === 'failed'
  const ocrActive = ocrProcessing || ocrPaused
  const structureActive = structureProcessing || structurePaused
  const lastError = status?.chapter?.processing?.lastError || ''

  return (
    <div className="app">
      <header className="header">
        <div>
          <h1>Pic2Text Physics Digitizer</h1>
          <p>Extract text and generate JSON from HSC Bengali Physics chapters</p>
        </div>
        <div className="chapter-select">
          <label>
            Select Project
            <select value={selectedProjectId} onChange={handleProjectChange}>
              <option value="">Create new project</option>
              {projects.map((project) => (
                <option key={project._id} value={project._id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Select Chapter
            <select
              value={selectedChapterId}
              onChange={(event) => setSelectedChapterId(event.target.value)}
              disabled={!selectedProjectId}
            >
              <option value="">
                {selectedProjectId ? 'Create new chapter' : 'Select a project first'}
              </option>
              {chapters.map((chapter) => (
                <option key={chapter._id} value={chapter._id}>
                  {chapter.chapterName}
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>

      <section className="section">
        <h2>New Project</h2>
        <div className="form-grid">
          <label>
            Project Name
            <input
              type="text"
              value={projectForm.name}
              onChange={(event) =>
                setProjectForm((prev) => ({ ...prev, name: event.target.value }))
              }
            />
          </label>
          <label>
            Description
            <input
              type="text"
              value={projectForm.description}
              onChange={(event) =>
                setProjectForm((prev) => ({ ...prev, description: event.target.value }))
              }
            />
          </label>
        </div>
        <button className="primary" onClick={createProject}>
          Create Project
        </button>
        {projectError && <div className="error">{projectError}</div>}
      </section>

      <section className="section">
        <h2>New Chapter</h2>
        <div className="form-grid">
          <label>
            Chapter Name
            <input
              type="text"
              value={chapterForm.chapterName}
              onChange={(event) =>
                setChapterForm((prev) => ({ ...prev, chapterName: event.target.value }))
              }
            />
          </label>
          <label>
            Chapter Number
            <input
              type="number"
              value={chapterForm.chapterNumber}
              onChange={(event) =>
                setChapterForm((prev) => ({ ...prev, chapterNumber: event.target.value }))
              }
            />
          </label>
          <label>
            Total Pages
            <input
              type="number"
              value={chapterForm.totalPages}
              onChange={(event) =>
                setChapterForm((prev) => ({ ...prev, totalPages: event.target.value }))
              }
            />
          </label>
        </div>
        <button className="primary" onClick={createChapter}>
          Create Chapter
        </button>
        {uploadError && <div className="error">{uploadError}</div>}
      </section>

      <section className="section">
        <h2>Image Upload</h2>
        <div className="upload-area" onDrop={onDrop} onDragOver={onDragOver}>
          <p>Drag &amp; drop 50-70 images here or choose files</p>
          <input type="file" multiple accept="image/jpeg,image/png" onChange={handleFileInput} />
        </div>
        {uploading && (
          <div className="progress">
            <div style={{ width: `${uploadProgress}%` }} />
          </div>
        )}
      </section>

      <section className="section grid">
        <div>
          <h2>Thumbnail Gallery</h2>
          <div className="gallery">
            {images.map((image) => (
              <div
                key={image._id}
                className={`thumb ${selectedImage?._id === image._id ? 'active' : ''}`}
                draggable
                onDragStart={() => handleImageDragStart(image._id)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => handleImageDrop(image._id)}
                onClick={() => setSelectedImageId(image._id)}
              >
                <img src={`${apiBase}/api/images/${image._id}`} alt={image.filename} />
                <div className="thumb-meta">
                  <span>Page {image.pageNumber}</span>
                  <span className={`status ${image.status}`}>{image.status}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="viewer">
          <h2>Full Size Preview</h2>
          {selectedImage ? (
            <>
              <div className="viewer-frame">
                <img
                  src={`${apiBase}/api/images/${selectedImage._id}`}
                  alt={selectedImage.filename}
                  style={{ transform: `rotate(${selectedImage.rotation || 0}deg)` }}
                />
              </div>
              <div className="viewer-actions">
                <button onClick={selectPrevImage}>Prev Page</button>
                <button onClick={selectNextImage}>Next Page</button>
                <button onClick={() => rotateImage(-90)}>Rotate Left</button>
                <button onClick={() => rotateImage(90)}>Rotate Right</button>
                <button className="danger" onClick={deleteImage}>
                  Delete
                </button>
                <label className="file-replace">
                  Replace
                  <input type="file" accept="image/jpeg,image/png" onChange={replaceImage} />
                </label>
              </div>
              <div className="quality">
                <div>Quality Score: {selectedImage.quality?.score || 0}</div>
                {selectedImage.quality?.issues?.length > 0 && (
                  <div className="warning">
                    Issues: {selectedImage.quality.issues.join(', ')}
                  </div>
                )}
              </div>
            </>
          ) : (
            <p>No images</p>
          )}
        </div>
      </section>

      <section className="section">
        <h2>Processing Controls</h2>
        <div className="structuring-settings">
          <label>
            LLM Model
            <select
              value={structuringModel}
              onChange={(event) => setStructuringModel(event.target.value)}
            >
              <option value="moonshotai/kimi-k2-instruct-0905">
                moonshotai/kimi-k2-instruct-0905
              </option>
              <option value="openai/gpt-oss-120b">openai/gpt-oss-120b</option>
              <option value="llama-3.3-70b-versatile">llama-3.3-70b-versatile</option>
            </select>
          </label>
        </div>
        <div className="actions">
          <button
            className={`primary ${ocrProcessing ? 'pulse' : ''}`}
            onClick={startOcr}
            disabled={!canStartOcr || ocrProcessing || ocrPaused}
          >
            Start OCR
            {ocrProcessing && <span className="spinner" />}
          </button>
          {ocrProcessing && (
            <button className="danger" onClick={pauseOcr}>
              Pause OCR
            </button>
          )}
          {ocrPaused && (
            <button className="primary" onClick={resumeOcr}>
              Resume OCR
            </button>
          )}
          {(ocrFailed || ocrPaused) && (
            <button onClick={restartOcr}>
              Restart OCR
            </button>
          )}
          {(ocrActive || ocrFailed) && (
            <button className="danger" onClick={abortOcr}>
              Abort OCR (Reset)
            </button>
          )}
          <button
            className={`primary ${structureProcessing ? 'pulse' : ''}`}
            onClick={startStructure}
            disabled={!canStartStructure || structureProcessing || structurePaused}
          >
            Start LLM Structuring
            {structureProcessing && <span className="spinner" />}
          </button>
          {structureProcessing && (
            <button className="danger" onClick={pauseStructure}>
              Pause Structuring
            </button>
          )}
          {structurePaused && (
            <button className="primary" onClick={resumeStructure}>
              Resume Structuring
            </button>
          )}
          {(structureFailed || structurePaused) && (
            <button onClick={restartStructure}>
              Restart Structuring
            </button>
          )}
          {(structureActive || structureFailed) && (
            <button className="danger" onClick={abortStructure}>
              Abort Structuring (Reset)
            </button>
          )}
        </div>
        {processError && <div className="error">{processError}</div>}
        {lastError && <div className="warning">Server Error: {lastError}</div>}
      </section>

      <section className="section">
        <h2>Lesson List (In Order)</h2>
        <div className="lesson-input">
          <input
            type="text"
            value={lessonInput}
            onChange={(event) => setLessonInput(event.target.value)}
            placeholder="Enter lesson name"
          />
          <button onClick={addLesson}>Add</button>
        </div>
        <div className="lesson-list">
          {lessonNames.map((name, index) => (
            <div
              key={`${name}-${index}`}
              className="lesson-item"
              draggable
              onDragStart={() => handleLessonDragStart(index)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => handleLessonDrop(index)}
            >
              <span>
                {index + 1}. {name}
              </span>
              <button className="ghost" onClick={() => removeLesson(index)}>
                Remove
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="section">
        <h2>Real-Time Progress</h2>
        <div className="progress-grid">
          <div className="progress-card">
            <h3>Upload</h3>
            <p>
              Total Images: {status?.images?.total || 0} | Done: {status?.images?.done || 0}
            </p>
          </div>
          <div className="progress-card">
            <h3>OCR Progress</h3>
            <p>{status?.chapter?.processing?.ocrProgress || 0}%</p>
            <div className="status-line">
              <span>Status: {status?.chapter?.processing?.ocrStatus || 'idle'}{ocrPaused ? ' (Paused)' : ''}</span>
              {ocrProcessing && <span className="spinner small" />}
            </div>
            {status?.images?.failed > 0 && (
              <div className="warning">Failed: {status.images.failed} image(s)</div>
            )}
          </div>
          <div className="progress-card">
            <h3>LLM Structuring</h3>
            <p>{status?.chapter?.processing?.structureProgress || 0}%</p>
            <div className="status-line">
              <span>Status: {status?.chapter?.processing?.structureStatus || 'idle'}{structurePaused ? ' (Paused)' : ''}</span>
              {structureProcessing && <span className="spinner small" />}
            </div>
          </div>
          <div className="progress-card">
            <h3>Overall Progress</h3>
            <p>{overallProgress}%</p>
          </div>
        </div>
      </section>

      <section className="section">
        <h2>OCR Text &amp; Lesson Splitting</h2>
        <div className="hint-box">
          <strong>How to split into lessons:</strong>
          <ol>
            <li>Load the OCR text below and review it.</li>
            <li>Add <code>$$$$$$</code> markers to indicate lesson boundaries.</li>
            <li>Text before the first marker is ignored (preamble/chapter intro).</li>
            <li>Text between 1st and 2nd marker = Lesson 1, between 2nd and 3rd = Lesson 2, etc.</li>
            <li>You need exactly <strong>{lessonNames.length}</strong> marker(s) for your {lessonNames.length} lesson(s).</li>
            <li>Optionally, use <em>Fix Text with LLM</em> to fix broken sentences/equations before splitting.</li>
          </ol>
        </div>
        <div className="editor-actions">
          <button onClick={loadOcrText} disabled={!selectedChapterId || ocrLoading}>
            {ocrLoading ? 'Loading...' : 'Load OCR Text'}
          </button>
          <button className="primary" onClick={saveOcrText} disabled={!ocrText}>
            Save OCR Text
          </button>
          <button onClick={insertMarker} disabled={!ocrText} title="Insert $$$$$$ marker at the end">
            Insert $$$$$$ Marker
          </button>
          <button
            onClick={fixTextWithLlm}
            disabled={!ocrText || fixingText}
            title="Send text to LLM to fix broken sentences, equations, and OCR errors"
          >
            {fixingText ? 'Fixing...' : 'Fix Text with LLM (Optional)'}
            {fixingText && <span className="spinner" />}
          </button>
        </div>
        {ocrError && <div className="error">{ocrError}</div>}
        <textarea className="ocr-output" value={ocrText} onChange={(e) => setOcrText(e.target.value)} placeholder="Load OCR text, then add $$$$$$ markers to separate lessons..." />

        {splitPreview && (
          <div className="split-preview">
            <h3>Split Preview</h3>
            <div className={`split-status ${splitPreview.isValid ? 'valid' : 'invalid'}`}>
              {splitPreview.isValid
                ? `✓ ${splitPreview.markerCount} marker(s) found — matches ${splitPreview.lessonCount} lesson(s)`
                : `✗ ${splitPreview.markerCount} section(s) found but ${splitPreview.lessonCount} lesson(s) defined — need exactly ${splitPreview.lessonCount} marker(s)`}
            </div>
            {splitPreview.preamble && (
              <div className="split-part preamble">
                <strong>Preamble (ignored):</strong> {splitPreview.preamble.slice(0, 100)}{splitPreview.preamble.length > 100 ? '...' : ''}
              </div>
            )}
            {splitPreview.lessonParts.map((part) => (
              <div key={part.index} className={`split-part ${part.matched ? '' : 'unmatched'}`}>
                <strong>{part.lessonName}</strong> — {part.charCount} chars
                <div className="split-part-preview">{part.preview || '(empty)'}</div>
              </div>
            ))}
          </div>
        )}

        <div className="editor-actions" style={{ marginTop: '1rem' }}>
          <button
            className="primary"
            onClick={manualSplit}
            disabled={!ocrText || !splitPreview?.isValid}
          >
            Split into Lessons &amp; Generate JSON
          </button>
        </div>
        {splitError && <div className="error">{splitError}</div>}
      </section>

      <section className="section">
        <h2>JSON Editor</h2>
        <div className="editor-actions">
          <button onClick={() => fetchJson(selectedChapterId)} disabled={!selectedChapterId}>
            Refresh
          </button>
          <button onClick={validateJson}>Validate</button>
          <button onClick={formatJson}>Auto-Format</button>
          <button className="primary" onClick={saveJson}>
            Save
          </button>
          <button onClick={downloadJson}>Download</button>
          {autoSaveStatus && <span className="hint">{autoSaveStatus}</span>}
        </div>
        {jsonError && <div className="error">{jsonError}</div>}
        <Editor
          value={jsonText}
          onValueChange={setJsonText}
          highlight={(code) => Prism.highlight(code, Prism.languages.json, 'json')}
          padding={16}
          className="json-editor"
        />
      </section>
    </div>
  )
}

export default App
